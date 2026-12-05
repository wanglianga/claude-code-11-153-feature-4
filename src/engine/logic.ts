/**
 * Three-valued (SQL-style) logic helpers.
 *
 * UNKNOWN is a first-class result. It is never silently collapsed to FALSE:
 * WHERE only keeps TRUE, but AND/OR must propagate UNKNOWN per Kleene logic.
 */

import { Cell, boolCell, NULL_CELL } from './values';

export type Tri = 'T' | 'F' | 'U';

export function triNot(a: Tri): Tri {
  return a === 'T' ? 'F' : a === 'F' ? 'T' : 'U';
}

export function triAnd(a: Tri, b: Tri): Tri {
  if (a === 'F' || b === 'F') return 'F';
  if (a === 'T' && b === 'T') return 'T';
  return 'U';
}

export function triOr(a: Tri, b: Tri): Tri {
  if (a === 'T' || b === 'T') return 'T';
  if (a === 'F' && b === 'F') return 'F';
  return 'U';
}

/** Convert a boolean cell (or NULL) into a truth value. */
export function cellToTri(cell: Cell): Tri {
  if (cell.t === 'null') return 'U';
  if (cell.t === 'bool') return cell.v ? 'T' : 'F';
  throw new Error('Expression is not boolean-valued');
}

export function triToCell(t: Tri): Cell {
  if (t === 'U') return NULL_CELL;
  return boolCell(t === 'T');
}

export function triLabel(t: Tri): string {
  return t === 'T' ? 'TRUE' : t === 'F' ? 'FALSE' : 'UNKNOWN';
}
