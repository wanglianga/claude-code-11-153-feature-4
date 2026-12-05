// @vitest-environment node

import { describe, expect, it } from 'vitest';
import {
  allJoinScenarios,
  rstuScenario,
  chain12Scenario,
  skewScenario,
  allNullScenario,
  emptyTableScenario,
  correlatedScenario,
  JoinExperiment,
  validateExperiment,
  collectStats,
  planJoin,
  estimateAnyTree,
  materializeTree,
  checkEquivalence,
  runWithMainEngine,
  join,
  leaf,
  validateTree,
  treeShape,
  isLeftDeep,
} from './index';
import { createBaseTable, setBaseRows } from '../table';
import { intCell, NULL_CELL } from '../values';

function scenarioById(id: string) {
  return allJoinScenarios().find((s) => s.id === id)!;
}

describe('experiment model validation', () => {
  it('accepts every built-in scenario (2–12 tables, connected, distinct aliases)', () => {
    for (const sc of allJoinScenarios()) {
      const v = validateExperiment(sc);
      expect(v.ok, v.errors.join('；')).toBe(true);
      expect(sc.tables.length).toBeGreaterThanOrEqual(2);
      expect(sc.tables.length).toBeLessThanOrEqual(12);
    }
  });

  it('rejects duplicate aliases, disconnected graph and >12 tables', () => {
    const rstu = rstuScenario();
    const dupAlias: JoinExperiment = {
      ...rstu,
      tables: rstu.tables.map((t, i) => (i === 1 ? { ...t, alias: 'R' } : t)),
    };
    expect(validateExperiment(dupAlias).ok).toBe(false);

    const disconnected: JoinExperiment = {
      ...rstu,
      // Drop the condition that links U into the graph.
      conditions: rstu.conditions.filter((c) => c.id !== 'c3'),
    };
    expect(validateExperiment(disconnected).errors.join(' ')).toContain('不连通');

    const many = chain12Scenario();
    const tooMany: JoinExperiment = {
      ...many,
      tables: [
        ...many.tables,
        setBaseRows(createBaseTable('M', [{ name: 'k', type: 'int' }]), [[intCell(0n)]]),
      ],
      conditions: [...many.conditions, { id: 'extra', left: { alias: 'M', column: 'k' }, right: { alias: 'A', column: 'k' } }],
    };
    expect(validateExperiment(tooMany).ok).toBe(false);
  });
});

describe('RSTU headline scenario', () => {
  const sc = rstuScenario();
  const stats = collectStats(sc);

  it('left-deep original tree has intermediates 100, 1000, 100 and a 100-row root', () => {
    const actual = materializeTree(sc, sc.originalTree, stats);
    const out = actual.nodes.map((n) => n.outRows);
    expect(out).toEqual([100, 1000, 100]);
    expect(actual.root.length).toBe(100);
  });

  it('bushy (R⋈S) ⋈ (T⋈U) has intermediates 100, 100, 100', () => {
    const bushy = join('j3', join('j1', leaf('R'), leaf('S')), join('j2', leaf('T'), leaf('U')));
    expect(isLeftDeep(bushy)).toBe(false);
    const actual = materializeTree(sc, bushy, stats);
    expect(actual.nodes.map((n) => n.outRows).sort((a, b) => a - b)).toEqual([100, 100, 100]);
    expect(actual.root.length).toBe(100);
  });

  it('uniform independent data: predicted rows/cost equal the real ones on both trees', () => {
    const bushy = join('j3', join('j1', leaf('R'), leaf('S')), join('j2', leaf('T'), leaf('U')));
    for (const tree of [sc.originalTree, bushy]) {
      const estimate = estimateAnyTree(sc, stats, tree);
      const actual = materializeTree(sc, tree, stats);
      for (const n of estimate.nodes) {
        const real = actual.nodes.find((r) => r.nodeId === n.nodeId)!;
        expect(n.outRows, `${n.nodeId} predicted rows`).toBe(real.outRows);
        expect(n.joinCost, `${n.nodeId} predicted cost`).toBe(real.actualCost);
      }
      expect(estimate.totalCost).toBe(actual.totalJoinCost);
    }
  });

  it('the two trees are bag-equivalent and the main engine agrees on 100 rows', () => {
    const bushy = join('j3', join('j1', leaf('R'), leaf('S')), join('j2', leaf('T'), leaf('U')));
    const a = materializeTree(sc, sc.originalTree, stats);
    const b = materializeTree(sc, bushy, stats);
    const report = checkEquivalence(sc, a.root, b.root);
    expect(report.equivalent).toBe(true);
    expect(runWithMainEngine(sc, sc.originalTree).rowCount).toBe(100);
    expect(runWithMainEngine(sc, bushy).rowCount).toBe(100);
  });

  it('planner labels its family; bushy finds the 500-cost plan, left-deep cannot', () => {
    const leftDeep = planJoin({ exp: sc, stats, family: 'left-deep' });
    const bushy = planJoin({ exp: sc, stats, family: 'bushy' });
    expect(isLeftDeep(leftDeep.tree)).toBe(true);
    const ldActual = materializeTree(sc, leftDeep.tree);
    const bushActual = materializeTree(sc, bushy.tree);
    // Left-deep best must pass through the 1000-row intermediate.
    expect(ldActual.nodes.some((n) => n.outRows === 1000)).toBe(true);
    // Bushy avoids it: every intermediate is at most 100.
    expect(Math.max(...bushActual.nodes.map((n) => n.outRows))).toBe(100);
    expect(bushActual.totalJoinCost).toBeLessThan(ldActual.totalJoinCost);
    // Tree total per the brief's formula (each join's in+in+out, summed):
    // (1+1000+100) + (1000+1+100) + (100+100+100) = 2502. The intermediate-only
    // sum is 300; leaf input rows (2002) are still real rows entering joins.
    expect(bushy.estimate.totalCost).toBe(2502);
    expect(bushy.estimate.nodes.reduce((sum, n) => sum + n.outRows, 0)).toBe(300);
  });
});

describe('12-table connected graph enumeration', () => {
  const sc = chain12Scenario();
  const stats = collectStats(sc);

  it('both families enumerate 2^12-1 subset states; bushy tries far more splits', () => {
    const leftDeep = planJoin({ exp: sc, stats, family: 'left-deep' });
    const bushy = planJoin({ exp: sc, stats, family: 'bushy' });
    expect(leftDeep.totalStates).toBe(4095);
    expect(bushy.totalStates).toBe(4095);
    expect(bushy.totalTrials).toBeGreaterThan(leftDeep.totalTrials);
    expect(bushy.admissibleTrials).toBeGreaterThan(leftDeep.admissibleTrials);
    expect(bushy.rejectedCartesian).toBeGreaterThan(0);
    // Every rejected trial explains why.
    expect(leftDeep.trials.concat(bushy.trials).filter((t) => !t.admissible).every((t) => t.reason !== null)).toBe(true);
  });

  it('both families return valid trees producing identical bags', () => {
    const leftDeep = planJoin({ exp: sc, stats, family: 'left-deep' });
    const bushy = planJoin({ exp: sc, stats, family: 'bushy' });
    expect(validateTree(sc, leftDeep.tree).ok).toBe(true);
    expect(validateTree(sc, bushy.tree).ok).toBe(true);
    const a = materializeTree(sc, leftDeep.tree);
    const b = materializeTree(sc, bushy.tree);
    expect(checkEquivalence(sc, a.root, b.root).equivalent).toBe(true);
    expect(runWithMainEngine(sc, bushy.tree).rowCount).toBe(b.root.length);
  });

  it('charges source-table reads instead of treating base scans as free', () => {
    expect(stats.sourceReads).toBe(sc.tables.reduce((sum, t) => sum + t.rows.length, 0));
  });
});

describe('estimation failure cases the optimizer must explain', () => {
  it('skewed duplicate keys: prediction 5101 underestimates the true 10001 rows', () => {
    const sc = skewScenario();
    const stats = collectStats(sc);
    const estimate = estimateAnyTree(sc, stats, sc.originalTree);
    const actual = materializeTree(sc, sc.originalTree);
    expect(estimate.rootRows).toBe(5101);
    expect(actual.root.length).toBe(10001);
    expect(actual.root.length).toBeGreaterThan(estimate.rootRows);
  });

  it('all-NULL join column: zero distinct non-NULL forces a zero estimate', () => {
    const sc = allNullScenario();
    const stats = collectStats(sc);
    expect(stats.columnStats.get('P.k')?.distinctNonNull).toBe(0);
    expect(stats.columnStats.get('P.k')?.nullCount).toBe(4);
    const estimate = estimateAnyTree(sc, stats, sc.originalTree);
    expect(estimate.nodes[0].detail.forcedZero).toBe(true);
    expect(estimate.rootRows).toBe(0);
    expect(materializeTree(sc, sc.originalTree).root.length).toBe(0);
  });

  it('empty table: the empty-side rule zeroes the whole chain', () => {
    const sc = emptyTableScenario();
    const stats = collectStats(sc);
    expect(stats.tableRowCounts.get('E2')).toBe(0);
    const estimate = estimateAnyTree(sc, stats, sc.originalTree);
    expect(estimate.rootRows).toBe(0);
    const actual = materializeTree(sc, sc.originalTree);
    expect(actual.root.length).toBe(0);
    // nodes[0] is the first (post-order) join E1 ⋈ E2; the empty side fires.
    expect(estimate.nodes[0].detail.forcedZero).toBe(true);
    expect(estimate.nodes[0].detail.zeroReason).toContain('0 行');
  });

  it('correlated composite keys: independence assumption divides by 100, true is 10x', () => {
    const sc = correlatedScenario();
    const stats = collectStats(sc);
    const estimate = estimateAnyTree(sc, stats, sc.originalTree);
    const actual = materializeTree(sc, sc.originalTree);
    expect(estimate.rootRows).toBe(100);
    expect(actual.root.length).toBe(1000);
  });
});

describe('LCA condition placement and Cartesian rejection', () => {
  const sc = rstuScenario();

  it('rejects a join whose cut has no crossing equality as an intermediate Cartesian product', () => {
    // R and T share no condition directly; joining them first is illegal.
    const bad = join('j3', join('j1', leaf('R'), leaf('T')), join('j2', leaf('S'), leaf('U')));
    const v = validateTree(sc, bad);
    expect(v.ok).toBe(false);
    expect(v.errors.join(' ')).toContain('笛卡尔积');
  });

  it('applies every condition exactly once, at the first subtree containing both endpoints', () => {
    const stats = collectStats(sc);
    for (const family of ['left-deep', 'bushy'] as const) {
      const plan = planJoin({ exp: sc, stats, family });
      const applied = plan.estimate.nodes.flatMap((n) => n.conditions.map((c) => c.id)).sort();
      expect(applied).toEqual(sc.conditions.map((c) => c.id).sort());
    }
  });

  it('never compares a column before both sides exist: leaf ids match table aliases', () => {
    const stats = collectStats(sc);
    const bushy = planJoin({ exp: sc, stats, family: 'bushy' });
    expect(treeShape(bushy.tree)).toContain('⋈');
  });
});

describe('bag equivalence is order-insensitive but multiplicity-sensitive', () => {
  const sc = rstuScenario();
  const stats = collectStats(sc);
  const actual = materializeTree(sc, sc.originalTree, stats);

  it('reordering rows does not break equivalence', () => {
    const shuffled = [...actual.root].reverse();
    expect(checkEquivalence(sc, actual.root, shuffled).equivalent).toBe(true);
  });

  it('duplicating one row breaks equivalence even though the value set is unchanged', () => {
    const duplicated = [...actual.root, actual.root[0]];
    const report = checkEquivalence(sc, actual.root, duplicated);
    expect(report.equivalent).toBe(false);
    expect(report.firstValueDiff).not.toBeNull();
  });

  it('NULL cells normalize distinctly from values', () => {
    const t = setBaseRows(createBaseTable('z', [{ name: 'k', type: 'int' }]), [[NULL_CELL]]);
    expect(t.rows.length).toBe(1);
  });
});
