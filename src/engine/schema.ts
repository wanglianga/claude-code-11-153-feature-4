/**
 * Schema-level model shared by tables, operators and plans.
 *
 * Every physical row has a stable identity (`rid`), so duplicate-content rows
 * stay distinguishable; source rows also keep a pointer back to the base table
 * row they came from. Every column carries an alias-qualified name so joins
 * can expose both sides side by side without renaming collisions.
 */

import { Cell, ColType, valueKeyOf } from './values';

export interface ColumnSpec {
  /** Unique key within the current schema, e.g. "s.id" or "jn#l0". */
  key: string;
  /** Display name, e.g. "s.id", or "l.id" after aliasing. */
  name: string;
  /** Short source tag shown in tables and expressions, e.g. "s". */
  owner: string;
  /** Bare column name inside the owning relation, e.g. "id". */
  base: string;
  type: ColType;
}

export type RowId = number;

export interface BaseRef {
  tableId: string;
  rid: RowId;
}

export interface BagRow {
  /** Stable identity of this physical row within its owning relation. */
  rid: RowId;
  /** Cell per schema column. Always same length as the owning schema. */
  values: Cell[];
  /** Node that created this row (source / join / project). */
  producer?: string;
  /** Set on source rows: the base table row behind it. */
  base?: BaseRef;
  /** Set on projection rows: the input row they were cut from. */
  up?: BagRow;
  /** Set on join rows: the exact input rows used, or null for padding. */
  parents?: { l: BagRow | null; r: BagRow | null };
}

export interface Relation {
  schema: ColumnSpec[];
  rows: BagRow[];
}

export { valueKeyOf };
