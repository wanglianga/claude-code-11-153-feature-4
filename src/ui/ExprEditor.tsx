/**
 * Expression builder for WHERE/ON predicates. Composes columns, same-type
 * literals, comparisons, AND/OR/NOT and IS NULL. The literal's type is taken
 * from the sibling column (no implicit conversion is ever offered).
 */

import { ColType } from '../engine/values';
import { ColumnSpec } from '../engine/schema';
import {
  Expr,
  CompareOp,
  exprCol,
  exprLit,
  exprCmp,
  exprAnd,
  exprOr,
  exprNot,
  exprIsNull,
  exprIsNotNull,
  exprType,
} from '../engine/expr';

const COMPARE_OPS: Array<{ op: CompareOp; label: string }> = [
  { op: '=', label: '=' },
  { op: '<>', label: '<>' },
  { op: '<', label: '<' },
  { op: '<=', label: '<=' },
  { op: '>', label: '>' },
  { op: '>=', label: '>=' },
];

interface Props {
  expr: Expr;
  schema: ColumnSpec[];
  onChange: (next: Expr) => void;
  depth?: number;
}

function defaultLiteral(type: ColType | null): Expr {
  if (type === 'int') return exprLit('int', '0');
  if (type === 'bool') return exprLit('bool', 'true');
  return exprLit('str', 'text');
}

export function ExprEditor({ expr, schema, onChange, depth = 0 }: Props) {
  const colOptions = schema.map((c) => ({ key: c.key, name: c.name, type: c.type }));

  if (depth > 6) {
    return <div className="expr-error">表达式嵌套过深</div>;
  }

  switch (expr.kind) {
    case 'col':
      return (
        <select value={expr.ref} onChange={(e) => onChange(exprCol(e.target.value))}>
          {colOptions.length === 0 && <option value="">（无可用列）</option>}
          {colOptions.map((c) => (
            <option key={c.key} value={c.key}>
              {c.name} ({c.type})
            </option>
          ))}
        </select>
      );
    case 'lit':
      return (
        <span className="inline-row">
          <input
            className="lit-input"
            value={expr.raw}
            spellCheck={false}
            onChange={(e) => onChange({ kind: 'lit', type: expr.type, raw: e.target.value })}
          />
          <span className="type-pill">{expr.type}</span>
          <span className="hint">NULL 可输入</span>
        </span>
      );
    case 'cmp': {
      const lType = exprType(expr.left, schema);
      const rType = exprType(expr.right, schema);
      const type: ColType | null = lType === 'int' || lType === 'str' || lType === 'bool' ? lType : null;
      return (
        <div className="expr-node cmp">
          <ExprEditor expr={expr.left} schema={schema} onChange={(left) => onChange({ ...expr, left })} depth={depth + 1} />
          <select value={expr.op} onChange={(e) => onChange({ ...expr, op: e.target.value as CompareOp })}>
            {COMPARE_OPS.map((o) => (
              <option key={o.op} value={o.op}>
                {o.label}
              </option>
            ))}
          </select>
          {'kind' in expr.right && expr.right.kind === 'lit' ? (
            <LiteralEditor expr={expr.right} type={type ?? exprType(expr.right, schema) as ColType} onChange={(lit) => onChange({ ...expr, right: lit })} />
          ) : (
            <ExprEditor expr={expr.right} schema={schema} onChange={(right) => onChange({ ...expr, right })} depth={depth + 1} />
          )}
          {rType && lType && rType !== lType && <span className="expr-error">类型不一致（不会隐式转换）</span>}
        </div>
      );
    }
    case 'and':
    case 'or': {
      const isAnd = expr.kind === 'and';
      const swap = (items: Expr[]) => onChange(isAnd ? exprAnd(...items) : exprOr(...items));
      return (
        <div className="expr-node group">
          <div className="group-head">
            <strong>{isAnd ? 'AND' : 'OR'}</strong>
            <button className="mini" onClick={() => swap([...expr.items, exprCol(colOptions[0]?.key ?? '')])} disabled={!colOptions.length}>
              + 条件
            </button>
            <button className="mini" onClick={() => swap([...expr.items, { kind: 'isNull', item: exprCol(colOptions[0]?.key ?? '') }])} disabled={!colOptions.length}>
              + IS NULL
            </button>
          </div>
          {expr.items.length === 0 && <div className="hint">至少添加一个分支</div>}
          {expr.items.map((item, i) => (
            <div className="group-item" key={i}>
              <ExprEditor
                expr={item}
                schema={schema}
                onChange={(next) => swap(expr.items.map((x, j) => (j === i ? next : x)))}
                depth={depth + 1}
              />
              <button className="mini danger" onClick={() => swap(expr.items.filter((_, j) => j !== i))} disabled={expr.items.length <= 1}>
                ✕
              </button>
            </div>
          ))}
        </div>
      );
    }
    case 'not':
      return (
        <div className="expr-node">
          <strong>NOT</strong>
          <ExprEditor expr={expr.item} schema={schema} onChange={(item) => onChange({ ...expr, item })} depth={depth + 1} />
        </div>
      );
    case 'isNull':
    case 'isNotNull':
      return (
        <div className="expr-node">
          <ExprEditor expr={expr.item} schema={schema} onChange={(item) => onChange({ ...expr, item })} depth={depth + 1} />
          <select value={expr.kind} onChange={(e) => onChange(e.target.value === 'isNull' ? exprIsNull(expr.item) : exprIsNotNull(expr.item))}>
            <option value="isNull">IS NULL</option>
            <option value="isNotNull">IS NOT NULL</option>
          </select>
        </div>
      );
  }
}

function LiteralEditor({ expr, type, onChange }: { expr: Extract<Expr, { kind: 'lit' }>; type: ColType | null; onChange: (e: Expr) => void }) {
  if (type === 'bool') {
    return (
      <select value={expr.raw} onChange={(e) => onChange({ kind: 'lit', type: 'bool', raw: e.target.value })}>
        <option value="true">true</option>
        <option value="false">false</option>
        <option value="NULL">NULL</option>
      </select>
    );
  }
  return (
    <span className="inline-row">
      <input
        className="lit-input"
        value={expr.raw}
        spellCheck={false}
        onChange={(e) => onChange({ kind: 'lit', type: type ?? 'str', raw: e.target.value })}
      />
      <span className="type-pill">{expr.type}</span>
    </span>
  );
}

/** Replace a leaf with a different kind, seeding defaults sensibly. */
export function wrapExpr(expr: Expr, target: Expr['kind'], schema: ColumnSpec[]): Expr {
  const first = schema[0]?.key;
  switch (target) {
    case 'col':
      return exprCol(first ?? '');
    case 'lit':
      return defaultLiteral(schema[0]?.type ?? 'str');
    case 'cmp':
      return exprCmp('=', first ? exprCol(first) : defaultLiteral('int'), defaultLiteral(schema[0]?.type ?? 'int'));
    case 'and':
      return exprAnd(first ? exprIsNull(exprCol(first)) : defaultLiteral('bool'), defaultLiteral('bool'));
    case 'or':
      return exprOr(first ? exprIsNull(exprCol(first)) : defaultLiteral('bool'), defaultLiteral('bool'));
    case 'not':
      return exprNot(first ? exprIsNull(exprCol(first)) : defaultLiteral('bool'));
    case 'isNull':
      return exprIsNull(first ? exprCol(first) : defaultLiteral('str'));
    case 'isNotNull':
      return exprIsNotNull(first ? exprCol(first) : defaultLiteral('str'));
    default:
      return expr;
  }
}
