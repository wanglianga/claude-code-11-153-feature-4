// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { boolCell, intCell, strCell, Cell, NULL_CELL } from './values';
import { triAnd, triNot, triOr, Tri } from './logic';
import { compilePlan, Plan, PlanNode } from './plan';
import { BaseTable, createBaseTable, setBaseRows } from './table';
import { executePlan, traceRow } from './executor';

const I = (n: number | string) => intCell(BigInt(n));
const S = (s: string) => strCell(s);

function table(alias: string, cols: Array<['int' | 'str' | 'bool', string]>, rows: Cell[][]): BaseTable {
  const t = createBaseTable(alias, cols.map(([type, name]) => ({ name, type })));
  return setBaseRows(t, rows);
}

function joinPlan(
  lt: BaseTable,
  rt: BaseTable,
  joinKind: 'inner' | 'left',
  strategy: 'hash' | 'nested',
  extra?: PlanNode[],
): Plan {
  const srcL: PlanNode = { id: 'srcL', kind: 'source', tableId: lt.id };
  const srcR: PlanNode = { id: 'srcR', kind: 'source', tableId: rt.id };
  const join: PlanNode = {
    id: 'jn',
    kind: 'join',
    left: 'srcL',
    right: 'srcR',
    joinKind,
    strategy,
    leftKeys: ['l.id'],
    rightKeys: ['r.id'],
    leftAlias: 'l',
    rightAlias: 'r',
  };
  const nodes = [srcL, srcR, join, ...(extra ?? [])];
  const rootId = extra && extra.length ? extra[extra.length - 1].id : 'jn';
  return { nodes, rootId };
}

describe('three-valued logic', () => {
  const T: Tri = 'T';
  const F: Tri = 'F';
  const U: Tri = 'U';
  it('matches Kleene truth tables', () => {
    expect(triNot(U)).toBe(U);
    expect(triAnd(F, U)).toBe(F);
    expect(triAnd(T, U)).toBe(U);
    expect(triAnd(U, U)).toBe(U);
    expect(triOr(T, U)).toBe(T);
    expect(triOr(F, U)).toBe(U);
    expect(triOr(U, U)).toBe(U);
  });
});

describe('NULL-safe joins and bags', () => {
  const L = table('l', [['int', 'id']], [[I(1)], [I(1)], [NULL_CELL]]);
  const R = table('r', [['int', 'id']], [[I(1)], [I(1)]]);

  it('inner join emits 4 rows, left join 5', () => {
    const inner = executePlan([L, R], joinPlan(L, R, 'inner', 'hash'));
    expect(inner.totalRows).toBe(4);
    const left = executePlan([L, R], joinPlan(L, R, 'left', 'hash'));
    expect(left.totalRows).toBe(5);
  });

  it('projection keeps bag multiplicity', () => {
    const proj: PlanNode = { id: 'pj', kind: 'project', input: 'jn', columns: ['jn#l0'] };
    const out = executePlan([L, R], joinPlan(L, R, 'inner', 'hash', [proj]));
    expect(out.totalRows).toBe(4);
    expect(out.rows.every((r) => r.values[0].t === 'int')).toBe(true);
  });

  it('WHERE right.id IS NULL keeps only the padded miss', () => {
    const f: PlanNode = {
      id: 'flt',
      kind: 'filter',
      input: 'jn',
      predicate: { kind: 'isNull', item: { kind: 'col', ref: 'jn#r0' } },
    };
    const out = executePlan([L, R], joinPlan(L, R, 'left', 'hash', [f]));
    expect(out.totalRows).toBe(1);
    expect(out.rows[0].values[1]).toEqual(NULL_CELL);
    expect(out.rows[0].parents?.r).toBeNull();
  });

  it('right.id = NULL matches nothing', () => {
    const f: PlanNode = {
      id: 'flt',
      kind: 'filter',
      input: 'jn',
      predicate: {
        kind: 'cmp',
        op: '=',
        left: { kind: 'col', ref: 'jn#r0' },
        right: { kind: 'lit', type: 'int', raw: 'NULL' },
      },
    };
    const out = executePlan([L, R], joinPlan(L, R, 'left', 'hash', [f]));
    expect(out.totalRows).toBe(0);
  });

  it('NULL keys never enter hash buckets; both strategies agree on row count', () => {
    const hash = executePlan([L, R], joinPlan(L, R, 'inner', 'hash'));
    const nested = executePlan([L, R], joinPlan(L, R, 'inner', 'nested'));
    expect(hash.metrics.nullKeySkipped).toBe(1);
    expect(nested.metrics.nullKeySkipped).toBeGreaterThan(0);
    expect(hash.totalRows).toBe(4);
    expect(nested.totalRows).toBe(4);
    expect(hash.metrics.hashBuilds).toBe(2);
    expect(hash.metrics.bucketProbes).toBe(2);
  });

  it('peek reports unknown total until complete using the same plan', () => {
    const plan = joinPlan(L, R, 'left', 'hash');
    const full = executePlan([L, R], plan, { limit: null });
    expect(full.complete).toBe(true);
    expect(full.totalRows).toBe(5);
    const peek = executePlan([L, R], plan, { limit: 3 });
    expect(peek.complete).toBe(false);
    expect(peek.totalRows).toBeNull();
    expect(peek.metrics.totalRows).toBeNull();
    expect(peek.totalRowsEmitted).toBe(3);
  });

  it('trace shows padding on the unmatched left row and two sides otherwise', () => {
    const out = executePlan([L, R], joinPlan(L, R, 'left', 'hash'));
    expect(out.totalRows).toBe(5);
    const padded = traceRow(out, out.rows[4]);
    expect(padded.children[1].label).toContain('无匹配');
    const matched = traceRow(out, out.rows[0]);
    expect(matched.children.length).toBe(2);
  });

  it('self-join aliases distinguish both sides', () => {
    const plan: Plan = {
      nodes: [
        { id: 'a', kind: 'source', tableId: L.id },
        { id: 'b', kind: 'source', tableId: L.id },
        {
          id: 'j',
          kind: 'join',
          left: 'a',
          right: 'b',
          joinKind: 'inner',
          strategy: 'nested',
          leftKeys: ['l.id'],
          rightKeys: ['l.id'],
          leftAlias: 'a',
          rightAlias: 'b',
        },
      ],
      rootId: 'j',
    };
    const info = compilePlan([L], plan).get('j')!;
    expect(info.error).toBeNull();
    expect(info.schema.map((c) => c.name)).toEqual(['a.id', 'b.id']);
  });

  it('empty right table: left join pads every left row', () => {
    const L2 = table('l', [['int', 'id']], [[I(1)], [I(2)]]);
    const R2 = table('r', [['int', 'id']], []);
    const out = executePlan([L2, R2], joinPlan(L2, R2, 'left', 'hash'));
    expect(out.totalRows).toBe(2);
    expect(out.rows.every((r) => r.values[1].t === 'null')).toBe(true);
  });

  it('large duplicate-key join: counts and early output work', () => {
    const bigL = table('l', [['int', 'id']], Array.from({ length: 500 }, (_, i) => [I(i % 10)]));
    const bigR = table('r', [['int', 'id']], Array.from({ length: 500 }, (_, i) => [I(i % 10)]));
    const hash = executePlan([bigL, bigR], joinPlan(bigL, bigR, 'inner', 'hash'));
    const nested = executePlan([bigL, bigR], joinPlan(bigL, bigR, 'inner', 'nested'), { limit: 20 });
    expect(hash.totalRows).toBe(500 * 50);
    expect(hash.metrics.comparisons).toBe(25000);
    expect(hash.metrics.hashBuilds).toBe(500);
    expect(nested.complete).toBe(false);
    expect(nested.totalRows).toBeNull();
    expect(nested.metrics.firstOutMs).not.toBeNull();
  });

  it('string comparison is code-point based, not locale', () => {
    const a = table('a', [['str', 'k']], [[S('z')]]);
    const b = table('b', [['str', 'k']], [[S('\u{1F600}')]]);
    const plan: Plan = {
      nodes: [
        { id: 'a', kind: 'source', tableId: a.id },
        {
          id: 'f',
          kind: 'filter',
          input: 'a',
          predicate: {
            kind: 'cmp',
            op: '<',
            left: { kind: 'col', ref: 'a.k' },
            right: { kind: 'lit', type: 'str', raw: '\u{1F600}' },
          },
        },
      ],
      rootId: 'f',
    };
    const out = executePlan([a, b], plan);
    expect(out.totalRows).toBe(1);
  });
});
