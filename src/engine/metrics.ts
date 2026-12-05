/**
 * Execution metrics produced by this project's own evaluator.
 *
 * All numbers come from counters incremented inside the operators themselves:
 * hash-bucket insertions, candidate equality checks, bucket probes, rows
 * emitted, and resident rows held. Nothing here is estimated or synthesized.
 */

export interface NodeMetrics {
  nodeId: string;
  /** Candidate row pairs compared (nested scans) or bucket candidates checked. */
  comparisons: number;
  /** Rows inserted into the hash side's buckets. */
  hashBuilds: number;
  /** Left-side key lookups into the hash table. */
  bucketProbes: number;
  /** Build-side rows skipped because their join key contains NULL. */
  nullKeySkipped: number;
  /** Rows emitted by this node (billed passes only). */
  rowsEmitted: number;
  /** Rows pulled from this node's input(s). */
  rowsPulled: number;
  /** Rows the node currently holds in its own buffers. */
  residentNow: number;
  /** Maximum buffered rows observed. */
  residentPeak: number;
  /** Global work units (comparisons + builds) at first emitted row. */
  firstOutWork: number | null;
  /** Wall-clock milliseconds since run start at first emitted row. */
  firstOutMs: number | null;
  /** Global work units when this node's final input row arrived (preemit). */
  arrivalWork: number | null;
  /** Wall-clock at that same arrival point. */
  arrivalMs: number | null;
  /** True once this node's pull has seen the end of its input or was stopped early. */
  exhausted: boolean;
  /** Set when the node was stopped before finishing (peek mode). */
  stoppedEarly: boolean;
  /** Number of times the node was re-opened for a right-side rescan. */
  rescans: number;
  /** Distinct hash buckets built (hash strategy only). */
  buckets: number;
  /** True once the hash build side was fully consumed (not during build). */
  hashBuiltComplete: boolean;
}

export function newMetrics(nodeId: string): NodeMetrics {
  return {
    nodeId,
    comparisons: 0,
    hashBuilds: 0,
    bucketProbes: 0,
    nullKeySkipped: 0,
    rowsEmitted: 0,
    rowsPulled: 0,
    residentNow: 0,
    residentPeak: 0,
    firstOutWork: null,
    firstOutMs: null,
    arrivalWork: null,
    arrivalMs: null,
    exhausted: false,
    stoppedEarly: false,
    rescans: 0,
    buckets: 0,
    hashBuiltComplete: false,
  };
}

export interface PlanMetrics {
  comparisons: number;
  hashBuilds: number;
  bucketProbes: number;
  nullKeySkipped: number;
  rowsOut: number;
  firstOutWork: number | null;
  firstOutMs: number | null;
  maxResident: number;
  totalResident: number;
  complete: boolean;
  /** Known only when complete; null while a peek is still in progress. */
  totalRows: number | null;
  elapsedMs: number;
  perNode: Record<string, NodeMetrics>;
}
