/**
 * Turn a validated join tree into real, fully materialized results.
 *
 * Two complementary paths are provided:
 *
 *   1. `materializeTree` — a small bag-complete hash-join evaluator owned by
 *      the laboratory. It keeps every intermediate relation (so each operator's
 *      real inputs/outputs can be shown next to its prediction) and tags every
 *      row with the MULTISET of base-row identities it came from. It implements
 *      the same NULL semantics as the main executor: a NULL in any join key
 *      never matches.
 *   2. `compileToPlan` — the same tree translated into the application's
 *      existing Plan/executor, used as an independent cross-check in tests.
 *
 * Equivalence of two trees is then judged on (a) canonical alias-qualified
 * value tuples as a multiset and (b) base-row identity multisets as a
 * multiset. Output ORDER is ignored; repeated rows are counted, never
 * collapsed into a set.
 */

import { Cell, valueKeyOf } from '../values';
import { BaseTable } from '../table';
import { ColumnSpec } from '../schema';
import { Plan, PlanNode } from '../plan';
import { executePlan } from '../executor';
import { CardPos } from '../../data/demos';
import { EquiCondition, JoinExperiment } from './model';
import { InternalNode, JoinTree, leafAliases, validateTree } from './tree';
import { ExperimentStats, collectStats } from './stats';

/** Hard stop so a pathological edit cannot freeze the tab on materialization. */
export const MATERIALIZE_CAP = 200_000;

export interface MatRow {
  /** Value per alias-qualified column "alias.column". */
  cells: Map<string, Cell>;
  /** Base-row identity multiset: "tableId:rid" -> multiplicity. */
  origins: Map<string, number>;
}

export interface ActualNode {
  nodeId: string;
  leftRows: number;
  rightRows: number;
  outRows: number;
  /** Same shape as the predicted per-join cost: left in + right in + out. */
  actualCost: number;
  conditions: EquiCondition[];
  /** Fully materialized output of this node. */
  rows: MatRow[];
}

export interface ActualTree {
  tree: JoinTree;
  nodes: ActualNode[];
  root: MatRow[];
  totalJoinCost: number;
  sourceReads: number;
  capped: boolean;
}

class MaterializeError extends Error {}

function leafRows(table: BaseTable): MatRow[] {
  return table.rows.map((r) => {
    const cells = new Map<string, Cell>();
    r.cells.forEach((cell, i) => cells.set(`${table.alias}.${table.columns[i].name}`, cell));
    // One base-row identity, multiplicity 1.
    const origins = new Map<string, number>([[`${table.id}:${r.rid}`, 1]]);
    return { cells, origins };
  });
}

function mergeOrigins(a: Map<string, number>, b: Map<string, number>): Map<string, number> {
  const out = new Map<string, number>(a);
  for (const [k, n] of b) out.set(k, (out.get(k) ?? 0) + n);
  return out;
}

function endpointSide(cond: EquiCondition, leftAliases: ReadonlySet<string>): { lRef: string; rRef: string } {
  const lOnLeft = leftAliases.has(cond.left.alias);
  return lOnLeft
    ? { lRef: `${cond.left.alias}.${cond.left.column}`, rRef: `${cond.right.alias}.${cond.right.column}` }
    : { lRef: `${cond.right.alias}.${cond.right.column}`, rRef: `${cond.left.alias}.${cond.left.column}` };
}

function compositeKey(row: MatRow, refs: string[]): string | null {
  const parts: string[] = [];
  for (const ref of refs) {
    const cell = row.cells.get(ref);
    if (!cell || cell.t === 'null') return null;
    // Column type is irrelevant for identity: valueKeyOf already tags types.
    parts.push(valueKeyOf(cell, cell.t === 'int' ? 'int' : cell.t === 'str' ? 'str' : 'bool'));
  }
  return JSON.stringify(parts);
}

function hashJoin(left: MatRow[], right: MatRow[], conditions: EquiCondition[], leftAliases: ReadonlySet<string>): MatRow[] {
  const oriented = conditions.map((c) => endpointSide(c, leftAliases));
  const rightRefs = oriented.map((o) => o.rRef);
  const leftRefs = oriented.map((o) => o.lRef);
  const buckets = new Map<string, MatRow[]>();
  for (const row of right) {
    const key = compositeKey(row, rightRefs);
    if (key === null) continue; // NULL key rows never enter an equality bucket
    const bucket = buckets.get(key);
    if (bucket) bucket.push(row);
    else buckets.set(key, [row]);
  }
  const out: MatRow[] = [];
  for (const lrow of left) {
    const key = compositeKey(lrow, leftRefs);
    if (key === null) continue;
    const matches = buckets.get(key);
    if (!matches) continue;
    for (const rrow of matches) {
      const cells = new Map<string, Cell>([...lrow.cells, ...rrow.cells]);
      out.push({ cells, origins: mergeOrigins(lrow.origins, rrow.origins) });
    }
  }
  return out;
}

/** Materialize every node of a validated tree, bottom-up. */
export function materializeTree(exp: JoinExperiment, tree: JoinTree, stats?: ExperimentStats): ActualTree {
  const validation = validateTree(exp, tree);
  if (!validation.ok) throw new MaterializeError(validation.errors.join('；'));
  const usedStats = stats ?? collectStats(exp);
  const byAlias = new Map(exp.tables.map((t) => [t.alias, t]));
  const rowsById = new Map<string, MatRow[]>();
  const nodes: ActualNode[] = [];
  let totalJoinCost = 0;
  let capped = false;
  let totalRows = 0;

  const ensure = (t: JoinTree): MatRow[] => {
    const cached = rowsById.get(t.id);
    if (cached) return cached;
    if (t.kind === 'leaf') {
      const rows = leafRows(byAlias.get(t.alias!)!);
      rowsById.set(t.id, rows);
      return rows;
    }
    const leftRows = ensure(t.left!);
    const rightRows = ensure(t.right!);
    const internal = validation.nodes.find((n) => n.id === t.id)!;
    const out = hashJoin(leftRows, rightRows, internal.conditions, new Set(leafAliases(t.left!)));
    totalRows += out.length;
    if (totalRows > MATERIALIZE_CAP) {
      capped = true;
      throw new MaterializeError(
        `中间结果累计超过 ${MATERIALIZE_CAP.toLocaleString('zh-CN')} 行，已停止物化以避免卡顿；规划估计与统计仍可查看。`,
      );
    }
    rowsById.set(t.id, out);
    const actualCost = leftRows.length + rightRows.length + out.length;
    totalJoinCost += actualCost;
    nodes.push({
      nodeId: t.id,
      leftRows: leftRows.length,
      rightRows: rightRows.length,
      outRows: out.length,
      actualCost,
      conditions: internal.conditions,
      rows: out,
    });
    return out;
  };

  const root = ensure(tree);
  return { tree, nodes, root, totalJoinCost, sourceReads: usedStats.sourceReads, capped };
}

/** Canonical column order used to normalize rows regardless of tree shape. */
export function canonicalColumns(exp: JoinExperiment): string[] {
  const out: string[] = [];
  for (const t of exp.tables) for (const c of t.columns) out.push(`${t.alias}.${c.name}`);
  return out;
}

function valueSignature(row: MatRow, columns: string[]): string {
  return columns
    .map((ref) => {
      const cell = row.cells.get(ref);
      if (!cell || cell.t === 'null') return '∅';
      return valueKeyOf(cell, cell.t === 'int' ? 'int' : cell.t === 'str' ? 'str' : 'bool');
    })
    .join('');
}

function originSignature(row: MatRow): string {
  return [...row.origins.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([k, n]) => `${k}×${n}`)
    .join('|');
}

export interface EquivalenceReport {
  equivalent: boolean;
  rowsA: number;
  rowsB: number;
  /** First canonical value-tuple whose multiplicity differs, if any. */
  firstValueDiff: string | null;
  /** First origin multiset whose multiplicity differs, if any. */
  firstOriginDiff: string | null;
  note: string;
}

function multisetDiff(signaturesA: string[], signaturesB: string[]): string | null {
  const a = [...signaturesA].sort();
  const b = [...signaturesB].sort();
  if (a.length !== b.length) return a.length > b.length ? '左侧行数更多' : '右侧行数更多';
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return `首个不一致项：${a[i]} ≠ ${b[i]}`;
  }
  return null;
}

/**
 * Bag-equivalence with provenance. Order-insensitive, multiplicity-sensitive;
 * equal value SETS with different counts still fail.
 */
export function checkEquivalence(exp: JoinExperiment, a: MatRow[], b: MatRow[]): EquivalenceReport {
  const columns = canonicalColumns(exp);
  const valueDiff = multisetDiff(a.map((r) => valueSignature(r, columns)), b.map((r) => valueSignature(r, columns)));
  const originDiff = multisetDiff(a.map(originSignature), b.map(originSignature));
  const equivalent = valueDiff === null && originDiff === null;
  return {
    equivalent,
    rowsA: a.length,
    rowsB: b.length,
    firstValueDiff: valueDiff,
    firstOriginDiff: originDiff,
    note: equivalent
      ? '两行数相同；按别名列规范化的值多重集与来源行身份多重集均一致（忽略输出顺序，保留重复次数）'
      : '结果不等价：见下方首个差异',
  };
}

interface BuiltNode {
  nodeId: string;
  schema: ColumnSpec[];
  /** "alias.column" -> current output column key inside this subtree. */
  keyMap: Map<string, string>;
}

/**
 * Translate a tree into the main engine's Plan (all inner hash joins). The
 * node ids match the tree ids so executed metrics line up with the lab's
 * per-node records.
 */
export function compileToPlan(exp: JoinExperiment, tree: JoinTree): { plan: Plan; layout: Record<string, CardPos> } {
  const validation = validateTree(exp, tree);
  if (!validation.ok) throw new Error(validation.errors.join('；'));
  const byAlias = new Map(exp.tables.map((t) => [t.alias, t]));
  const nodes: PlanNode[] = [];
  const layout: Record<string, CardPos> = {};
  let depth = 0;

  const build = (t: JoinTree): BuiltNode => {
    if (t.kind === 'leaf') {
      const table = byAlias.get(t.alias!)!;
      const nodeId = `src-${t.alias}`;
      nodes.push({ id: nodeId, kind: 'source', tableId: table.id });
      const schema: ColumnSpec[] = table.columns.map((c, i) => ({
        key: `${t.alias}.${c.name}`,
        name: `${t.alias}.${c.name}`,
        owner: t.alias!,
        base: c.name,
        type: c.type,
      }));
      layout[nodeId] = { x: 40, y: depth * 150 };
      const keyMap = new Map(schema.map((s) => [`${t.alias}.${s.base}`, s.key]));
      return { nodeId, schema, keyMap };
    }
    const l = build(t.left!);
    const r = build(t.right!);
    const internal: InternalNode = validation.nodes.find((n) => n.id === t.id)!;
    const leftAliases = new Set(leafAliases(t.left!));
    const leftKeys: string[] = [];
    const rightKeys: string[] = [];
    for (const cond of internal.conditions) {
      const o = endpointSide(cond, leftAliases);
      leftKeys.push(l.keyMap.get(o.lRef)!);
      rightKeys.push(r.keyMap.get(o.rRef)!);
    }
    nodes.push({
      id: t.id,
      kind: 'join',
      left: l.nodeId,
      right: r.nodeId,
      joinKind: 'inner',
      strategy: 'hash',
      leftKeys,
      rightKeys,
      leftAlias: 'l',
      rightAlias: 'r',
    });
    layout[t.id] = { x: 360 + depth * 280, y: depth * 150 };
    depth += 1;
    const schema: ColumnSpec[] = [
      ...l.schema.map((c, i) => ({ ...c, key: `${t.id}#l${i}` })),
      ...r.schema.map((c, i) => ({ ...c, key: `${t.id}#r${i}` })),
    ];
    const keyMap = new Map<string, string>();
    l.schema.forEach((c, i) => {
      const ref = `${c.owner}.${c.base}`;
      keyMap.set(ref, `${t.id}#l${i}`);
    });
    r.schema.forEach((c, i) => {
      const ref = `${c.owner}.${c.base}`;
      keyMap.set(ref, `${t.id}#r${i}`);
    });
    return { nodeId: t.id, schema, keyMap };
  };

  const root = build(tree);
  return { plan: { nodes, rootId: root.nodeId }, layout };
}

/** Independent cross-check: the main engine must produce the same bag. */
export function runWithMainEngine(exp: JoinExperiment, tree: JoinTree): { rowCount: number; rootError: string | null } {
  const { plan } = compileToPlan(exp, tree);
  const result = executePlan(exp.tables, plan, { limit: null });
  return { rowCount: result.totalRows ?? 0, rootError: result.error };
}
