// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { intCell } from './values';
import { Plan } from './plan';
import { BaseTable, createBaseTable, setBaseRows } from './table';
import { executePlan } from './executor';

const I = (n: number) => intCell(BigInt(n));

function table(alias: string, rows: number[], offset = 0): BaseTable {
  return setBaseRows(createBaseTable(alias, [{ name: 'id', type: 'int' }]), rows.map((r) => [I(r + offset)]));
}

function disjointPlan(left: BaseTable, right: BaseTable): Plan {
  return {
    nodes: [
      { id: 'L', kind: 'source', tableId: left.id },
      { id: 'R', kind: 'source', tableId: right.id },
      {
        id: 'J',
        kind: 'join',
        left: 'L',
        right: 'R',
        joinKind: 'inner',
        strategy: 'nested',
        leftKeys: ['l.id'],
        rightKeys: ['r.id'],
        leftAlias: 'l',
        rightAlias: 'r',
      },
    ],
    rootId: 'J',
  };
}

describe('peek budget for non-producing nested joins', () => {
  it('a peek stops early on a pathological nested scan and reports unknown totals', () => {
    // 10,000 left rows vs 50 right rows with disjoint keys: no output ever.
    const L = table('l', Array.from({ length: 10_000 }, (_, i) => i));
    const R = table('r', Array.from({ length: 50 }, (_, i) => i), 100000);
    const plan = disjointPlan(L, R);
    const out = executePlan([L, R], plan, { limit: 20 });
    // The peek left-row budget is max(20*400, 8000) = 8000 < 10,000 eligible scans.
    expect(out.complete).toBe(false);
    expect(out.totalRowsEmitted).toBe(0);
    expect(out.totalRows).toBeNull();
    expect(out.metrics.totalRows).toBeNull();

    // A full run has a far larger budget and completes this (still empty) join.
    const full = executePlan([L, R], plan, { limit: null });
    expect(full.complete).toBe(true);
    expect(full.totalRows).toBe(0);
  });
});
