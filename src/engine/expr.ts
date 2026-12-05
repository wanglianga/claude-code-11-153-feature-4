/**
 * Expression language: column refs, same-type constants, comparisons,
 * AND / OR / NOT, IS NULL.
 *
 * Comparison against NULL yields UNKNOWN; WHERE keeps only TRUE. There is no
 * implicit numeric/string conversion. Integer maths stays in bigint.
 */

import { Cell, ColType, NULL_CELL, compareString, parseLiteral } from './values';
import { ColumnSpec, Relation, BagRow } from './schema';
import { Tri, cellToTri, triAnd, triNot, triOr } from './logic';

export type CompareOp = '=' | '<>' | '<' | '<=' | '>' | '>=';

export type Expr =
  | { kind: 'col'; ref: string } // column key
  | { kind: 'lit'; type: ColType; raw: string } // parsed lazily via parseLiteral
  | { kind: 'cmp'; op: CompareOp; left: Expr; right: Expr }
  | { kind: 'and'; items: Expr[] }
  | { kind: 'or'; items: Expr[] }
  | { kind: 'not'; item: Expr }
  | { kind: 'isNull'; item: Expr }
  | { kind: 'isNotNull'; item: Expr };

export const exprCol = (ref: string): Expr => ({ kind: 'col', ref });
export const exprLit = (type: ColType, raw: string): Expr => ({ kind: 'lit', type, raw });
export const exprCmp = (op: CompareOp, left: Expr, right: Expr): Expr => ({ kind: 'cmp', op, left, right });
export const exprAnd = (...items: Expr[]): Expr => ({ kind: 'and', items });
export const exprOr = (...items: Expr[]): Expr => ({ kind: 'or', items });
export const exprNot = (item: Expr): Expr => ({ kind: 'not', item });
export const exprIsNull = (item: Expr): Expr => ({ kind: 'isNull', item });
export const exprIsNotNull = (item: Expr): Expr => ({ kind: 'isNotNull', item });

export const TRUE_LITERAL: Expr = { kind: 'lit', type: 'bool', raw: 'true' };

export interface EvalContext {
  schema: ColumnSpec[];
  row: BagRow;
}

export class ExprError extends Error {}

function resolveColumn(ctx: EvalContext, ref: string): { index: number; spec: ColumnSpec } {
  const index = ctx.schema.findIndex((c) => c.key === ref);
  if (index < 0) throw new ExprError(`Unknown column reference "${ref}"`);
  return { index, spec: ctx.schema[index] };
}

/** Static type of an expression, or null for UNKNOWN (non-boolean). */
export function exprType(expr: Expr, schema: ColumnSpec[]): ColType | 'bool' | null {
  switch (expr.kind) {
    case 'col': {
      const s = schema.find((c) => c.key === expr.ref);
      return s ? s.type : null;
    }
    case 'lit':
      return expr.type;
    case 'cmp':
      return 'bool';
    case 'and':
    case 'or':
    case 'not':
    case 'isNull':
    case 'isNotNull':
      return 'bool';
  }
}

/** Whether an expression is boolean-valued (used by WHERE and ON). */
export function isBooleanExpr(expr: Expr, schema: ColumnSpec[]): boolean {
  return exprType(expr, schema) === 'bool';
}

function literalCell(expr: Extract<Expr, { kind: 'lit' }>): Cell {
  const cell = parseLiteral(expr.raw, expr.type);
  if (!cell) throw new ExprError(`Invalid ${expr.type} literal "${expr.raw}"`);
  return cell;
}

/** Evaluate an expression to a Cell (booleans may come back as NULL=UNKNOWN). */
export function evalCell(expr: Expr, ctx: EvalContext): Cell {
  switch (expr.kind) {
    case 'col': {
      const { index } = resolveColumn(ctx, expr.ref);
      return ctx.row.values[index] ?? NULL_CELL;
    }
    case 'lit':
      return literalCell(expr);
    case 'cmp':
      return compareValue(expr, ctx);
    case 'and':
    case 'or':
    case 'not':
    case 'isNull':
    case 'isNotNull': {
      const t = evalTri(expr, ctx);
      if (t === 'U') return NULL_CELL;
      return { t: 'bool', v: t === 'T' };
    }
  }
}

/** Comparison with SQL semantics: any NULL operand yields UNKNOWN. */
function compareValue(expr: Extract<Expr, { kind: 'cmp' }>, ctx: EvalContext): Cell {
  const l = evalCell(expr.left, ctx);
  const r = evalCell(expr.right, ctx);
  const lt = exprType(expr.left, ctx.schema);
  const rt = exprType(expr.right, ctx.schema);
  if (lt !== rt) {
    throw new ExprError(`Cannot compare ${lt} with ${rt}: no implicit conversion`);
  }
  if (l.t === 'null' || r.t === 'null') return NULL_CELL;
  const type = lt as ColType;
  let cmp: number;
  if (type === 'int' && l.t === 'int' && r.t === 'int') {
    cmp = l.v < r.v ? -1 : l.v > r.v ? 1 : 0;
  } else if (type === 'str' && l.t === 'str' && r.t === 'str') {
    cmp = compareString(l.v, r.v);
  } else if (type === 'bool' && l.t === 'bool' && r.t === 'bool') {
    cmp = l.v === r.v ? 0 : l.v ? 1 : -1;
  } else {
    throw new ExprError('Comparison operands do not match column type');
  }
  const truth =
    expr.op === '='
      ? cmp === 0
      : expr.op === '<>'
        ? cmp !== 0
        : expr.op === '<'
          ? cmp < 0
          : expr.op === '<='
            ? cmp <= 0
            : expr.op === '>'
              ? cmp > 0
              : cmp >= 0;
  return { t: 'bool', v: truth };
}

/** Evaluate boolean expression to TRUE / FALSE / UNKNOWN. */
export function evalTri(expr: Expr, ctx: EvalContext): Tri {
  switch (expr.kind) {
    case 'col':
    case 'cmp':
      return cellToTri(evalCell(expr, ctx));
    case 'lit':
      return cellToTri(literalCell(expr));
    case 'and': {
      let result: Tri = 'T';
      for (const item of expr.items) result = triAnd(result, evalTri(item, ctx));
      return result;
    }
    case 'or': {
      let result: Tri = 'F';
      for (const item of expr.items) result = triOr(result, evalTri(item, ctx));
      return result;
    }
    case 'not':
      return triNot(evalTri(expr.item, ctx));
    case 'isNull':
      return evalCell(expr.item, ctx).t === 'null' ? 'T' : 'F';
    case 'isNotNull':
      return evalCell(expr.item, ctx).t === 'null' ? 'F' : 'T';
  }
}

/** WHERE keeps rows whose predicate is TRUE; UNKNOWN is dropped. */
export function whereKeeps(expr: Expr, ctx: EvalContext): boolean {
  return evalTri(expr, ctx) === 'T';
}

/** Structural equality + hash for expression dedupe/diagnostics. */
export function exprEquals(a: Expr, b: Expr): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Human text for the UI, using display names when a schema is available. */
export function exprLabel(expr: Expr, schema?: ColumnSpec[]): string {
  const colName = (ref: string) => {
    const spec = schema?.find((c) => c.key === ref);
    return spec ? spec.name : ref;
  };
  switch (expr.kind) {
    case 'col':
      return colName(expr.ref);
    case 'lit':
      return expr.raw;
    case 'cmp':
      return `(${exprLabel(expr.left, schema)} ${expr.op} ${exprLabel(expr.right, schema)})`;
    case 'and':
      return expr.items.length ? expr.items.map((i) => exprLabel(i, schema)).join(' AND ') : '(empty AND)';
    case 'or':
      return expr.items.length ? expr.items.map((i) => exprLabel(i, schema)).join(' OR ') : '(empty OR)';
    case 'not':
      return `NOT ${exprLabel(expr.item, schema)}`;
    case 'isNull':
      return `${exprLabel(expr.item, schema)} IS NULL`;
    case 'isNotNull':
      return `${exprLabel(expr.item, schema)} IS NOT NULL`;
  }
}
