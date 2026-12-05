// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { executePlan } from '../engine/executor';
import { allDemos } from '../data/demos';
import { findJoinOrigin, resolveSides } from './provenance';

function demo(id: string) {
  const d = allDemos().find((x) => x.id === id);
  if (!d) throw new Error('missing ' + id);
  return d;
}

describe('row-side provenance', () => {
  it('finds the join origin through a projection chain', () => {
    const d = demo('bag');
    const out = executePlan(d.tables, d.plan, { limit: null });
    // Rows of this plan come from a join -> project chain.
    const sides = resolveSides(out, out.rows[0]);
    expect(sides).not.toBeNull();
    expect(sides![0].label).toBe('左侧来源行');
    expect(sides![1].label).toBe('右侧来源行');
    expect(sides![0].note).toContain('来源表');
    expect(sides![1].note).toContain('来源表');
  });

  it('reports a padding row as unmatched on the right', () => {
    const d = demo('null-keys');
    const leftPlan = {
      ...d.plan,
      nodes: d.plan.nodes.map((n) => (n.kind === 'join' ? { ...n, joinKind: 'left' as const } : n)),
    };
    const out = executePlan(d.tables, leftPlan, { limit: null });
    expect(out.totalRows).toBe(5);
    const padded = resolveSides(out, out.rows[4]);
    expect(padded![1].row).toBeNull();
    expect(padded![1].note).toContain('无匹配');
    expect(padded![0].note).toContain('来源表');
  });

  it('still resolves through a filter after the left join', () => {
    const d = demo('null-filter');
    const out = executePlan(d.tables, d.plan, { limit: null });
    expect(out.totalRows).toBe(1);
    const sides = resolveSides(out, out.rows[0]);
    expect(sides).not.toBeNull();
    expect(sides![1].note).toContain('无匹配');
    expect(findJoinOrigin(out.rows[0])).not.toBeNull();
  });
});
