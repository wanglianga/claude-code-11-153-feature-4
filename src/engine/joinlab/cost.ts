/**
 * The unified cost model used by every plan in the laboratory.
 *
 * Independence / uniform-distribution assumption (an ESTIMATE only, never the
 * true row count):
 *
 *   rows(L ⋈_{c1..ck} R)
 *     = 0                                              if either side is empty
 *     = 0                                              if any join key has 0
 *                                                        distinct non-NULL
 *                                                        values on one side
 *     = rows(L) * rows(R) / Π_i max(V(L_i), V(R_i))   otherwise
 *
 * where V(x) is the number of distinct NON-NULL values of that key column in
 * the relation on that side. The max() in the denominator is the standard
 * selectivity choice that avoids divide-by-zero and never over-credits a key
 * whose domain is small on one side.
 *
 * After a join, every carried column's distinct-value estimate is capped to
 * lie within [0, output row count] while never exceeding its previous estimate.
 *
 * The cost of one join is rows-in(left) + rows-in(right) + rows-out; a tree's
 * predicted cost is the sum over all its joins. Source-table scans are charged
 * separately in the planning report (see stats.ts `sourceReads`).
 */

import { EquiCondition } from './model';
import { ExperimentStats, rowsOfAlias } from './stats';
import { InternalNode, JoinTree, internalNodes } from './tree';

export interface RelEstimate {
  aliases: Set<string>;
  rows: number;
  /** Estimated distinct non-NULL values per qualified column "alias.column". */
  distinct: Map<string, number>;
}

export interface JoinEstimate {
  rows: number;
  /** Per condition, the max(V(left), V(right)) denominator factor. */
  factors: { condition: EquiCondition; maxDistinct: number }[];
  /** True when the rule forces a zero estimate (empty side or zero V key). */
  forcedZero: boolean;
  zeroReason: string | null;
}

function distinctAt(rel: RelEstimate, alias: string, column: string): number {
  return rel.distinct.get(`${alias}.${column}`) ?? 0;
}

/** Estimate the output of one join given its crossing conditions. */
export function estimateJoin(left: RelEstimate, right: RelEstimate, conditions: EquiCondition[]): JoinEstimate {
  if (left.rows === 0 || right.rows === 0) {
    return {
      rows: 0,
      factors: conditions.map((condition) => ({ condition, maxDistinct: factorOf(condition, left, right) })),
      forcedZero: true,
      zeroReason: '有一侧输入为 0 行，连接输出直接估 0',
    };
  }
  const factors: JoinEstimate['factors'] = [];
  let denominator = 1;
  for (const condition of conditions) {
    const vL = sideDistinct(condition, left);
    const vR = sideDistinct(condition, right);
    // Separate rule from the max() divisor: if EITHER side has no usable
    // non-NULL value, no row on that side can match anything → estimate 0.
    // This also guarantees we never divide by zero.
    if (vL === 0 || vR === 0) {
      factors.push({ condition, maxDistinct: Math.max(vL, vR) });
      return {
        rows: 0,
        factors,
        forcedZero: true,
        zeroReason: `连接键 ${condition.left.alias}.${condition.left.column} = ${condition.right.alias}.${condition.right.column} 一侧非 NULL 不同值数为 0（左 ${vL} / 右 ${vR}），直接估 0，不做除法`,
      };
    }
    const maxDistinct = Math.max(vL, vR);
    factors.push({ condition, maxDistinct });
    denominator *= maxDistinct;
  }
  const raw = (left.rows * right.rows) / denominator;
  return { rows: Math.round(raw), factors, forcedZero: false, zeroReason: null };
}

function factorOf(condition: EquiCondition, left: RelEstimate, right: RelEstimate): number {
  return Math.max(sideDistinct(condition, left), sideDistinct(condition, right));
}

/** Distinct count of the endpoint that belongs to this relation. */
function sideDistinct(condition: EquiCondition, rel: RelEstimate): number {
  const ref = rel.aliases.has(condition.left.alias) ? condition.left : condition.right;
  return distinctAt(rel, ref.alias, ref.column);
}

/** Apply the output distinct-value cap after a join. */
function propagateDistinct(left: RelEstimate, right: RelEstimate, outRows: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const [key, v] of left.distinct) out.set(key, Math.min(v, outRows));
  for (const [key, v] of right.distinct) out.set(key, Math.min(v, outRows));
  return out;
}

/** Leaf estimate straight from collected statistics. */
export function leafEstimate(stats: ExperimentStats, alias: string): RelEstimate {
  const distinct = new Map<string, number>();
  for (const stat of stats.columnStats.values()) {
    if (stat.ref.alias === alias) distinct.set(`${alias}.${stat.ref.column}`, stat.distinctNonNull);
  }
  return { aliases: new Set([alias]), rows: rowsOfAlias(stats, alias), distinct };
}

export interface NodeEstimate {
  nodeId: string;
  leftRows: number;
  rightRows: number;
  outRows: number;
  joinCost: number;
  conditions: EquiCondition[];
  detail: JoinEstimate;
}

export interface TreeEstimate {
  tree: JoinTree;
  /** Per internal node, post-order. */
  nodes: NodeEstimate[];
  /** Sum over joins of (left in + right in + out). */
  totalCost: number;
  rootRows: number;
  relationById: Map<string, RelEstimate>;
}

/**
 * Walk a validated tree bottom-up and attach a predicted row count / cost to
 * every internal node. Each node's conditions come from the LCA rule, so the
 * estimate always reflects conditions that are actually applicable there.
 */
export function estimateTree(stats: ExperimentStats, tree: JoinTree, internals: InternalNode[]): TreeEstimate {
  const relationById = new Map<string, RelEstimate>();
  const nodes: NodeEstimate[] = [];
  let totalCost = 0;

  const ensureLeaf = (t: JoinTree): RelEstimate => {
    const existing = relationById.get(t.id);
    if (existing) return existing;
    const rel = leafEstimate(stats, t.alias!);
    relationById.set(t.id, rel);
    return rel;
  };

  for (const node of internals) {
    const leftRel = node.left.kind === 'leaf' ? ensureLeaf(node.left) : relationById.get(node.left.id)!;
    const rightRel = node.right.kind === 'leaf' ? ensureLeaf(node.right) : relationById.get(node.right.id)!;
    const detail = estimateJoin(leftRel, rightRel, node.conditions);
    const outRows = detail.rows;
    const joinCost = leftRel.rows + rightRel.rows + outRows;
    totalCost += joinCost;
    const aliases = new Set<string>([...leftRel.aliases, ...rightRel.aliases]);
    const rel: RelEstimate = {
      aliases,
      rows: outRows,
      distinct: propagateDistinct(leftRel, rightRel, outRows),
    };
    relationById.set(node.id, rel);
    nodes.push({
      nodeId: node.id,
      leftRows: leftRel.rows,
      rightRows: rightRel.rows,
      outRows,
      joinCost,
      conditions: node.conditions,
      detail,
    });
  }
  const rootRows = relationById.get(tree.id)?.rows ?? 0;
  return { tree, nodes, totalCost, rootRows, relationById };
}

/** Convenience for the planner's DP: estimate one combination on the fly. */
export function combineEstimates(
  left: RelEstimate,
  right: RelEstimate,
  conditions: EquiCondition[],
): { rel: RelEstimate; detail: JoinEstimate } {
  const detail = estimateJoin(left, right, conditions);
  const aliases = new Set<string>([...left.aliases, ...right.aliases]);
  return {
    rel: { aliases, rows: detail.rows, distinct: propagateDistinct(left, right, detail.rows) },
    detail,
  };
}

export function subsetKey(aliases: ReadonlySet<string>): string {
  return [...aliases].sort().join('|');
}
