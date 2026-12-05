// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { intCell, strCell, NULL_CELL, Cell } from './values';
import { Plan } from './plan';
import { BaseTable, createBaseTable, setBaseRows, copyBaseRow } from './table';
import { executePlan } from './executor';

const I = (n: number) => intCell(BigInt(n));
const S = (s: string) => strCell(s);

function makeTables(): [BaseTable, BaseTable] {
  const L = setBaseRows(
    createBaseTable('s', [
      { name: 'id', type: 'int' },
      { name: 'name', type: 'str' },
    ]),
    [[I(1), S('a')], [I(1), S('a')], [I(2), S('b')], [NULL_CELL, S('n')]],
  );
  const R = setBaseRows(
    createBaseTable('r', [
      { name: 'id', type: 'int' },
      { name: 'tag', type: 'str' },
    ]),
    [[I(1), S('x')], [I(1), S('y')], [I(2), S('z')]],
  );
  return [L, R];
}

function plan(tables: BaseTable[]): Plan {
  const [L, R] = tables;
  return {
    nodes: [
      { id: 'SL', kind: 'source', tableId: L.id },
      { id: 'SR', kind: 'source', tableId: R.id },
      { id: 'f1', kind: 'filter', input: 'SL', predicate: { kind: 'cmp', op: '=', left: { kind: 'col', ref: 's.id' }, right: { kind: 'lit', type: 'int', raw: '1' } } },
      { id: 'pj', kind: 'project', input: 'f1', columns: ['s.id', 's.name'] },
      {
        id: 'J',
        kind: 'join',
        left: 'pj',
        right: 'SR',
        joinKind: 'inner',
        strategy: 'hash',
        leftKeys: ['s.id'],
        rightKeys: ['r.id'],
        leftAlias: 's',
        rightAlias: 'r',
      },
      { id: 'pj2', kind: 'project', input: 'J', columns: ['J#l0', 'J#r1'] },
    ],
    rootId: 'pj2',
  };
}

describe('filter→project→join→project chain', () => {
  it('counts and multiplicity stay consistent', () => {
    const [L, R] = makeTables();
    const p = plan([L, R]);
    const out = executePlan([L, R], p, { limit: null });
    // Filter keeps the 2 duplicate (1,a) rows; join with 2 right-side id=1 rows
    // gives 2×2 = 4 output rows; the final projection keeps all 4.
    expect(out.totalRows).toBe(4);
    expect(out.rows.every((r) => r.values[0].t === 'int' && r.values[1].t === 'str')).toBe(true);
  });

  it('LEFT join on this chain pads nothing extra when all filtered rows match', () => {
    const [L, R] = makeTables();
    const p: Plan = {
      ...plan([L, R]),
      nodes: plan([L, R]).nodes.map((n) => (n.kind === 'join' ? { ...n, joinKind: 'left' as const } : n)),
    };
    const out = executePlan([L, R], p, { limit: null });
    expect(out.totalRows).toBe(4);
  });

  it('copying a base row changes result count without changing plan', () => {
    const [L, R] = makeTables();
    // Copy the (1,a) row -> 3 duplicate (1,a) rows -> join gives 6 rows.
    const L2 = copyBaseRow(L, 1);
    const p = plan([L2, R]);
    const out = executePlan([L2, R], p, { limit: null });
    expect(out.totalRows).toBe(6);
  });
});
