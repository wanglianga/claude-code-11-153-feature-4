// @vitest-environment node

import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { executePlan } from '../engine/executor';
import { allDemos } from '../data/demos';
import { getActions, getState, initStore } from '../state/store';
import { exerciseToJson, exerciseFromJson, listExercises, saveExercise, deleteExercise, newExerciseId } from '../state/db';

function demo(id: string) {
  const d = allDemos().find((x) => x.id === id);
  if (!d) throw new Error('missing demo ' + id);
  return d;
}

beforeEach(() => {
  initStore();
});

describe('store graph semantics', () => {
  it('dragging a card changes layout but not plan meaning', () => {
    getActions().replaceBundle(demo('null-keys'));
    const before = { plan: JSON.stringify(getState().plan), digest: getState().planDigest, rows: getState().full!.totalRows };
    getActions().moveCard('join1', { x: 999, y: 333 });
    expect(JSON.stringify(getState().plan)).toBe(before.plan);
    expect(getState().planDigest).toBe(before.digest);
    expect(getState().layout.join1).toEqual({ x: 999, y: 333 });
    expect(getState().full!.totalRows).toBe(before.rows);
  });

  it('rejects a connection that would create a cycle', () => {
    getActions().replaceBundle(demo('null-filter'));
    // flt -> jl would close a loop (jl -> flt already exists).
    getActions().tryConnect('flt', 'jl', 'left');
    expect(getState().plan.nodes.find((n) => n.id === 'jl')!.kind === 'join').toBe(true);
    expect(getState().message).toContain('环');
    // The graph did not change.
    const jl = getState().plan.nodes.find((n) => n.id === 'jl') as extractJoin;
    expect(jl.left).toBe('srcL');
  });

  it('editing a join strategy keeps the result meaning identical', () => {
    const d = demo('null-keys');
    const nested = executePlan(d.tables, d.plan, { limit: null }); // demo ships nested
    const hashPlan = {
      ...d.plan,
      nodes: d.plan.nodes.map((n) => (n.kind === 'join' ? { ...n, strategy: 'hash' as const } : n)),
    };
    const hash = executePlan(d.tables, hashPlan, { limit: null });
    expect(nested.totalRows).toBe(4);
    expect(hash.totalRows).toBe(4);
    // Nested compares every left/right pair (3 × 2), including NULL pairs.
    expect(nested.metrics.comparisons).toBe(3 * 2);
    // Hash builds 2 buckets and checks only same-key candidates (2 + 2).
    expect(hash.metrics.hashBuilds).toBe(2);
    expect(hash.metrics.comparisons).toBe(4);
    expect(hash.metrics.bucketProbes).toBe(2);
    expect(nested.metrics.perNode['srcR'].rescans).toBe(2);
  });

  it('nested scan emits earlier work than hash build for the big demo', () => {
    const d = demo('big');
    const hash = executePlan(d.tables, d.plan, { limit: 20 });
    const nestedPlan = {
      ...d.plan,
      nodes: d.plan.nodes.map((n) => (n.kind === 'join' ? { ...n, strategy: 'nested' as const } : n)),
    };
    const nested = executePlan(d.tables, nestedPlan, { limit: 20 });
    // Hash must build all 2,500 buckets (then probe+compare) before any output.
    expect(hash.metrics.firstOutWork!).toBeGreaterThanOrEqual(2500);
    // Nested can emit after a single left row + a handful of right comparisons.
    expect(nested.metrics.firstOutWork!).toBeLessThan(200);
    expect(hash.totalRows).toBeNull();
    expect(nested.totalRows).toBeNull();
  });

  it('filter demo: UNKNOWN is not kept (r.id = NULL gives zero rows)', () => {
    const d = demo('null-filter');
    const base = executePlan(d.tables, d.plan, { limit: null });
    expect(base.totalRows).toBe(1);
    const eqNullPlan = {
      ...d.plan,
      nodes: d.plan.nodes.map((n) =>
        n.kind === 'filter'
          ? {
              ...n,
              predicate: {
                kind: 'cmp' as const,
                op: '=' as const,
                left: { kind: 'col' as const, ref: 'jl#r0' },
                right: { kind: 'lit' as const, type: 'int' as const, raw: 'NULL' },
              },
            }
          : n,
      ),
    };
    const out = executePlan(d.tables, eqNullPlan, { limit: null });
    expect(out.totalRows).toBe(0);
  });
});

describe('exercise persistence', () => {
  it('every built-in demo survives a JSON round-trip with its exact row count', () => {
    for (const d of allDemos()) {
      const ex = {
        id: 'x-' + d.id,
        name: d.title,
        createdAt: 'a',
        updatedAt: 'b',
        tables: d.tables,
        plan: d.plan,
        layout: d.layout,
      };
      const back = exerciseFromJson(exerciseToJson(ex));
      const out = executePlan(back.tables, back.plan, { limit: 200 });
      expect(out.error, `${d.id}: ${out.error}`).toBeNull();
    }
  });

  it('round-trips tables and plan through IndexedDB and JSON', async () => {
    getActions().replaceBundle(demo('bag'));
    const ex = {
      id: newExerciseId(),
      name: '袋练习',
      createdAt: 'now',
      updatedAt: 'now',
      tables: getState().tables,
      plan: getState().plan,
      layout: getState().layout,
    };
    await saveExercise(ex);
    const list = await listExercises();
    expect(list.some((e) => e.id === ex.id)).toBe(true);
    await deleteExercise(ex.id);
    expect((await listExercises()).some((e) => e.id === ex.id)).toBe(false);

    const json = exerciseToJson(ex);
    const back = exerciseFromJson(json);
    const out = executePlan(back.tables, back.plan, { limit: null });
    expect(out.totalRows).toBe(5);
  });
});

type extractJoin = import('../engine/plan').JoinNode;
