/**
 * User-editable base tables.
 *
 * Each table has a stable row identity per physical row (`rid`), named columns
 * with a declared scalar type, and values that may be NULL. Duplicate content
 * is allowed: two rows with the same id/content are still distinct records.
 */

import { Cell, ColType, parseCellInput } from './values';
import type { BaseRef, BagRow, ColumnSpec, Relation, RowId } from './schema';

export interface BaseColumn {
  id: string; // stable unique id inside the table, e.g. "c1"
  name: string; // bare column name, e.g. "id"
  type: ColType;
}

export interface BaseTable {
  id: string; // stable table id, e.g. "s"
  alias: string; // short relation name used in joins, e.g. "s"
  columns: BaseColumn[];
  rows: BaseRow[];
  nextRowId: RowId;
}

export interface BaseRow {
  rid: RowId; // stable across edits; never re-issued
  cells: Cell[]; // one per column, in column order
}

let columnSeq = 0;
export function makeColumnId(): string {
  columnSeq += 1;
  return `c${columnSeq}`;
}

/** Schema derived from a base table; keys are "alias.column". */
export function baseSchema(table: BaseTable, suffix = ''): ColumnSpec[] {
  return table.columns.map((col, i) => ({
    key: `${table.alias}.${col.name}${suffix ? `#${i}` : ''}`,
    name: `${table.alias}.${col.name}`,
    owner: table.alias,
    base: col.name,
    type: col.type,
  }));
}

/** Full-row bag plus provenance pointing back at the base table. */
export function baseRelation(table: BaseTable, suffix = ''): Relation {
  const schema = baseSchema(table, suffix);
  const rows: BagRow[] = table.rows.map((r) => ({
    rid: r.rid,
    values: r.cells.map((c) => ({ ...c })),
    from: { l: r.rid },
  }));
  return { schema, rows };
}

/** Column types keyed by bare name, used to seed a join's new columns. */
export function baseTypes(table: BaseTable): Map<string, ColType> {
  return new Map(table.columns.map((c) => [c.name, c.type]));
}

/** Add a row to a base table; the rid stays valid for the table's lifetime. */
export function addBaseRow(table: BaseTable, cells: Cell[]): BaseTable {
  const row: BaseRow = { rid: table.nextRowId, cells };
  return {
    ...table,
    rows: [...table.rows, row],
    nextRowId: table.nextRowId + 1,
  };
}

/** Duplicate a row (content copy, fresh identity) without moving the source. */
export function copyBaseRow(table: BaseTable, rid: RowId): BaseTable {
  const source = table.rows.find((r) => r.rid === rid);
  if (!source) throw new Error(`Row ${rid} not found`);
  return addBaseRow(table, source.cells.map((c) => ({ ...c })));
}

export function deleteBaseRow(table: BaseTable, rid: RowId): BaseTable {
  return { ...table, rows: table.rows.filter((r) => r.rid !== rid) };
}

/** Edit one cell by raw text. Throws on an invalid typed value. */
export function editBaseCell(
  table: BaseTable,
  rid: RowId,
  columnIndex: number,
  raw: string,
): BaseTable {
  const col = table.columns[columnIndex];
  if (!col) throw new Error('Unknown column index');
  const cell = parseCellInput(raw, col.type);
  return {
    ...table,
    rows: table.rows.map((r) =>
      r.rid === rid
        ? { ...r, cells: r.cells.map((c, i) => (i === columnIndex ? cell : c)) }
        : r,
    ),
  };
}

/** Add a column with NULL in every row. */
export function addBaseColumn(table: BaseTable, name: string, type: ColType): BaseTable {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Column name is required');
  if (table.columns.some((c) => c.name === trimmed)) throw new Error(`Column "${trimmed}" already exists`);
  const col: BaseColumn = { id: makeColumnId(), name: trimmed, type };
  return {
    ...table,
    columns: [...table.columns, col],
    rows: table.rows.map((r) => ({ ...r, cells: [...r.cells, { t: 'null' } as Cell] })),
  };
}

let tableSeq = 0;
export function makeTableId(): string {
  tableSeq += 1;
  return `t${tableSeq}`;
}

/** Create an empty table with the given columns. */
export function createBaseTable(alias: string, columns: Array<{ name: string; type: ColType }>): BaseTable {
  return {
    id: makeTableId(),
    alias,
    columns: columns.map((c) => ({ id: makeColumnId(), name: c.name, type: c.type })),
    rows: [],
    nextRowId: 1,
  };
}

/** Replace rows wholesale; keeps identities by matching index. Used by demos. */
export function setBaseRows(table: BaseTable, cells: Cell[][]): BaseTable {
  const existing = table.rows;
  const rows: BaseRow[] = cells.map((cs, i) => ({
    rid: existing[i]?.rid ?? table.nextRowId + i,
    cells: cs.map((c) => ({ ...c })),
  }));
  const next = Math.max(table.nextRowId, ...rows.map((r) => r.rid + 1), 1);
  return { ...table, rows, nextRowId: next };
}

/** Re-exported type helper for callers building derived relations. */
export type { Relation, ColumnSpec, BagRow, BaseRef };
