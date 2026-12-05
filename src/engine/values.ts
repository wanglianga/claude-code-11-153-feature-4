/**
 * Value helpers: the cell model plus hash-key encoding and display helpers
 * used by the executor. Kept separate so `schema.ts`/`table.ts` can depend on
 * it without depending on the executor.
 */

export type ColType = 'int' | 'str' | 'bool';

export type Cell =
  | { t: 'int'; v: bigint }
  | { t: 'str'; v: string }
  | { t: 'bool'; v: boolean }
  | { t: 'null' };

export const NULL_CELL: Cell = { t: 'null' };

export const intCell = (v: bigint): Cell => ({ t: 'int', v });
export const strCell = (v: string): Cell => ({ t: 'str', v });
export const boolCell = (v: boolean): Cell => ({ t: 'bool', v });

/** Strict integer literal: ASCII optional sign then digits, nothing else. */
export const INT_LITERAL = /^[+-]?\d+$/;

/** Parse a strict base-10 integer; floats, exponents and blanks are rejected. */
export function parseIntStrict(text: string): bigint | null {
  if (!INT_LITERAL.test(text)) return null;
  try {
    return BigInt(text);
  } catch {
    return null;
  }
}

/** Parse literal text for a column type. Returns undefined when invalid. */
export function parseLiteral(text: string, type: ColType): Cell | undefined {
  if (text === 'NULL') return NULL_CELL;
  if (type === 'int') {
    const n = parseIntStrict(text);
    return n === null ? undefined : intCell(n);
  }
  if (type === 'bool') {
    if (text === 'true') return boolCell(true);
    if (text === 'false') return boolCell(false);
    return undefined;
  }
  return strCell(text);
}

/** Validate and convert an edited raw string to a cell; throws on bad input. */
export function parseCellInput(raw: string, type: ColType): Cell {
  // Convenience: an entirely blank cell becomes NULL (type-agnostic, so blank
  // string cells are NULL too). Type an explicit space for a space-only string.
  if (raw.trim() === '') return NULL_CELL;
  // Strict: ints must be digits only, bools true/false, and unquoted strings
  // keep their text verbatim (no surrounding whitespace trimming surprises).
  const cell = parseLiteral(raw, type);
  if (!cell) throw new Error(`不是合法的 ${type} 值: "${raw}"`);
  return cell;
}

/** Scalar ordering for strings: Unicode code point order (no locale). */
export function compareString(a: string, b: string): number {
  const ca = Array.from(a, (ch) => ch.codePointAt(0)!);
  const cb = Array.from(b, (ch) => ch.codePointAt(0)!);
  const n = Math.min(ca.length, cb.length);
  for (let i = 0; i < n; i++) {
    if (ca[i] !== cb[i]) return ca[i] < cb[i] ? -1 : 1;
  }
  return ca.length === cb.length ? 0 : ca.length < cb.length ? -1 : 1;
}

/** Human display of a cell: NULL, integers in decimal, strings raw. */
export function cellLabel(cell: Cell): string {
  switch (cell.t) {
    case 'int':
      return cell.v.toString();
    case 'str':
      return cell.v;
    case 'bool':
      return cell.v ? 'true' : 'false';
    default:
      return 'NULL';
  }
}


/**
 * Hash key for a scalar, including its type. Two cells map to the same key iff
 * they would compare equal under same-type scalar equality. NULL is encoded
 * separately and must never be treated as a matchable key.
 */
export function valueKeyOf(cell: Cell, type: ColType): string {
  switch (cell.t) {
    case 'int':
      return `i:${cell.v.toString()}`;
    case 'str':
      return `s:${cell.v}`;
    case 'bool':
      return `b:${cell.v ? 1 : 0}`;
    default:
      return `n:${type}`;
  }
}
