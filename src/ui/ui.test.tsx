import { beforeAll, describe, expect, it } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import 'fake-indexeddb/auto';
import { initStore, getState, getActions, runFullNow } from '../state/store';
import App from '../App';
import { allDemos } from '../data/demos';
import { executePlan } from '../engine/executor';
import { intCell } from '../engine/values';

beforeAll(() => {
  // jsdom lacks ResizeObserver, which the canvas uses for measuring.
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
  initStore();
});

function boot() {
  initStore();
}

describe('app shell (jsdom)', () => {
  it('boots the default demo and shows the result table', () => {
    boot();
    render(<App />);
    expect(screen.getByText('关系运算编排台')).toBeTruthy();
    // The canvas holds the default demo's join card and the results panel.
    expect(document.querySelector('.card.card-join')).toBeTruthy();
    expect(document.querySelector('.grid-row')).toBeTruthy();
  });

  it('switches to peek without reporting a made-up total', () => {
    const big = allDemos().find((d) => d.id === 'big')!;
    getActions().replaceBundle(big);
    const state = getState();
    expect(state.peek).toBeTruthy();
    expect(state.peek!.complete).toBe(false);
    expect(state.peek!.totalRows).toBeNull();
    expect(state.full).toBeNull(); // large inputs require an explicit full run
    // Restore the small default demo for the following tests.
    getActions().replaceBundle(allDemos()[0]);
  });

  it('clicking a result row opens the lineage inspector', () => {
    const state = getState();
    const rowsEl = document.querySelectorAll('.grid-row');
    expect(rowsEl.length).toBeGreaterThan(0);
    fireEvent.click(rowsEl[0]);
    expect(getState().selectedRow).toBe(0);
  });

  it('editing a base cell changes data but not the plan digest immediately', () => {
    const state = getState();
    const table = state.tables[0];
    const beforePlan = JSON.stringify(state.plan);
    // Copy content, not identity: assign fresh row ids so any lineage the UI
    // renders points at real rows of the edited table.
    let nextRid = Math.max(0, ...table.rows.map((r) => r.rid)) + 1;
    const edited = {
      ...table,
      rows: table.rows.map((r, i) => (i === 0 ? { rid: nextRid++, cells: [intCell(42n)] } : { ...r, cells: r.cells.map((c) => ({ ...c })) })),
      nextRowId: nextRid,
    };
    getActions().setTables([edited, state.tables[1]]);
    expect(JSON.stringify(getState().plan)).toBe(beforePlan);
    // Left keys are now 42,1,NULL; right is 1,1 -> inner join keeps only the
    // two pairs from the second left row.
    expect(getState().full!.totalRows).toBe(2);
  });

  it('full run of the big demo matches a 20-row peek shape', () => {
    const big = allDemos().find((d) => d.id === 'big')!;
    const rows = (t: { rows: unknown[] }) => t.rows.length;
    expect(rows(big.tables[0])).toBe(2500);
    const full = executePlan(big.tables, big.plan, { limit: null });
    expect(full.totalRows).toBe(1250000);
    const peek = executePlan(big.tables, big.plan, { limit: 20 });
    expect(peek.totalRows).toBeNull();
    expect(peek.metrics.totalRows).toBeNull();
    expect(peek.totalRowsEmitted).toBe(20);
    expect(peek.metrics.firstOutMs).not.toBeNull();
    expect(full.metrics.hashBuilds).toBe(2500);
    expect(full.metrics.comparisons).toBe(1250000);
  });

  it('peek counts are strictly less than the full run when the join is not tiny', () => {
    const big = allDemos().find((d) => d.id === 'big')!;
    const full = executePlan(big.tables, big.plan, { limit: null });
    const peek = executePlan(big.tables, big.plan, { limit: 20 });
    expect(peek.metrics.comparisons).toBeGreaterThanOrEqual(20);
    expect(peek.metrics.comparisons).toBeLessThan(full.metrics.comparisons);
    expect(peek.metrics.elapsedMs).toBeLessThan(full.metrics.elapsedMs);
    expect(peek.metrics.maxResident).toBeGreaterThan(0);
    expect(full.metrics.maxResident).toBe(2500);
  });
});

describe('demos', () => {
  it('every demo compiles and executes', () => {
    for (const d of allDemos()) {
      const out = executePlan(d.tables, d.plan, { limit: 50 });
      expect(out.error, `${d.id}: ${out.error}`).toBeNull();
    }
  });

  it('truth demo drops UNKNOWN rows instead of treating them as FALSE', () => {
    const truth = allDemos().find((d) => d.id === 'truth')!;
    const out = executePlan(truth.tables, truth.plan, { limit: null });
    // a OR b TRUE on: (T,T), (T,F), (F,T) only; NULL operands make UNKNOWN, which WHERE drops.
    expect(out.totalRows).toBe(3);
  });

  it('key-projection demo keeps 4 rows of the key (no DISTINCT)', () => {
    const d = allDemos().find((x) => x.id === 'key-project')!;
    const out = executePlan(d.tables, d.plan, { limit: null });
    expect(out.totalRows).toBe(4);
    expect(out.rows.every((r) => r.values[0].t === 'int' && (r.values[0] as { v: bigint }).v === 1n)).toBe(true);
    // Inner join re-aliases the left key as l.id; projecting it keeps that name.
    expect(out.rootSchema.map((c) => c.name)).toEqual(['l.id']);
  });

  it('null-key demo has 4 inner rows and null-filter demo has 1 row', () => {
    const nullDemo = allDemos().find((d) => d.id === 'null-keys')!;
    const out = executePlan(nullDemo.tables, nullDemo.plan);
    expect(out.totalRows).toBe(4);
    const filterDemo = allDemos().find((d) => d.id === 'null-filter')!;
    const f = executePlan(filterDemo.tables, filterDemo.plan);
    expect(f.totalRows).toBe(1);
    const bag = allDemos().find((d) => d.id === 'bag')!;
    const b = executePlan(bag.tables, bag.plan);
    expect(b.totalRows).toBe(5);
  });
});
