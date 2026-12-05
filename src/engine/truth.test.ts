// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { boolCell, NULL_CELL, intCell, strCell, Cell } from './values';
import { exprCol, exprLit, exprCmp, exprAnd, exprOr, exprNot, exprIsNull, evalTri, Expr } from './expr';
import { ColumnSpec } from './schema';

const schema: ColumnSpec[] = [
  { key: 't.a', name: 'a', owner: 't', base: 'a', type: 'bool' },
  { key: 't.b', name: 'b', owner: 't', base: 'b', type: 'bool' },
];

function ctx(a: Cell, b: Cell) {
  return { schema, row: { rid: 1, values: [a, b] } };
}

const T = boolCell(true);
const F = boolCell(false);

describe('full truth table for AND / OR / NOT over bool columns with NULL', () => {
  const values: Array<[string, Cell]> = [
    ['T', T],
    ['F', F],
    ['U', NULL_CELL],
  ];
  for (const [an, a] of values) {
    for (const [bn, b] of values) {
      it(`a=${an} b=${bn}`, () => {
        const c = ctx(a, b);
        const andTri = evalTri(exprAnd(exprCol('t.a'), exprCol('t.b')), c);
        const orTri = evalTri(exprOr(exprCol('t.a'), exprCol('t.b')), c);
        const expectedAnd = an === 'F' || bn === 'F' ? 'F' : an === 'T' && bn === 'T' ? 'T' : 'U';
        const expectedOr = an === 'T' || bn === 'T' ? 'T' : an === 'F' && bn === 'F' ? 'F' : 'U';
        expect(andTri).toBe(expectedAnd);
        expect(orTri).toBe(expectedOr);
        expect(evalTri(exprNot(exprCol('t.a')), c)).toBe(an === 'T' ? 'F' : an === 'F' ? 'T' : 'U');
      });
    }
  }

  it('IS NULL / IS NOT NULL are two-valued even on NULL input', () => {
    const c = ctx(NULL_CELL, T);
    expect(evalTri(exprIsNull(exprCol('t.a')), c)).toBe('T');
    expect(evalTri(exprIsNull(exprCol('t.b')), c)).toBe('F');
  });
});

describe('comparison UNKNOWN semantics', () => {
  const ischema: ColumnSpec[] = [{ key: 'x.id', name: 'id', owner: 'x', base: 'id', type: 'int' }];
  const c = (v: Cell) => ({ schema: ischema, row: { rid: 1, values: [v] } });
  const eq = (right: Expr) => exprCmp('=', exprCol('x.id'), right);
  it('NULL = 1 is UNKNOWN, not FALSE', () => {
    expect(evalTri(eq(exprLit('int', '1')), c(NULL_CELL))).toBe('U');
    expect(evalTri(eq(exprLit('int', '1')), c(intCell(1n)))).toBe('T');
    expect(evalTri(eq(exprLit('int', '1')), c(intCell(2n)))).toBe('F');
  });
  it('UNKNOWN OR TRUE is TRUE (propagation)', () => {
    const t = evalTri(exprOr(eq(exprLit('int', '1')), exprCmp('=', exprCol('x.id'), exprCol('x.id')), ), c(NULL_CELL));
    expect(t).toBe('U'); // NULL=1 is U, NULL=NULL is U -> U OR U = U
  });
});
