/**
 * Statistics collection for the join-order laboratory.
 *
 * The estimator only needs, per base column, the count of DISTINCT NON-NULL
 * values and the table's row count. NULLs are excluded on purpose: an equality
 * join never matches a NULL, so a column that is entirely NULL must behave as
 * "zero usable distinct values", which the cost model then turns into an
 * estimate of zero output rows (never a division by zero).
 *
 * Reading a base table is real work and is NOT free. `sourceReads` sums the
 * rows every source scan pulls, so the planning report can charge it
 * explicitly instead of pretending the inputs appeared out of nowhere.
 */

import { Cell, valueKeyOf } from '../values';
import { BaseTable } from '../table';
import { ColumnRef, JoinExperiment, findColumn } from './model';

export interface ColumnStat {
  ref: ColumnRef;
  /** Total rows of the owning table (NULL rows included). */
  rowCount: number;
  /** Distinct non-NULL values; 0 for an all-NULL column or empty table. */
  distinctNonNull: number;
  /** Rows whose cell is NULL on this column. */
  nullCount: number;
}

export interface ExperimentStats {
  tableRowCounts: Map<string, number>;
  columnStats: Map<string, ColumnStat>;
  /** Sum of rows pulled by every base-table scan for one full evaluation. */
  sourceReads: number;
}

function statKey(ref: ColumnRef): string {
  return `${ref.alias}.${ref.column}`;
}

export function collectStats(exp: JoinExperiment): ExperimentStats {
  const tableRowCounts = new Map<string, number>();
  const columnStats = new Map<string, ColumnStat>();
  let sourceReads = 0;
  for (const table of exp.tables) {
    tableRowCounts.set(table.alias, table.rows.length);
    // Each table participates once as a leaf; reading it costs its full size.
    sourceReads += table.rows.length;
    table.columns.forEach((col, index) => {
      const distinct = new Set<string>();
      let nullCount = 0;
      for (const row of table.rows) {
        const cell: Cell = row.cells[index] ?? { t: 'null' };
        if (cell.t === 'null') {
          nullCount += 1;
          continue;
        }
        distinct.add(valueKeyOf(cell, col.type));
      }
      columnStats.set(statKey({ alias: table.alias, column: col.name }), {
        ref: { alias: table.alias, column: col.name },
        rowCount: table.rows.length,
        distinctNonNull: distinct.size,
        nullCount,
      });
    });
  }
  return { tableRowCounts, columnStats, sourceReads };
}

/** Distinct non-NULL count of a referenced base column. */
export function distinctOf(stats: ExperimentStats, ref: ColumnRef): number {
  return stats.columnStats.get(statKey(ref))?.distinctNonNull ?? 0;
}

/** Row count of a base table by alias (0 when unknown/empty). */
export function rowsOfAlias(stats: ExperimentStats, alias: string): number {
  return stats.tableRowCounts.get(alias) ?? 0;
}

/** Type guard helper reused by the compiler when resolving join keys. */
export function columnTypeOf(exp: JoinExperiment, ref: ColumnRef) {
  return findColumn(exp, ref)?.type ?? null;
}
