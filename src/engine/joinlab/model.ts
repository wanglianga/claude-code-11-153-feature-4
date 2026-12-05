/**
 * Join-order laboratory: the declarative model of an inner-join experiment.
 *
 * An experiment is deliberately narrower than the general canvas:
 *   - 2 to 12 base tables, every one with a DISTINCT alias;
 *   - a single connected graph of equality conditions (equi-join only);
 *   - inner joins only — no LEFT JOIN, no window functions, no correlated
 *     subqueries can ever enter a reordering here.
 *
 * The model never stores a join tree itself. A tree is proposed by the
 * planner (`tree.ts`) over exactly these tables and conditions, so two
 * different trees always describe the same query logic.
 */

import { ColType } from '../values';
import { BaseTable } from '../table';

export const MIN_TABLES = 2;
export const MAX_TABLES = 12;

/** One endpoint of an equality condition: a column of one aliased table. */
export interface ColumnRef {
  alias: string;
  column: string;
}

/**
 * One equi-join condition `left = right`. Endpoints always live on different
 * tables. The id is stable across reorderings, so a tree can state exactly
 * which conditions it applies at each join.
 */
export interface EquiCondition {
  id: string;
  left: ColumnRef;
  right: ColumnRef;
}

export interface JoinExperiment {
  id: string;
  title: string;
  /** Teaching note shown above the panel. */
  blurb: string;
  /** All tables carry distinct aliases; length is within [2, 12]. */
  tables: BaseTable[];
  /** Connected (after validation) equality-condition graph. */
  conditions: EquiCondition[];
}

export function refKey(ref: ColumnRef): string {
  return `${ref.alias}.${ref.column}`;
}

export function conditionLabel(c: EquiCondition): string {
  return `${refKey(c.left)} = ${refKey(c.right)}`;
}

/** Column lookup helper: the table alias and the bare column name. */
export function findColumn(
  exp: JoinExperiment,
  ref: ColumnRef,
): { table: BaseTable; index: number; type: ColType } | null {
  const table = exp.tables.find((t) => t.alias === ref.alias);
  if (!table) return null;
  const index = table.columns.findIndex((c) => c.name === ref.column);
  if (index < 0) return null;
  return { table, index, type: table.columns[index].type };
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

/**
 * Validate every hard rule of the laboratory. The planner refuses to run on an
 * invalid experiment — it never silently repairs a disconnected graph or a
 * condition that references a missing column.
 */
export function validateExperiment(exp: JoinExperiment): ValidationResult {
  const errors: string[] = [];
  collectErrors(exp, errors);
  return { ok: errors.length === 0, errors };
}

function collectErrors(exp: JoinExperiment, errors: string[]): string[] {
  const n = exp.tables.length;
  if (n < MIN_TABLES || n > MAX_TABLES) {
    errors.push(`内连接实验只接受 ${MIN_TABLES}–${MAX_TABLES} 张基础表，当前为 ${n} 张`);
  }
  const aliases = new Set<string>();
  for (const t of exp.tables) {
    if (!t.alias.trim()) errors.push('存在没有别名的基础表');
    else if (aliases.has(t.alias)) errors.push(`基础表别名重复：${t.alias}`);
    aliases.add(t.alias);
  }
  const condIds = new Set<string>();
  const adjacency = new Map<string, Set<string>>();
  for (const c of exp.conditions) {
    if (condIds.has(c.id)) errors.push(`等值条件 id 重复：${c.id}`);
    condIds.add(c.id);
    if (c.left.alias === c.right.alias) {
      errors.push(`条件 ${conditionLabel(c)} 的两端在同一张表上，必须跨表`);
      continue;
    }
    const l = findColumn(exp, c.left);
    const r = findColumn(exp, c.right);
    if (!l) errors.push(`条件 ${conditionLabel(c)} 左端点列不存在`);
    if (!r) errors.push(`条件 ${conditionLabel(c)} 右端点列不存在`);
    if (l && r && l.type !== r.type) {
      errors.push(`条件 ${conditionLabel(c)} 两端类型不同：${l.type} vs ${r.type}（不做隐式转换）`);
    }
    if (l && r) {
      if (!adjacency.has(c.left.alias)) adjacency.set(c.left.alias, new Set());
      if (!adjacency.has(c.right.alias)) adjacency.set(c.right.alias, new Set());
      adjacency.get(c.left.alias)!.add(c.right.alias);
      adjacency.get(c.right.alias)!.add(c.left.alias);
    }
  }
  if (exp.conditions.length === 0) {
    errors.push('至少需要一条等值连接条件，否则只能得到笛卡尔积');
  }
  // Connectivity over the table graph induced by the (valid) conditions.
  if (aliases.size === n && n > 0) {
    const start = exp.tables[0].alias;
    const seen = new Set<string>([start]);
    const stack = [start];
    while (stack.length) {
      const a = stack.pop()!;
      for (const b of adjacency.get(a) ?? []) {
        if (!seen.has(b)) {
          seen.add(b);
          stack.push(b);
        }
      }
    }
    const unreachable = exp.tables.map((t) => t.alias).filter((a) => !seen.has(a));
    if (unreachable.length) {
      errors.push(`等值条件图不连通，表 ${unreachable.join('、')} 没有任何等值条件接入，重排会产生笛卡尔积`);
    }
  }
  return errors;
}

export function assertValid(exp: JoinExperiment): void {
  const v = validateExperiment(exp);
  if (!v.ok) throw new Error(v.errors.join('；'));
}

/** Conditions whose two endpoint tables are both inside `aliases`. */
export function conditionsWithin(exp: JoinExperiment, aliases: ReadonlySet<string>): EquiCondition[] {
  return exp.conditions.filter(
    (c) => aliases.has(c.left.alias) && aliases.has(c.right.alias),
  );
}

/** Conditions crossing the cut between a subset and its complement. */
export function conditionsAcross(
  exp: JoinExperiment,
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): EquiCondition[] {
  return exp.conditions.filter(
    (c) =>
      (left.has(c.left.alias) && right.has(c.right.alias)) ||
      (right.has(c.left.alias) && left.has(c.right.alias)),
  );
}
