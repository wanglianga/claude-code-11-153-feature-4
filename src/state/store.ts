/**
 * Application store: tables, plan, layout, run results and the persisted
 * exercise handle. Plan edits never touch table data; table edits never
 * rewrite the plan — both just schedule a fresh local execution.
 */

import { BaseTable } from '../engine/table';
import {
  Plan,
  PlanNode,
  compilePlan,
  NodeInfo,
  NodeId,
  InputPort,
  createsCycle,
  getInput,
  inputPorts,
  setInput,
  reachableFromRoot,
} from '../engine/plan';
import { ExecResult, executePlan } from '../engine/executor';
import { DemoBundle, CardPos, allDemos } from '../data/demos';
import { SavedExercise, newExerciseId } from './db';

export type RightTab = 'result' | 'data' | 'walk' | 'joinlab';

export interface AppState {
  tables: BaseTable[];
  /** True when the last edit is expensive enough to require a manual full run. */
  plan: Plan;
  layout: Record<string, CardPos>;
  /** Full run (limit=null) of the current plan; recomputed on edits. */
  full: ExecResult | null;
  /** Peek run retaining the first `peekN` rows, from the same plan. */
  peek: ExecResult | null;
  peekN: number;
  compiled: Map<NodeId, NodeInfo>;
  selectedNode: NodeId | null;
  selectedEdge: { nodeId: NodeId; port: 'left' | 'right' | 'in' } | null;
  selectedRow: number | null;
  exerciseId: string;
  exerciseName: string;
  dirty: boolean;
  running: boolean;
  message: string | null;
  connect: { from: NodeId } | null;
  /** Digest of the plan graph (meaning only, no layout). */
  planDigest: string;
  /** Which center-bottom view is showing: result, base data, or walkthrough. */
  rightTab: RightTab;
}

export interface AppActions {
  replaceBundle(b: DemoBundle): void;
  loadExercise(ex: SavedExercise): void;
  setTables(tables: BaseTable[]): void;
  setPlan(plan: Plan, layout?: Record<string, CardPos>): void;
  moveCard(nodeId: NodeId, pos: CardPos): void;
  addNode(node: Plan['nodes'][number]): void;
  /** Set a join card's left/right alias pair. */
  setAliases(nodeId: NodeId, left: string, right: string): void;
  /** Remove the edge feeding one input port of a card. */
  disconnect(nodeId: NodeId, port: InputPort): void;
  removeNode(nodeId: NodeId): void;
  selectNode(nodeId: NodeId | null): void;
  selectEdge(edge: AppState['selectedEdge']): void;
  selectRow(index: number | null): void;
  setRoot(nodeId: NodeId): void;
  tryConnect(from: NodeId, target: NodeId, port: 'left' | 'right' | 'in'): void;
  startConnect(from: NodeId): void;
  cancelConnect(): void;
  updateNode(nodeId: NodeId, patch: (node: Plan['nodes'][number]) => Plan['nodes'][number]): void;
  setPeekN(n: number): void;
  setExerciseMeta(id: string, name: string): void;
  markSaved(id: string, name: string): void;
  setMessage(msg: string | null): void;
  setRunning(r: boolean): void;
  /** Run a limited preview at an arbitrary row count, leaving the full run intact. */
  preview(limit: number): void;
  /** Swap a join card strategy, keeping every key and alias. */
  setJoinStrategy(nodeId: NodeId): void;
  setRightTab(tab: RightTab): void;
  addTable(table: BaseTable): void;
}

let listeners = new Set<() => void>();
let state: AppState;
let actions: AppActions;

function emit() {
  for (const fn of listeners) fn();
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getState(): AppState {
  return state;
}

function digestPlan(plan: Plan): string {
  // Graph meaning: node contents plus references, sorted by id; layout lives
  // outside the plan so this digest cannot change while dragging cards.
  const payload = JSON.stringify([...plan.nodes].sort((a, b) => a.id.localeCompare(b.id)));
  let h = 2166136261 >>> 0;
  for (let i = 0; i < payload.length; i++) {
    h ^= payload.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function executedSourceRows(tables: BaseTable[], plan: Plan): number {
  const reachable = reachableFromRoot(plan);
  let total = 0;
  for (const node of plan.nodes) {
    if (!reachable.has(node.id) || node.kind !== 'source') continue;
    const t = tables.find((tb) => tb.id === node.tableId);
    total += t ? t.rows.length : 0;
  }
  return total;
}

/** Auto full-run only for small inputs; large plans need an explicit run. */
const AUTO_FULL_ROW_LIMIT = 600;

function emptyResult(tables: BaseTable[], plan: Plan, compiled: Map<NodeId, NodeInfo>): ExecResult {
  return executePlan(tables, { nodes: [], rootId: null }, { limit: null }, compiled);
}

function runAll(
  plan: Plan,
  tables: BaseTable[],
  peekN: number,
  forceFull = false,
): Pick<AppState, 'full' | 'peek' | 'compiled' | 'planDigest'> {
  const compiled = compilePlan(tables, plan);
  const wantFull = forceFull || executedSourceRows(tables, plan) <= AUTO_FULL_ROW_LIMIT;
  let full: ExecResult | null = null;
  let peek: ExecResult;
  try {
    peek = executePlan(tables, plan, { limit: Math.max(1, peekN) }, compiled);
    full = wantFull ? executePlan(tables, plan, { limit: null }, compiled) : null;
  } catch (e) {
    // executePlan normally returns errors in-band; this is only a safety net.
    const message = e instanceof Error ? e.message : String(e);
    peek = { ...emptyResult(tables, plan, compiled), error: message };
    full = null;
  }
  return { full, peek, compiled, planDigest: digestPlan(plan) };
}

function initial(): AppState {
  const bundle = allDemos()[0];
  const compiled = compilePlan(bundle.tables, bundle.plan);
  const base: AppState = {
    tables: bundle.tables,
    plan: bundle.plan,
    layout: bundle.layout,
    full: null,
    peek: null,
    peekN: 20,
    compiled,
    selectedNode: bundle.plan.rootId,
    selectedEdge: null,
    selectedRow: null,
    exerciseId: '',
    exerciseName: bundle.title,
    dirty: true,
    running: false,
    message: null,
    connect: null,
    planDigest: digestPlan(bundle.plan),
    rightTab: 'result',
  };
  return { ...base, ...runAll(bundle.plan, bundle.tables, base.peekN) };
}

export function initStore(): void {
  if (state) return;
  state = initial();
  actions = createActions();
}

export function getActions(): AppActions {
  return actions;
}

function set(patch: Partial<AppState>) {
  state = { ...state, ...patch };
  emit();
}

/**
 * Every semantic edit re-executes synchronously. Inputs are capped (the 2,500
 * row demo is the largest built-in), and this app must report *exact* counters,
 * so no debounce/async window is introduced where the UI could show stale or
 * half-updated answers.
 */

function createActions(): AppActions {
  return {
    replaceBundle(b) {
      try {
        const tables = b.tables;
        set({
          tables,
          plan: b.plan,
          layout: b.layout,
          selectedNode: b.plan.rootId,
          selectedEdge: null,
          selectedRow: null,
          exerciseId: '',
          exerciseName: b.title,
          dirty: true,
          connect: null,
          message: `已载入示例：${b.title}`,
          ...runAll(b.plan, tables, state.peekN),
        });
      } catch (e) {
        set({ message: e instanceof Error ? e.message : String(e) });
      }
    },
    loadExercise(ex) {
      try {
        set({
          tables: ex.tables,
          plan: ex.plan,
          layout: ex.layout,
          selectedNode: ex.plan.rootId,
          selectedEdge: null,
          selectedRow: null,
          exerciseId: ex.id,
          exerciseName: ex.name,
          dirty: false,
          connect: null,
          message: `已打开练习：${ex.name}`,
          ...runAll(ex.plan, ex.tables, state.peekN),
        });
      } catch (e) {
        set({ message: e instanceof Error ? e.message : String(e) });
      }
    },
    setTables(tables) {
      set({ tables, dirty: true, ...runAll(state.plan, tables, state.peekN) });
    },
    setPlan(plan, layout) {
      set({
        plan,
        layout: layout ?? state.layout,
        dirty: true,
        ...runAll(plan, state.tables, state.peekN),
      });
    },
    moveCard(nodeId, pos) {
      // Layout-only change: plan and execution are untouched. Edges are
      // recomputed from the graph, so dragging never rewires anything.
      set({ layout: { ...state.layout, [nodeId]: pos }, dirty: true });
    },
    addNode(node) {
      const plan: Plan = {
        nodes: [...state.plan.nodes, node],
        rootId: state.plan.rootId ?? node.id,
      };
      const layout = { ...state.layout, [node.id]: state.layout[node.id] ?? { x: 120, y: 120 } };
      set({
        plan,
        layout,
        selectedNode: node.id,
        dirty: true,
        ...runAll(plan, state.tables, state.peekN),
      });
    },
    removeNode(nodeId) {
      const nodes = state.plan.nodes.filter((n) => n.id !== nodeId);
      // Clear any dangling inputs pointing at the removed node.
      const cleaned = nodes.map((n) => {
        if (n.kind === 'join') {
          return {
            ...n,
            left: n.left === nodeId ? null : n.left,
            right: n.right === nodeId ? null : n.right,
          };
        }
        if (n.kind === 'filter' || n.kind === 'project') {
          return { ...n, input: n.input === nodeId ? null : n.input };
        }
        return n;
      });
      const rootId = state.plan.rootId === nodeId ? cleaned[cleaned.length - 1]?.id ?? null : state.plan.rootId;
      const layout = { ...state.layout };
      delete layout[nodeId];
      const plan: Plan = { nodes: cleaned, rootId };
      set({
        plan,
        layout,
        selectedNode: state.selectedNode === nodeId ? rootId : state.selectedNode,
        dirty: true,
        ...runAll(plan, state.tables, state.peekN),
      });
    },
    selectNode(nodeId) {
      set({ selectedNode: nodeId, selectedEdge: null, selectedRow: null });
    },
    selectEdge(edge) {
      set({ selectedEdge: edge, selectedRow: null });
    },
    selectRow(index) {
      set({ selectedRow: index });
    },
    setRoot(nodeId) {
      const plan: Plan = { ...state.plan, rootId: nodeId };
      set({ plan, dirty: true, ...runAll(plan, state.tables, state.peekN) });
    },
    tryConnect(from, target, port) {
      const byId = new Map(state.plan.nodes.map((n) => [n.id, n]));
      const targetNode = byId.get(target);
      if (!targetNode) {
        set({ message: '目标卡片不存在', connect: null });
        return;
      }
      if (createsCycle(state.plan, from, target)) {
        set({ message: '该连线会形成环，计划必须无环', connect: null });
        return;
      }
      const plan: Plan = {
        ...state.plan,
        nodes: state.plan.nodes.map((n) => (n.id === target ? setInput(n, port, from) : n)),
      };
      set({
        plan,
        connect: null,
        dirty: true,
        message: null,
        ...runAll(plan, state.tables, state.peekN),
      });
    },
    startConnect(from) {
      set({ connect: { from }, message: null });
    },
    cancelConnect() {
      set({ connect: null });
    },
    updateNode(nodeId, patch) {
      const nodes = state.plan.nodes.map((n) => (n.id === nodeId ? patch(n) : n));
      const plan: Plan = { ...state.plan, nodes };
      set({ plan, dirty: true, ...runAll(plan, state.tables, state.peekN) });
    },
    setPeekN(n) {
      const peekN = Math.max(1, Math.floor(n) || 1);
      const peek = executePlan(state.tables, state.plan, { limit: peekN }, state.compiled);
      set({ peekN, peek });
    },
    setExerciseMeta(id, name) {
      set({ exerciseId: id, exerciseName: name });
    },
    markSaved(id, name) {
      set({ exerciseId: id, exerciseName: name, dirty: false });
    },
    setMessage(msg) {
      set({ message: msg });
    },
    setRunning(r) {
      set({ running: r });
    },
    preview(limit) {
      const peek = executePlan(state.tables, state.plan, { limit: Math.max(1, limit) }, state.compiled);
      set({ peek });
    },
    setRightTab(tab) {
      set({ rightTab: tab });
    },
    addTable(table) {
      const tables = [...state.tables, table];
      set({ tables, dirty: true, ...runAll(state.plan, tables, state.peekN) });
    },
    setJoinStrategy(nodeId) {
      const nodes: PlanNode[] = state.plan.nodes.map((n): PlanNode => {
        if (n.id !== nodeId || n.kind !== 'join') return n;
        const strategy: 'hash' | 'nested' = n.strategy === 'hash' ? 'nested' : 'hash';
        return { ...n, strategy };
      });
      const plan: Plan = { ...state.plan, nodes };
      set({ plan, dirty: true, ...runAll(plan, state.tables, state.peekN, false) });
    },
    disconnect(nodeId, port) {
      const nodes: PlanNode[] = state.plan.nodes.map((n): PlanNode =>
        n.id === nodeId ? setInput(n, port, null) : n,
      );
      const plan: Plan = { ...state.plan, nodes };
      set({ plan, dirty: true, ...runAll(plan, state.tables, state.peekN) });
    },
    setAliases(nodeId, left, right) {
      const nodes: PlanNode[] = state.plan.nodes.map((n): PlanNode =>
        n.id === nodeId && n.kind === 'join' ? { ...n, leftAlias: left, rightAlias: right } : n,
      );
      const plan: Plan = { ...state.plan, nodes };
      set({ plan, dirty: true, ...runAll(plan, state.tables, state.peekN) });
    },
  };
}

/**
 * Explicit full run. Executed outside `set` so React can paint a "running"
 * banner first; synchronous because this engine is local and single-threaded.
 */
export function runFullNow(): ExecResult {
  const result = executePlan(state.tables, state.plan, { limit: null }, state.compiled);
  set({ full: result });
  return result;
}

/** Snapshot of the currently edited workbook, ready for IndexedDB. */
export function currentExercise(name?: string): SavedExercise {
  const now = new Date().toISOString();
  return {
    id: state.exerciseId || newExerciseId(),
    name: name ?? state.exerciseName,
    createdAt: now,
    updatedAt: now,
    tables: state.tables,
    plan: state.plan,
    layout: state.layout,
  };
}

export function canConnectPorts(node: Plan['nodes'][number]): Array<'left' | 'right' | 'in'> {
  return inputPorts(node);
}

export function inputOf(node: Plan['nodes'][number], port: 'left' | 'right' | 'in'): NodeId | null {
  return getInput(node, port);
}
