// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { intCell, strCell, boolCell, Cell } from './values';
import { compilePlan, Plan, planStatus, validateExpr } from './plan';
import { exprCol, exprLit, exprCmp } from './expr';
import { BaseTable, createBaseTable, setBaseRows } from './table';

const I = (n: number) => intCell(BigInt(n));

function srcPlan(table: BaseTable, nodes: Plan['nodes'], rootId: string): Plan {
  return { nodes: [{ id: 'S', kind: 'source', tableId: table.id }, ...nodes], rootId };
}

describe('plan validation', () => {
  const T = setBaseRows(
    createBaseTable('s', [
      { name: 'id', type: 'int' },
      { name: 'label', type: 'str' },
    ]),
    [[I(1), strCell('a')]],
  );

  it('rejects a non-boolean WHERE predicate', () => {
    const plan = srcPlan(T, [{ id: 'F', kind: 'filter', input: 'S', predicate: exprCol('s.id') }], 'F');
    const info = compilePlan([T], plan).get('F')!;
    expect(info.error).toContain('布尔');
  });

  it('rejects comparing int with str (no implicit conversion)', () => {
    const e = exprCmp('=', exprCol('s.id'), exprLit('str', '1'));
    expect(validateExpr(e, [{ key: 's.id', name: 'id', owner: 's', base: 'id', type: 'int' }])).toContain('类型');
  });

  it('rejects a join whose keys have different types', () => {
    const L = T;
    const R = setBaseRows(createBaseTable('r', [{ name: 'id', type: 'str' }]), [[strCell('1')]]);
    const plan: Plan = {
      nodes: [
        { id: 'SL', kind: 'source', tableId: L.id },
        { id: 'SR', kind: 'source', tableId: R.id },
        {
          id: 'J',
          kind: 'join',
          left: 'SL',
          right: 'SR',
          joinKind: 'inner',
          strategy: 'hash',
          leftKeys: ['s.id'],
          rightKeys: ['r.id'],
          leftAlias: 'l',
          rightAlias: 'r',
        },
      ],
      rootId: 'J',
    };
    const infos = compilePlan([L, R], plan);
    expect(infos.get('J')!.error).toContain('类型');
    expect(planStatus(plan, infos).ok).toBe(false);
  });

  it('rejects a disconnected root and dangling filter input', () => {
    const plan: Plan = {
      nodes: [
        { id: 'S', kind: 'source', tableId: T.id },
        { id: 'F', kind: 'filter', input: null, predicate: exprLit('bool', 'true') },
      ],
      rootId: 'F',
    };
    const infos = compilePlan([T], plan);
    expect(planStatus(plan, infos).ok).toBe(false);
    expect(infos.get('F')!.error).toContain('未连接');
  });

  it('an unreachable draft card does not block a valid root', () => {
    const plan: Plan = {
      nodes: [
        { id: 'S', kind: 'source', tableId: T.id },
        { id: 'Draft', kind: 'join', left: null, right: null, joinKind: 'inner', strategy: 'hash', leftKeys: [], rightKeys: [], leftAlias: 'l', rightAlias: 'r' },
      ],
      rootId: 'S',
    };
    const infos = compilePlan([T], plan);
    expect(infos.get('Draft')!.error).not.toBeNull();
    expect(planStatus(plan, infos).ok).toBe(true);
  });
});
