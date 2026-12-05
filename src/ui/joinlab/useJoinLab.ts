/**
 * React hook that runs the whole join-order laboratory for one scenario and
 * its (possibly student-edited) tables. All heavy work is pure and synchronous,
 * matching the rest of the app's local-engine design; the only failure mode is
 * the materialization cap, which is surfaced instead of crashing the panel.
 */

import { useMemo, useState } from 'react';
import {
  JoinExperiment,
  ExperimentStats,
  PlanFamily,
  PlanResult,
  TreeEstimate,
  collectStats,
  planJoin,
  estimateAnyTree,
  materializeTree,
  checkEquivalence,
  runWithMainEngine,
  ActualTree,
  EquivalenceReport,
  validateExperiment,
} from '../../engine/joinlab';
import { JoinScenario, allJoinScenarios } from '../../engine/joinlab/scenarios';
import { BaseTable } from '../../engine/table';

export interface LabCompute {
  valid: boolean;
  validationErrors: string[];
  stats: ExperimentStats | null;
  selectedPlan: PlanResult | null;
  otherPlan: PlanResult | null;
  originalEstimate: TreeEstimate | null;
  originalActual: ActualTree | null;
  suggestedActual: ActualTree | null;
  equivalence: EquivalenceReport | null;
  mainEngineRows: number | null;
  materializeError: string | null;
}

function compute(scenario: JoinScenario, tables: BaseTable[], family: PlanFamily): LabCompute {
  // The edited tables keep the scenario's conditions and original tree.
  const exp: JoinExperiment = { ...scenario, tables };
  const validation = validateExperiment(exp);
  if (!validation.ok) {
    return {
      valid: false,
      validationErrors: validation.errors,
      stats: null,
      selectedPlan: null,
      otherPlan: null,
      originalEstimate: null,
      originalActual: null,
      suggestedActual: null,
      equivalence: null,
      mainEngineRows: null,
      materializeError: null,
    };
  }
  const stats = collectStats(exp);
  const selectedPlan = planJoin({ exp, stats, family });
  const otherFamily: PlanFamily = family === 'bushy' ? 'left-deep' : 'bushy';
  const otherPlan = planJoin({ exp, stats, family: otherFamily });
  const originalEstimate = estimateAnyTree(exp, stats, scenario.originalTree);

  let originalActual: ActualTree | null = null;
  let suggestedActual: ActualTree | null = null;
  let equivalence: EquivalenceReport | null = null;
  let mainEngineRows: number | null = null;
  let materializeError: string | null = null;
  try {
    originalActual = materializeTree(exp, scenario.originalTree, stats);
    suggestedActual = materializeTree(exp, selectedPlan.tree, stats);
    equivalence = checkEquivalence(exp, originalActual.root, suggestedActual.root);
    mainEngineRows = runWithMainEngine(exp, selectedPlan.tree).rowCount;
  } catch (e) {
    materializeError = e instanceof Error ? e.message : String(e);
  }

  return {
    valid: true,
    validationErrors: [],
    stats,
    selectedPlan,
    otherPlan,
    originalEstimate,
    originalActual,
    suggestedActual,
    equivalence,
    mainEngineRows,
    materializeError,
  };
}

export function useJoinLab() {
  const [scenarioId, setScenarioId] = useState(allJoinScenarios()[0].id);
  // Tables are kept per scenario so edits in one scenario never leak into
  // another. A fresh scenario load regenerates its deterministic tables.
  const [tablesById, setTablesById] = useState<Record<string, BaseTable[]>>({});
  const [family, setFamily] = useState<PlanFamily>('bushy');
  const [editTick, setEditTick] = useState(0);

  const scenario = useMemo(
    () => allJoinScenarios().find((s) => s.id === scenarioId) ?? allJoinScenarios()[0],
    [scenarioId],
  );
  const tables = tablesById[scenarioId] ?? scenario.tables;

  const lab = useMemo(
    () => compute(scenario, tables, family),
    // editTick forces a recompute when tables are edited in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scenario, tables, family, editTick],
  );

  const loadScenario = (id: string) => setScenarioId(id);

  const updateTable = (next: BaseTable) => {
    setTablesById((prev) => ({
      ...prev,
      [scenarioId]: (prev[scenarioId] ?? scenario.tables).map((t) => (t.id === next.id ? next : t)),
    }));
    setEditTick((n) => n + 1);
  };

  const resetTables = () => {
    setTablesById((prev) => {
      const copy = { ...prev };
      delete copy[scenarioId];
      return copy;
    });
    setEditTick((n) => n + 1);
  };

  return { scenario, tables, family, setFamily, lab, loadScenario, updateTable, resetTables };
}
