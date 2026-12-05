/**
 * System-R-style subset DP join planner, with two explicitly labelled plan
 * families:
 *
 *   - left-deep: every join's right child is a single base table (one side is
 *     always a fresh leaf). Cheaper enumeration, but the optimum over this
 *     family need not be the global optimum.
 *   - bushy (浓密): both children may be intermediate relations, so many more
 *     subset partitions are inspected; intermediate results can shrink earlier.
 *
 * Every split whose cut carries NO equality condition is rejected as an
 * intermediate Cartesian product and recorded (with a reason), never silently
 * costed. The search therefore only builds trees that satisfy the "each join
 * has at least one crossing equality" rule.
 *
 * Subsets are bitmasks over a fixed sorted alias order (n ≤ 12, so a full
 * bushy enumeration stays inside 2^12 states). Exact counters are kept for
 * states and split trials; the per-trial log is sampled with a fixed cap so a
 * 12-table bushy search cannot blow up memory, while the totals stay exact.
 */

import { EquiCondition, JoinExperiment, assertValid } from './model';
import { ExperimentStats } from './stats';
import { RelEstimate, TreeEstimate, combineEstimates, estimateTree } from './cost';
import { InternalNode, JoinTree, join, leaf, validateTree } from './tree';
import { performance } from '../perf';

export type PlanFamily = 'left-deep' | 'bushy';

export const FAMILY_LABEL: Record<PlanFamily, string> = {
  'left-deep': '左深树族（右子树只能是单张基础表）',
  bushy: '浓密树族（两侧都允许是中间关系）',
};

/** One inspected partition of a subset into a left and right part. */
export interface SplitTrial {
  subset: string;
  left: string;
  right: string;
  /** Equality conditions crossing this cut. */
  crossing: number;
  admissible: boolean;
  reason: string | null;
  /** Total estimated tree cost when this split is chosen (null if rejected). */
  estimatedCost: number | null;
}

export interface DpState {
  key: string;
  size: number;
  reachable: boolean;
  bestCost: number | null;
  bestRows: number | null;
  splitsTried: number;
  admissibleSplits: number;
}

export interface PlanResult {
  family: PlanFamily;
  tree: JoinTree;
  estimate: TreeEstimate;
  states: DpState[];
  /** Sampled trial log (exact totals live in the counters below). */
  trials: SplitTrial[];
  totalStates: number;
  reachableStates: number;
  totalTrials: number;
  admissibleTrials: number;
  rejectedCartesian: number;
  elapsedMs: number;
}

/** Cap on retained trial objects; counters remain exact regardless. */
const TRIAL_LOG_CAP = 240;

interface DpEntry {
  mask: number;
  tree: JoinTree;
  rel: RelEstimate;
  cost: number;
  splitsTried: number;
  admissibleSplits: number;
}

function maskAliases(mask: number, aliases: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < aliases.length; i++) if (mask & (1 << i)) out.push(aliases[i]);
  return out;
}

function maskKey(mask: number, aliases: string[]): string {
  return maskAliases(mask, aliases).join('|');
}

/** Conditions crossing a cut, resolved from the per-pair condition index. */
function crossingConditions(
  leftMask: number,
  rightMask: number,
  aliases: string[],
  pairIndex: Map<string, EquiCondition[]>,
): EquiCondition[] {
  const out: EquiCondition[] = [];
  const left = maskAliases(leftMask, aliases);
  for (const a of left) {
    for (const b of maskAliases(rightMask, aliases)) {
      const key = a < b ? `${a}||${b}` : `${b}||${a}`;
      const list = pairIndex.get(key);
      if (list) out.push(...list);
    }
  }
  return out;
}

function shapeKey(tree: JoinTree): string {
  if (tree.kind === 'leaf') return tree.alias!;
  return `(${shapeKey(tree.left!)},${shapeKey(tree.right!)})`;
}

/** Deterministic tie-break so equal-cost plans are stable across runs. */
function prefer(candidate: DpEntry, current: DpEntry | undefined): boolean {
  if (!current) return true;
  if (candidate.cost !== current.cost) return candidate.cost < current.cost;
  if (candidate.rel.rows !== current.rel.rows) return candidate.rel.rows < current.rel.rows;
  return shapeKey(candidate.tree) < shapeKey(current.tree);
}

export interface PlannerInput {
  exp: JoinExperiment;
  stats: ExperimentStats;
  family: PlanFamily;
}

export function planJoin({ exp, stats, family }: PlannerInput): PlanResult {
  assertValid(exp);
  const t0 = performance.now();
  const aliases = [...exp.tables.map((t) => t.alias)].sort();
  const bitOf = new Map(aliases.map((a, i) => [a, 1 << i]));
  const full = (1 << aliases.length) - 1;

  const pairIndex = new Map<string, EquiCondition[]>();
  for (const c of exp.conditions) {
    const key = c.left.alias < c.right.alias ? `${c.left.alias}||${c.right.alias}` : `${c.right.alias}||${c.left.alias}`;
    const list = pairIndex.get(key) ?? [];
    list.push(c);
    pairIndex.set(key, list);
  }

  const dp = new Map<number, DpEntry>();
  const trials: SplitTrial[] = [];
  let totalTrials = 0;
  let admissibleTrials = 0;
  let rejectedCartesian = 0;
  let logged = 0;

  const recordTrial = (trial: SplitTrial): void => {
    totalTrials += 1;
    if (trial.admissible) admissibleTrials += 1;
    else rejectedCartesian += 1;
    // Keep a deterministic, bounded sample: first trials up to the cap, but
    // always retain the first 80 rejected ones so Cartesian rejections are
    // visible even when admissible trials dominate.
    const rejectedKept = trials.filter((t) => !t.admissible).length;
    if (logged < TRIAL_LOG_CAP && (trial.admissible || rejectedKept < 80)) {
      trials.push(trial);
      logged += 1;
    }
  };

  // Leaves: cost 0 inside the leaf; source reads are reported separately.
  for (const a of aliases) {
    const rel: RelEstimate = {
      aliases: new Set([a]),
      rows: stats.tableRowCounts.get(a) ?? 0,
      distinct: new Map(
        [...stats.columnStats.values()].filter((s) => s.ref.alias === a).map((s) => [`${a}.${s.ref.column}`, s.distinctNonNull]),
      ),
    };
    dp.set(bitOf.get(a)!, { mask: bitOf.get(a)!, tree: leaf(a), rel, cost: 0, splitsTried: 0, admissibleSplits: 0 });
  }

  const considerSplit = (subset: number, leftMask: number, rightMask: number): void => {
    const subsetEntry = dp.get(subset)!;
    subsetEntry.splitsTried += 1;
    const leftEntry = dp.get(leftMask);
    const rightEntry = dp.get(rightMask);
    if (!leftEntry || !rightEntry || !Number.isFinite(leftEntry.cost) || !Number.isFinite(rightEntry.cost)) {
      recordTrial({
        subset: maskKey(subset, aliases),
        left: maskKey(leftMask, aliases),
        right: maskKey(rightMask, aliases),
        crossing: 0,
        admissible: false,
        reason: '一侧子集尚无可行计划',
        estimatedCost: null,
      });
      return;
    }
    const crossing = crossingConditions(leftMask, rightMask, aliases, pairIndex);
    if (crossing.length === 0) {
      recordTrial({
        subset: maskKey(subset, aliases),
        left: maskKey(leftMask, aliases),
        right: maskKey(rightMask, aliases),
        crossing: 0,
        admissible: false,
        reason: '切口上没有任何等值条件：中间笛卡尔积，禁止',
        estimatedCost: null,
      });
      return;
    }
    subsetEntry.admissibleSplits += 1;
    const { rel } = combineEstimates(leftEntry.rel, rightEntry.rel, crossing);
    const joinCost = leftEntry.rel.rows + rightEntry.rel.rows + rel.rows;
    const candidate: DpEntry = {
      mask: subset,
      tree: join(`j${subset}`, leftEntry.tree, rightEntry.tree),
      rel,
      cost: leftEntry.cost + rightEntry.cost + joinCost,
      splitsTried: subsetEntry.splitsTried,
      admissibleSplits: subsetEntry.admissibleSplits,
    };
    recordTrial({
      subset: maskKey(subset, aliases),
      left: maskKey(leftMask, aliases),
      right: maskKey(rightMask, aliases),
      crossing: crossing.length,
      admissible: true,
      reason: null,
      estimatedCost: candidate.cost,
    });
    if (prefer(candidate, subsetEntry) || !Number.isFinite(subsetEntry.cost)) {
      dp.set(subset, candidate);
    }
  };

  // Enumerate subsets by increasing cardinality so sub-plans always exist.
  for (let size = 2; size <= aliases.length; size++) {
    for (let subset = 1; subset <= full; subset++) {
      if (popcount(subset) !== size) continue;
      dp.set(subset, {
        mask: subset,
        tree: leaf(''),
        rel: { aliases: new Set(maskAliases(subset, aliases)), rows: 0, distinct: new Map() },
        cost: Infinity,
        splitsTried: 0,
        admissibleSplits: 0,
      });
      if (family === 'left-deep') {
        // Right child must be exactly one leaf; left is the rest.
        for (let i = 0; i < aliases.length; i++) {
          const bit = 1 << i;
          if (!(subset & bit)) continue;
          const rightMask = bit;
          const leftMask = subset ^ bit;
          if (leftMask === 0) continue;
          considerSplit(subset, leftMask, rightMask);
        }
      } else {
        // Every proper non-empty partition, canonicalized to avoid mirrors.
        let sub = (subset - 1) & subset;
        while (sub > 0) {
          const other = subset ^ sub;
          if (sub < other) considerSplit(subset, sub, other);
          sub = (sub - 1) & subset;
        }
      }
    }
  }

  const best = dp.get(full)!;
  if (!best || !Number.isFinite(best.cost)) {
    throw new Error('规划失败：连通的等值图理应存在无笛卡尔积的二叉树，请检查实验定义');
  }

  const validation = validateTree(exp, best.tree);
  if (!validation.ok) throw new Error(`规划器产出的树未通过校验：${validation.errors.join('；')}`);
  const estimate = estimateTree(stats, best.tree, validation.nodes);

  const states: DpState[] = [];
  for (let mask = 1; mask <= full; mask++) {
    const entry = dp.get(mask);
    if (!entry) continue;
    states.push({
      key: maskKey(mask, aliases),
      size: popcount(mask),
      reachable: Number.isFinite(entry.cost),
      bestCost: Number.isFinite(entry.cost) ? entry.cost : null,
      bestRows: Number.isFinite(entry.cost) ? entry.rel.rows : null,
      splitsTried: entry.splitsTried,
      admissibleSplits: entry.admissibleSplits,
    });
  }
  states.sort((a, b) => a.size - b.size || a.key.localeCompare(b.key));

  return {
    family,
    tree: best.tree,
    estimate,
    states,
    trials,
    totalStates: states.length,
    reachableStates: states.filter((s) => s.reachable).length,
    totalTrials,
    admissibleTrials,
    rejectedCartesian,
    elapsedMs: performance.now() - t0,
  };
}

function popcount(mask: number): number {
  let n = 0;
  let m = mask;
  while (m) {
    n += m & 1;
    m >>= 1;
  }
  return n;
}

/** Re-estimate any other validated tree (e.g. the scenario's original tree). */
export function estimateAnyTree(exp: JoinExperiment, stats: ExperimentStats, tree: JoinTree): TreeEstimate {
  const validation = validateTree(exp, tree);
  if (!validation.ok) throw new Error(validation.errors.join('；'));
  return estimateTree(stats, tree, validation.nodes);
}

export function internalsOf(exp: JoinExperiment, tree: JoinTree): InternalNode[] {
  return validateTree(exp, tree).nodes;
}
