// @vitest-environment node
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { exerciseFromJson, exerciseToJson } from '../state/db';
import { intCell } from './values';
import { createBaseTable, setBaseRows } from './table';
import { executePlan } from './executor';
import { allDemos } from '../data/demos';

describe('bigint survives persistence encoding', () => {
  it('a large integer key round-trips exactly (no float precision loss)', () => {
    const big = 123456789012345678901234567890n;
    const L = setBaseRows(createBaseTable('l', [{ name: 'id', type: 'int' }]), [[intCell(big)]]);
    const R = setBaseRows(createBaseTable('r', [{ name: 'id', type: 'int' }]), [[intCell(big)]]);
    const plan = {
      nodes: [
        { id: 'SL', kind: 'source' as const, tableId: L.id },
        { id: 'SR', kind: 'source' as const, tableId: R.id },
        {
          id: 'J',
          kind: 'join' as const,
          left: 'SL',
          right: 'SR',
          joinKind: 'inner' as const,
          strategy: 'hash' as const,
          leftKeys: ['l.id'],
          rightKeys: ['r.id'],
          leftAlias: 'l',
          rightAlias: 'r',
        },
      ],
      rootId: 'J',
    };
    const ex = { id: 'x', name: 'n', createdAt: 'a', updatedAt: 'b', tables: [L, R], plan, layout: {} };
    const back = exerciseFromJson(exerciseToJson(ex));
    const out = executePlan(back.tables, back.plan, { limit: null });
    expect(out.totalRows).toBe(1);
    expect(out.rows[0].values[0]).toEqual(intCell(big));

    // The same key off by one (in the last digit) must NOT match.
    const R2 = setBaseRows(createBaseTable('r', [{ name: 'id', type: 'int' }]), [[intCell(big + 1n)]]);
    const plan2 = {
      ...plan,
      nodes: plan.nodes.map((n) => (n.id === 'SR' ? { ...n, tableId: R2.id } : n)),
    };
    const miss = executePlan([L, R2], plan2, { limit: null });
    expect(miss.totalRows).toBe(0);
  });
});
