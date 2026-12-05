/**
 * Local execution engine. Every number reported by this module is produced by
 * counters inside these operators — no database is called and no result is
 * looked up from a server.
 *
 * Two join strategies are implemented per join card:
 *   - nested: for each left row, re-scan the right input from the top.
 *     No prebuild, first results can appear very early, but every left row
 *     pays for a fresh full right scan.
 *   - hash: fully build buckets from the right input first (rows with a NULL
 *     key never enter an ordinary equality bucket), then probe once per left
 *     row. Fewer comparisons, more resident references, no early first row.
 *
 * Rows are pulled lazily (`Generator` cursors) so a peek run can stop after the
 * first N output rows. Until the root cursor is exhausted the total row count
 * is reported as unknown, never guessed.
 */

import { performance } from './perf';
import { EvalContext, evalTri } from './expr';
import { Tri } from './logic';
import { Cell, ColType, NULL_CELL, valueKeyOf } from './values';
import { BagRow, ColumnSpec, RowId } from './schema';
import { BaseTable } from './table';
import {
  compilePlan,
  getInput,
  inputPorts,
  InputPort,
  JoinNode,
  NodeId,
  NodeInfo,
  Plan,
  PlanNode,
  planStatus,
} from './plan';
import { NodeMetrics, PlanMetrics, newMetrics } from './metrics';

export const NODE_SAMPLE_CAP = 400;
export const ROOT_SAMPLE_CAP = 25000;

export interface PortSample {
  pulled: number;
  sample: BagRow[];
}

export interface NodeResult {
  nodeId: string;
  title: string;
  schema: ColumnSpec[];
  error: string | null;
  metrics: NodeMetrics;
  rowsSample: BagRow[];
  rowsSampleTruncated: boolean;
  inputSamples: Partial<Record<InputPort, PortSample>>;
}

export interface ExecResult {
  plan: Plan;
  tables: BaseTable[];
  compiled: Map<NodeId, NodeInfo>;
  /** Root output rows that were retained (≤ ROOT_SAMPLE_CAP). */
  rows: BagRow[];
  rowsTruncated: boolean;
  /** Exact count of rows emitted by the root for this run. */
  totalRowsEmitted: number;
  /** True when the root cursor ran to its natural end. */
  complete: boolean;
  /** null while incomplete: the full row count has not been observed. */
  totalRows: number | null;
  metrics: PlanMetrics;
  nodes: Record<NodeId, NodeResult>;
  /** Per-port inputs the executed join cards actually pulled, from the run. */
  edgeInputs: Record<NodeId, Partial<Record<InputPort, PortSample>>>;
  /** Schema of the executed root (empty when the plan is invalid). */
  rootSchema: ColumnSpec[];
  error: string | null;
  limit: number | null;
  startedAt: number;
  finishedAt: number;
}

interface RunOptions {
  /** Stop after this many root rows. null means run to completion. */
  limit?: number | null;
  /** Timestamp origin used for phase timings (defaults to now). */
  t0?: number;
}

function joinKeyOf(row: BagRow, columns: ColumnSpec[], keys: string[]): { key: string | null; nulled: boolean } {
  const parts: string[] = [];
  for (const ref of keys) {
    const idx = columns.findIndex((c) => c.key === ref);
    if (idx < 0) return { key: null, nulled: true };
    const cell = row.values[idx];
    if (!cell || cell.t === 'null') return { key: null, nulled: true };
    parts.push(valueKeyOf(cell, columns[idx].type));
  }
  // JSON encoding is collision-proof even when a string itself contains a
  // separator character; each part already carries its type tag.
  return { key: JSON.stringify(parts), nulled: false };
}

function combineRows(
  left: BagRow,
  right: BagRow | null,
  leftCols: ColumnSpec[],
  rightCols: ColumnSpec[],
  producer: NodeId,
  rid: RowId,
): BagRow {
  const values: Cell[] = [];
  for (let i = 0; i < leftCols.length; i++) values.push(left.values[i] ?? NULL_CELL);
  for (let i = 0; i < rightCols.length; i++) values.push(right ? right.values[i] ?? NULL_CELL : NULL_CELL);
  return {
    rid,
    values,
    producer,
    parents: { l: left, r: right },
  };
}

class Executor {
  tableById: Map<string, BaseTable>;
  plan: Plan;
  compiled: Map<NodeId, NodeInfo>;
  nodeById: Map<NodeId, PlanNode>;
  metricsById: Record<NodeId, NodeMetrics>;
  rowsSample: Record<NodeId, BagRow[]> = {};
  rowsSampleTruncated: Record<NodeId, boolean> = {};
  inputSamples: Record<NodeId, Partial<Record<InputPort, PortSample>>> = {};
  cursorCalls: Record<NodeId, number> = {};
  residentSum = 0;
  maxResident = 0;
  globalWorkUnits = 0;
  rootFirstOutMs: number | null = null;
  rootFirstOutWork: number | null = null;
  t0: number;
  rootId: NodeId | null;
  ridCounter = 1;
  /** Hard cap on left rows scanned by one nested join *instance*. */
  nestedLeftCap: number;
  /** True if the nested-scan budget was hit mid-plan (run is then incomplete). */
  budgetTripped = false;

  constructor(tables: BaseTable[], plan: Plan, compiled: Map<NodeId, NodeInfo>, t0: number, capLeft: number) {
    this.tableById = new Map(tables.map((t) => [t.id, t]));
    this.plan = plan;
    this.compiled = compiled;
    this.nestedLeftCap = capLeft;
    this.nodeById = new Map(plan.nodes.map((n) => [n.id, n]));
    this.t0 = t0;
    this.rootId = plan.rootId;
    this.metricsById = {};
    for (const n of plan.nodes) {
      this.metricsById[n.id] = newMetrics(n.id);
      this.rowsSample[n.id] = [];
      this.rowsSampleTruncated[n.id] = false;
      this.inputSamples[n.id] = {};
    }
  }

  now(): number {
    return performance.now() - this.t0;
  }

  logWork(units: number) {
    this.globalWorkUnits += units;
  }

  resident(nodeId: NodeId, delta: number) {
    const m = this.metricsById[nodeId];
    if (!m) return;
    m.residentNow += delta;
    if (m.residentNow > m.residentPeak) m.residentPeak = m.residentNow;
    this.residentSum += delta;
    if (this.residentSum > this.maxResident) this.maxResident = this.residentSum;
  }

  emit(nodeId: NodeId, instance: number, row: BagRow, workUnits: number) {
    const m = this.metricsById[nodeId];
    m.rowsEmitted += 1;
    if (m.firstOutMs === null) {
      m.firstOutMs = this.now();
      m.firstOutWork = m.comparisons + m.hashBuilds;
    }
    const sample = this.rowsSample[nodeId];
    if (instance === 1) {
      if (sample.length >= NODE_SAMPLE_CAP) this.rowsSampleTruncated[nodeId] = true;
      else sample.push(row);
    }
    this.logWork(workUnits);
  }

  pull(consumerId: NodeId, port: InputPort, row: BagRow) {
    const m = this.metricsById[consumerId];
    m.rowsPulled += 1;
    let slot = this.inputSamples[consumerId][port];
    if (!slot) {
      slot = { pulled: 0, sample: [] };
      this.inputSamples[consumerId][port] = slot;
    }
    slot.pulled += 1;
    if (slot.sample.length < NODE_SAMPLE_CAP) slot.sample.push(row);
  }

  /**
   * Record that this node instance has reached the point where its last input
   * row has been pulled; it can now produce its first output without pulling
   * anything further. This is what makes "首批产出前工作量" honest — the
   * counters already include every build/compare done before the first emit.
   */
  private arrivalAt(nodeId: NodeId, instance: number) {
    if (instance !== 1) return;
    const m = this.metricsById[nodeId];
    if (m.firstOutWork !== null || m.arrivalWork !== null) return;
    m.arrivalWork = m.comparisons + m.hashBuilds;
    m.arrivalMs = this.now();
  }

  cursor(nodeId: NodeId): Generator<BagRow, void, unknown> {
    // Opening a node a second time means its consumer re-pulled it from the
    // top. If that first open had already reached its end, this is a genuine
    // rescan; an abandoned mid-stream open (a peek stop) does not count.
    const calls = this.cursorCalls[nodeId] ?? 0;
    if (calls > 0) {
      const m = this.metricsById[nodeId];
      if (m.exhausted || m.stoppedEarly) m.rescans += 1;
    }
    this.cursorCalls[nodeId] = calls + 1;
    const instance = calls + 1;
    return this.runNode(nodeId, instance);
  }

  private *runNode(nodeId: NodeId, instance: number): Generator<BagRow, void, unknown> {
    const node = this.nodeById.get(nodeId);
    const info = this.compiled.get(nodeId);
    if (!node) throw new Error(`Unknown node ${nodeId}`);
    const m = this.metricsById[nodeId];
    if (node.kind === 'source') {
      yield* this.runSource(nodeId, node.tableId, info!, instance, m);
    } else if (node.kind === 'filter') {
      yield* this.runFilter(nodeId, node, info!, instance, m);
    } else if (node.kind === 'project') {
      yield* this.runProject(nodeId, node, info!, instance, m);
    } else {
      yield* this.runJoin(nodeId, node, info!, instance, m);
    }
    m.exhausted = true;
  }

  private *runSource(
    nodeId: NodeId,
    tableId: string,
    info: NodeInfo,
    instance: number,
    m: NodeMetrics,
  ): Generator<BagRow, void, unknown> {
    const table = this.tableById.get(tableId);
    if (!table) throw new Error('Source table missing');
    if (!info.schema.length) throw new Error('Source schema missing');
    for (const baseRow of table.rows) {
      const row: BagRow = {
        rid: baseRow.rid,
        values: baseRow.cells,
        producer: nodeId,
        base: { tableId, rid: baseRow.rid },
      };
      m.comparisons += 0;
      this.emit(nodeId, instance, row, 0);
      yield row;
    }
  }

  private *runFilter(
    nodeId: NodeId,
    node: Extract<PlanNode, { kind: 'filter' }>,
    info: NodeInfo,
    instance: number,
    m: NodeMetrics,
  ): Generator<BagRow, void, unknown> {
    const input = getInput(node, 'in');
    if (!input) return;
    const inputSchema = this.compiled.get(input)?.schema ?? [];
    const ctx: EvalContext = { schema: inputSchema, row: { rid: 0, values: [] } };
    for (const row of this.cursor(input)) {
      this.pull(nodeId, 'in', row);
      ctx.row = row;
      const tri: Tri = evalTri(node.predicate, ctx);
      if (tri === 'T') {
        // Keep a lineage hop so an output row can be traced through the filter.
        const out: BagRow = { ...row, producer: nodeId, up: row };
        this.emit(nodeId, instance, out, 0);
        yield out;
      }
    }
  }

  private *runProject(
    nodeId: NodeId,
    node: Extract<PlanNode, { kind: 'project' }>,
    info: NodeInfo,
    instance: number,
    m: NodeMetrics,
  ): Generator<BagRow, void, unknown> {
    const input = getInput(node, 'in');
    if (!input) return;
    const inputSchema = this.compiled.get(input)?.schema ?? [];
    const indices: number[] = [];
    const outSchema = info.schema;
    for (const ref of node.columns) {
      // Output column i corresponds to input column ref.
      const idx = inputSchema.findIndex((c) => c.key === ref);
      if (idx < 0) throw new Error(`Project column ${ref} missing from input`);
      indices.push(idx);
    }
    for (const row of this.cursor(input)) {
      this.pull(nodeId, 'in', row);
      // Bag semantics: every input row becomes exactly one output row. No
      // DISTINCT, so duplicate keys stay duplicated.
      const out: BagRow = {
        rid: this.ridCounter++,
        values: indices.map((i) => row.values[i] ?? NULL_CELL),
        producer: nodeId,
        up: row,
      };
      this.emit(nodeId, instance, out, 0);
      yield out;
    }
  }

  private *runJoin(
    nodeId: NodeId,
    node: JoinNode,
    info: NodeInfo,
    instance: number,
    m: NodeMetrics,
  ): Generator<BagRow, void, unknown> {
    const leftId = node.left;
    const rightId = node.right;
    if (!leftId || !rightId) throw new Error('Join inputs missing');
    const leftSchema = this.compiled.get(leftId)?.schema ?? [];
    const rightSchema = this.compiled.get(rightId)?.schema ?? [];
    const outLeft = info.schema.slice(0, leftSchema.length);
    const outRight = info.schema.slice(leftSchema.length);

    if (node.strategy === 'hash') {
      // Phase 1: build buckets from the right input. Rows whose join key
      // contains NULL never enter an ordinary equality bucket.
      const buckets = new Map<string, BagRow[]>();
      for (const row of this.cursor(rightId)) {
        this.pull(nodeId, 'right', row);
        const { key, nulled } = joinKeyOf(row, rightSchema, node.rightKeys);
        if (nulled || key === null) {
          m.nullKeySkipped += 1;
          this.logWork(1);
          continue;
        }
        const bucket = buckets.get(key);
        if (bucket) bucket.push(row);
        else buckets.set(key, [row]);
        m.hashBuilds += 1;
        this.resident(nodeId, 1);
        this.logWork(1);
      }
      m.hashBuiltComplete = true;
      const bucketCount = buckets.size;
      // The build side is fully consumed at this point; anything a hash join
      // emits still comes after probe work, so record the arrival here.
      this.arrivalAt(nodeId, instance);

      // Phase 2: probe once per left row.
      for (const leftRow of this.cursor(leftId)) {
        this.pull(nodeId, 'left', leftRow);
        const { key, nulled } = joinKeyOf(leftRow, leftSchema, node.leftKeys);
        let matched = false;
        if (!nulled && key !== null) {
          m.bucketProbes += 1;
          this.logWork(1);
          const candidates = buckets.get(key);
          if (candidates) {
            for (const rightRow of candidates) {
              m.comparisons += 1;
              this.logWork(1);
              const out = combineRows(leftRow, rightRow, leftSchema, rightSchema, nodeId, this.ridCounter++);
              matched = true;
              this.emit(nodeId, instance, out, 0);
              yield out;
            }
          }
        } else {
          m.nullKeySkipped += 1;
        }
        if (!matched && node.joinKind === 'left') {
          // Exactly one padded row, only when the left row found no match at
          // all. A later WHERE filtering the match rows does not add padding.
          const out = combineRows(leftRow, null, leftSchema, rightSchema, nodeId, this.ridCounter++);
          this.emit(nodeId, instance, out, 0);
          yield out;
        }
      }
      // Release bucket references only on natural completion. If the consumer
      // abandons this generator early, the rows stay held; residentNow then
      // honestly reports the memory still referenced at peek time.
      for (let held = 0; held < m.hashBuilds; held++) this.resident(nodeId, -1);
      m.buckets = bucketCount;
      return;
    }

    // Nested-loop strategy: re-scan the right input for every left row.
    // No per-row prebuild; first output can appear after a single right scan
    // (or immediately, if the first right row matches).
    let leftScans = 0;
    for (const leftRow of this.cursor(leftId)) {
      this.pull(nodeId, 'left', leftRow);
      const leftKey = joinKeyOf(leftRow, leftSchema, node.leftKeys);
      let matched = false;
      for (const rightRow of this.cursor(rightId)) {
        this.pull(nodeId, 'right', rightRow);
        // Every candidate pair is compared, even when a key is NULL; the
        // comparison then evaluates to UNKNOWN and cannot match.
        const leftArrived = !leftKey.nulled && leftKey.key !== null;
        if (leftArrived) this.arrivalAt(nodeId, instance);
        m.comparisons += 1;
        this.logWork(1);
        if (leftKey.nulled || leftKey.key === null) {
          m.nullKeySkipped += 1;
          continue;
        }
        const rightKey = joinKeyOf(rightRow, rightSchema, node.rightKeys);
        if (rightKey.nulled || rightKey.key === null) {
          m.nullKeySkipped += 1;
          continue;
        }
        if (rightKey.key === leftKey.key) {
          this.arrivalAt(nodeId, instance);
          const out = combineRows(leftRow, rightRow, leftSchema, rightSchema, nodeId, this.ridCounter++);
          matched = true;
          this.emit(nodeId, instance, out, 0);
          yield out;
        }
      }
      if (!matched && node.joinKind === 'left') {
        // One padded row only because this left row had no match at all.
        const out = combineRows(leftRow, null, leftSchema, rightSchema, nodeId, this.ridCounter++);
        this.emit(nodeId, instance, out, 0);
        yield out;
      }
      // One left row fully scanned. Stop if the nested-scan budget is spent;
      // the run is then honestly reported as incomplete (totals stay 未定).
      leftScans += 1;
      if (leftScans >= this.nestedLeftCap) {
        m.stoppedEarly = true;
        this.budgetTripped = true;
        return;
      }
    }
  }
}

/** Run a compiled, valid plan. Throws nothing: failures come back as `error`. */
export function executePlan(
  tables: BaseTable[],
  plan: Plan,
  options: RunOptions = {},
  compiledIn?: Map<NodeId, NodeInfo>,
): ExecResult {
  const compiled = compiledIn ?? compilePlan(tables, plan);
  const t0 = options.t0 ?? performance.now();
  const limit = options.limit === undefined ? null : options.limit;
  const startedAt = performance.now();
  // Nested joins re-scan the whole right side per left row, so a disjoint-key
  // join on large tables would otherwise take minutes of rescanning on a
  // single-threaded UI. Bound it: peeks get a tight budget, full runs a very
  // generous one. If the budget trips, the resulting run is reported as
  // incomplete (totals stay 未定) rather than pretending it finished.
  const FULL_LEFT_CAP = 2_000_000;
  const nestedLeftCap = limit === null ? FULL_LEFT_CAP : Math.max(limit * 400, 8000);
  const ex = new Executor(tables, plan, compiled, t0, nestedLeftCap);
  const status = planStatus(plan, compiled);
  const rootId = plan.rootId;

  const emptyMetrics = (): PlanMetrics => ({
    comparisons: 0,
    hashBuilds: 0,
    bucketProbes: 0,
    nullKeySkipped: 0,
    rowsOut: 0,
    firstOutWork: null,
    firstOutMs: null,
    maxResident: 0,
    totalResident: 0,
    complete: false,
    totalRows: null,
    elapsedMs: 0,
    perNode: {},
  });

  const buildNodes = (): Record<NodeId, NodeResult> => {
    const nodes: Record<NodeId, NodeResult> = {};
    for (const n of plan.nodes) {
      const info = compiled.get(n.id)!;
      nodes[n.id] = {
        nodeId: n.id,
        title: '',
        schema: info.schema,
        error: info.error,
        metrics: ex.metricsById[n.id],
        rowsSample: ex.rowsSample[n.id] ?? [],
        rowsSampleTruncated: ex.rowsSampleTruncated[n.id] ?? false,
        inputSamples: ex.inputSamples[n.id] ?? {},
      };
    }
    return nodes;
  };

  if (!status.ok || !rootId) {
    const finishedAt = performance.now();
    return {
      plan,
      tables,
      compiled,
      rows: [],
      rowsTruncated: false,
      totalRowsEmitted: 0,
      complete: false,
      totalRows: null,
      metrics: { ...emptyMetrics(), elapsedMs: finishedAt - startedAt },
      nodes: buildNodes(),
      edgeInputs: {},
      rootSchema: [],
      error: status.ok ? '没有输出卡片' : status.error,
      limit,
      startedAt,
      finishedAt,
    };
  }

  const retained: BagRow[] = [];
  let emitted = 0;
  let complete = false;
  let error: string | null = null;
  const cursor = ex.cursor(rootId);
  try {
    while (true) {
      const step = cursor.next();
      if (step.done) {
        complete = !ex.budgetTripped;
        break;
      }
      const row = step.value;
      emitted += 1;
      if (ex.rootFirstOutMs === null) {
        ex.rootFirstOutMs = ex.now();
        ex.rootFirstOutWork = ex.globalWorkUnits;
      }
      if (retained.length < ROOT_SAMPLE_CAP) retained.push(row);

      if (limit !== null && emitted >= limit) break;
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    complete = false;
  } finally {
    // Mark every node that did not naturally finish as stopped early.
    for (const n of plan.nodes) {
      const m = ex.metricsById[n.id];
      if (!m.exhausted) m.stoppedEarly = true;
    }
  }

  const metrics: PlanMetrics = {
    comparisons: 0,
    hashBuilds: 0,
    bucketProbes: 0,
    nullKeySkipped: 0,
    rowsOut: emitted,
    firstOutWork: ex.rootFirstOutWork,
    firstOutMs: ex.rootFirstOutMs,
    maxResident: ex.maxResident,
    totalResident: ex.residentSum,
    complete,
    totalRows: complete ? emitted : null,
    elapsedMs: performance.now() - startedAt,
    perNode: ex.metricsById,
  };
  for (const n of plan.nodes) {
    const m = ex.metricsById[n.id];
    metrics.comparisons += m.comparisons;
    metrics.hashBuilds += m.hashBuilds;
    metrics.bucketProbes += m.bucketProbes;
    metrics.nullKeySkipped += m.nullKeySkipped;
  }

  const finishedAt = performance.now();
  return {
    plan,
    tables,
    compiled,
    rows: retained,
    rowsTruncated: emitted > retained.length,
    totalRowsEmitted: emitted,
    complete,
    totalRows: complete ? emitted : null,
    metrics,
    nodes: buildNodes(),
    edgeInputs: ex.inputSamples,
    rootSchema: compiled.get(rootId)?.schema ?? [],
    error,
    limit,
    startedAt,
    finishedAt,
  };
}

/** Convenience: peek at the first N rows from the same plan. */
export function peekPlan(tables: BaseTable[], plan: Plan, rows = 20): ExecResult {
  return executePlan(tables, plan, { limit: rows });
}

/** Convenience: run the whole plan. */
export function runPlanFull(tables: BaseTable[], plan: Plan): ExecResult {
  return executePlan(tables, plan, { limit: null });
}

/** Read a node's run metrics (all counters produced by this executor). */
export function nodeMetricsOf(result: ExecResult, nodeId: string): NodeMetrics | null {
  return result.metrics.perNode[nodeId] ?? null;
}

export interface TraceValue {
  name: string;
  type: ColType | 'null';
  value: string;
}

export interface TraceNode {
  id: string;
  label: string;
  note: string | null;
  values: TraceValue[];
  children: TraceNode[];
}

/** Schema of the relation a given row belongs to. */
export function schemaForRow(result: ExecResult, row: BagRow): ColumnSpec[] {
  if (row.producer) {
    const info = result.compiled.get(row.producer);
    if (info) return info.schema;
  }
  return [];
}

function valuesForRow(result: ExecResult, row: BagRow): TraceValue[] {
  const schema = schemaForRow(result, row);
  return schema.map((c, i) => {
    const cell = row.values[i] ?? NULL_CELL;
    return {
      name: c.name,
      type: cell.t,
      value: cell.t === 'null' ? 'NULL' : cell.t === 'int' ? cell.v.toString() : cell.t === 'str' ? cell.v : cell.v ? 'true' : 'false',
    };
  });
}

let traceSeq = 0;
function traceNode(label: string, note: string | null, row: BagRow | null, result: ExecResult): TraceNode {
  return {
    id: `trace-${++traceSeq}`,
    label,
    note,
    values: row ? valuesForRow(result, row) : [],
    children: row ? buildChildren(row, result) : [],
  };
}

function buildChildren(row: BagRow, result: ExecResult): TraceNode[] {
  const children: TraceNode[] = [];
  if (row.parents) {
    if (row.parents.l) {
      children.push(traceNode('左侧来源行', baseNote(row.parents.l), row.parents.l, result));
    } else {
      children.push(traceNode('左侧来源行', '无左行（不应出现）', null, result));
    }
    if (row.parents.r) {
      children.push(traceNode('右侧来源行', baseNote(row.parents.r), row.parents.r, result));
    } else {
      children.push({
        id: `trace-${++traceSeq}`,
        label: '右侧：无匹配',
        note: '左连接为这个左行补的一条 NULL 行；不是任何右表记录',
        values: [],
        children: [],
      });
    }
    return children;
  }
  if (row.up) {
    children.push(traceNode('上游行', '筛选/投影不改变来源身份', row.up, result));
  }
  return children;
}

function baseNote(row: BagRow): string {
  if (row.base) {
    const table = row.base.tableId;
    return `来源表 ${table} 的稳定行 #${row.base.rid}`;
  }
  return row.producer ? `运算卡片 ${row.producer} 产出` : '';
}

/** Expand one retained result row into its two-sided provenance tree. */
export function traceRow(result: ExecResult, row: BagRow): TraceNode {
  const root: TraceNode = traceNode('结果行', null, row, result);
  return root;
}

