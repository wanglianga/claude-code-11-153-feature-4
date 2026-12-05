/**
 * Built-in demo content. Each demo bundles base tables plus a plan; plans and
 * table layouts are plain data so they can be round-tripped through IndexedDB.
 *
 * All plans here are exercised by the local engine only; no database answers
 * are pre-baked anywhere in this file.
 */

import { intCell, strCell, boolCell, NULL_CELL, Cell } from '../engine/values';
import { BaseTable, createBaseTable, setBaseRows } from '../engine/table';
import { Expr, exprCol, exprLit, exprCmp, exprOr, exprIsNull } from '../engine/expr';
import { Plan, PlanNode } from '../engine/plan';

export interface CardPos {
  x: number;
  y: number;
}

export interface DemoBundle {
  id: string;
  title: string;
  blurb: string;
  tables: BaseTable[];
  plan: Plan;
  layout: Record<string, CardPos>;
}

const I = (n: number | string): Cell => intCell(BigInt(n));
const S = (s: string): Cell => strCell(s);
const B = (b: boolean): Cell => boolCell(b);

function seeded<T>(seed: number): () => number {
  // Deterministic 32-bit LCG: demos are reproducible across sessions.
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function source(id: string, table: BaseTable): PlanNode {
  return { id, kind: 'source', tableId: table.id };
}

/** Small left/right pair used by the NULL-key walk-through. */
export function nullKeyDemo(): DemoBundle {
  const L = setBaseRows(createBaseTable('l', [{ name: 'id', type: 'int' }]), [[I(1)], [I(1)], [NULL_CELL]]);
  const R = setBaseRows(createBaseTable('r', [{ name: 'id', type: 'int' }]), [[I(1)], [I(1)]]);
  const plan: Plan = {
    nodes: [
      source('srcL', L),
      source('srcR', R),
      {
        id: 'join1',
        kind: 'join',
        left: 'srcL',
        right: 'srcR',
        joinKind: 'inner',
        strategy: 'nested',
        leftKeys: ['l.id'],
        rightKeys: ['r.id'],
        leftAlias: 'l',
        rightAlias: 'r',
      },
    ],
    rootId: 'join1',
  };
  return {
    id: 'null-keys',
    title: 'NULL 键：内连 4 行 / 左连 5 行',
    blurb: '左表键 1,1,NULL；右表键 1,1。初始为内连接（4 行）；把连接卡切到“左外连接”即得 5 行，第 5 行右侧为补空。NULL 不进入相等匹配。',
    tables: [L, R],
    plan,
    layout: { srcL: { x: 40, y: 40 }, srcR: { x: 40, y: 260 }, join1: { x: 380, y: 150 } },
  };
}

export function nullFilterDemo(): DemoBundle {
  const L = setBaseRows(createBaseTable('l', [{ name: 'id', type: 'int' }]), [[I(1)], [I(1)], [NULL_CELL]]);
  const R = setBaseRows(createBaseTable('r', [{ name: 'id', type: 'int' }]), [[I(1)], [I(1)]]);
  const predicate: Expr = exprIsNull(exprCol('jl#r0'));
  const plan: Plan = {
    nodes: [
      source('srcL', L),
      source('srcR', R),
      {
        id: 'jl',
        kind: 'join',
        left: 'srcL',
        right: 'srcR',
        joinKind: 'left',
        strategy: 'nested',
        leftKeys: ['l.id'],
        rightKeys: ['r.id'],
        leftAlias: 'l',
        rightAlias: 'r',
      },
      { id: 'flt', kind: 'filter', input: 'jl', predicate },
    ],
    rootId: 'flt',
  };
  return {
    id: 'null-filter',
    title: '左连接 + WHERE r.id IS NULL',
    blurb: '只有那条“无匹配补空”的左行保留；把谓词改成 r.id = NULL 则一行都不剩（UNKNOWN 不是 TRUE）。',
    tables: [L, R],
    plan,
    layout: { srcL: { x: 40, y: 40 }, srcR: { x: 40, y: 260 }, jl: { x: 360, y: 150 }, flt: { x: 680, y: 150 } },
  };
}

/**
 * The exact walk-through from the brief: inner-join the 3-row / 2-row pair and
 * project only the key. The result is 4 rows of `1`, not a single row.
 */
export function keyProjectDemo(): DemoBundle {
  const L = setBaseRows(createBaseTable('l', [{ name: 'id', type: 'int' }]), [[I(1)], [I(1)], [NULL_CELL]]);
  const R = setBaseRows(createBaseTable('r', [{ name: 'id', type: 'int' }]), [[I(1)], [I(1)]]);
  const plan: Plan = {
    nodes: [
      source('srcL', L),
      source('srcR', R),
      {
        id: 'jn',
        kind: 'join',
        left: 'srcL',
        right: 'srcR',
        joinKind: 'inner',
        strategy: 'hash',
        leftKeys: ['l.id'],
        rightKeys: ['r.id'],
        leftAlias: 'l',
        rightAlias: 'r',
      },
      { id: 'pj', kind: 'project', input: 'jn', columns: ['jn#l0'] },
    ],
    rootId: 'pj',
  };
  return {
    id: 'key-project',
    title: '投影键：4 个 1 仍是 4 行',
    blurb: '左 {1,1,NULL} × 右 {1,1} 内连 4 行；只投影键列后仍是 4 行 1（袋不去重）。',
    tables: [L, R],
    plan,
    layout: { srcL: { x: 40, y: 40 }, srcR: { x: 40, y: 260 }, jn: { x: 360, y: 150 }, pj: { x: 680, y: 150 } },
  };
}

export function bagDemo(): DemoBundle {
  const L = setBaseRows(
    createBaseTable('e', [
      { name: 'id', type: 'int' },
      { name: 'tag', type: 'str' },
    ]),
    [[I(1), S('a')], [I(1), S('a')], [I(2), S('b')]],
  );
  const R = setBaseRows(createBaseTable('p', [{ name: 'id', type: 'int' }, { name: 'name', type: 'str' }]), [
    [I(1), S('x')],
    [I(1), S('y')],
    [I(2), S('z')],
  ]);
  const plan: Plan = {
    nodes: [
      source('srcL', L),
      source('srcR', R),
      {
        id: 'jn',
        kind: 'join',
        left: 'srcL',
        right: 'srcR',
        joinKind: 'inner',
        strategy: 'hash',
        leftKeys: ['e.id'],
        rightKeys: ['p.id'],
        leftAlias: 'e',
        rightAlias: 'p',
      },
      { id: 'pj', kind: 'project', input: 'jn', columns: ['jn#l0', 'jn#r1'] },
    ],
    rootId: 'pj',
  };
  return {
    id: 'bag',
    title: '袋语义：重复行与投影重数',
    blurb: '两行 (1,a) 是不同记录；连接按每个来源行对产出；投影只选列，不会把重复并成一行。',
    tables: [L, R],
    plan,
    layout: { srcL: { x: 40, y: 40 }, srcR: { x: 40, y: 260 }, jn: { x: 360, y: 150 }, pj: { x: 680, y: 150 } },
  };
}

export function truthDemo(): DemoBundle {
  const T = setBaseRows(
    createBaseTable('t', [
      { name: 'a', type: 'bool' },
      { name: 'b', type: 'bool' },
    ]),
    [
      [B(true), B(true)],
      [B(true), B(false)],
      [B(false), B(true)],
      [B(false), B(false)],
      [NULL_CELL, B(false)],
      [B(false), NULL_CELL],
      [NULL_CELL, NULL_CELL],
    ],
  );
  // a OR b over bool columns. Rows where the result is UNKNOWN are dropped by
  // WHERE (only TRUE survives) — and they are not silently treated as FALSE.
  const predicate = exprOr(
    exprCmp('=', exprCol('t.a'), exprLit('bool', 'true')),
    exprCmp('=', exprCol('t.b'), exprLit('bool', 'true')),
  );
  const plan: Plan = {
    nodes: [
      source('srcT', T),
      { id: 'flt', kind: 'filter', input: 'srcT', predicate },
    ],
    rootId: 'flt',
  };
  return {
    id: 'truth',
    title: '三值逻辑：WHERE (a AND b)',
    blurb: '对比右侧三值真值表：FALSE AND UNKNOWN 为 FALSE（保留过滤），但 TRUE AND UNKNOWN 为 UNKNOWN（被丢弃）。',
    tables: [T],
    plan,
    layout: { srcT: { x: 40, y: 150 }, flt: { x: 360, y: 150 } },
  };
}

export function selfJoinDemo(): DemoBundle {
  const P = setBaseRows(
    createBaseTable('emp', [
      { name: 'id', type: 'int' },
      { name: 'boss', type: 'int' },
    ]),
    [[I(1), NULL_CELL], [I(2), I(1)], [I(3), I(1)], [I(4), I(2)], [NULL_CELL, I(2)]],
  );
  const plan: Plan = {
    nodes: [
      source('srcA', P),
      source('srcB', P),
      {
        id: 'jn',
        kind: 'join',
        left: 'srcA',
        right: 'srcB',
        joinKind: 'inner',
        strategy: 'nested',
        leftKeys: ['emp.boss'],
        rightKeys: ['emp.id'],
        leftAlias: 'worker',
        rightAlias: 'boss',
      },
    ],
    rootId: 'jn',
  };
  return {
    id: 'self-join',
    title: '自连接：左右同名列必须带别名',
    blurb: '同一张 emp 表接两次；输出列是 worker.* 与 boss.*，不会出现两个 emp.id 无法区分。',
    tables: [P],
    plan,
    layout: { srcA: { x: 40, y: 40 }, srcB: { x: 40, y: 260 }, jn: { x: 360, y: 150 } },
  };
}

export function emptyRightDemo(): DemoBundle {
  const L = setBaseRows(createBaseTable('l', [{ name: 'id', type: 'int' }]), [[I(1)], [I(2)], [NULL_CELL]]);
  const R = createBaseTable('r', [{ name: 'id', type: 'int' }, { name: 'k', type: 'str' }]);
  const plan: Plan = {
    nodes: [
      source('srcL', L),
      source('srcR', R),
      {
        id: 'jn',
        kind: 'join',
        left: 'srcL',
        right: 'srcR',
        joinKind: 'left',
        strategy: 'hash',
        leftKeys: ['l.id'],
        rightKeys: ['r.id'],
        leftAlias: 'l',
        rightAlias: 'r',
      },
    ],
    rootId: 'jn',
  };
  return {
    id: 'empty-right',
    title: '空右表：左连接给每个左行补 NULL',
    blurb: '右表 0 行：左表的 3 行（含 NULL 键）各保留一条、右侧全 NULL。',
    tables: [L, R],
    plan,
    layout: { srcL: { x: 40, y: 40 }, srcR: { x: 40, y: 260 }, jn: { x: 360, y: 150 } },
  };
}

/**
 * Two 2,500-row tables sharing a 5-value key with heavy duplication. A complete
 * inner join outputs 5 × 500 × 500 = 1,250,000 rows; the card compares a full
 * run against a 20-row peek of the same plan.
 */
export function bigDemo(): DemoBundle {
  // Exactly 500 rows per key on each side: a full inner join emits
  // 5 × 500 × 500 = 1,250,000 rows, deterministic and easy to audit.
  const keys = [I(7), I(11), I(13), I(19), I(23)];
  const pick = (i: number) => keys[i % keys.length];
  const L = setBaseRows(
    createBaseTable('bigL', [
      { name: 'id', type: 'int' },
      { name: 'payload', type: 'str' },
    ]),
    Array.from({ length: 2500 }, (_, i) => [pick(i), S(`L${i}`)]),
  );
  const R = setBaseRows(
    createBaseTable('bigR', [
      { name: 'id', type: 'int' },
      { name: 'payload', type: 'str' },
    ]),
    Array.from({ length: 2500 }, (_, i) => [pick(i), S(`R${i}`)]),
  );
  const plan: Plan = {
    nodes: [
      source('srcL', L),
      source('srcR', R),
      {
        id: 'jn',
        kind: 'join',
        left: 'srcL',
        right: 'srcR',
        joinKind: 'inner',
        strategy: 'hash',
        leftKeys: ['bigL.id'],
        rightKeys: ['bigR.id'],
        leftAlias: 'L',
        rightAlias: 'R',
      },
    ],
    rootId: 'jn',
  };
  return {
    id: 'big',
    title: '两张大表：2500 × 2500 重复键',
    blurb: '完整执行与“只看前 20 行”是同一计划。对比建桶、比较、首批产出与驻留；不全跑完时总行数显示“未定”。',
    tables: [L, R],
    plan,
    layout: { srcL: { x: 40, y: 40 }, srcR: { x: 40, y: 300 }, jn: { x: 400, y: 170 } },
  };
}

/** Clone helper so each demo instance holds independent table identities. */
export function cloneBundle(bundle: DemoBundle): DemoBundle {
  return JSON.parse(JSON.stringify(bundle, (_k, v) => (typeof v === 'bigint' ? { __bigint: v.toString() } : v)), (_k, v) =>
    typeof v === 'object' && v && '__bigint' in v ? BigInt(v.__bigint) : v,
  ) as DemoBundle;
}

export function allDemos(): DemoBundle[] {
  return [nullKeyDemo(), nullFilterDemo(), bagDemo(), keyProjectDemo(), truthDemo(), selfJoinDemo(), emptyRightDemo(), bigDemo()];
}

export const TRUTH_TABLE: Array<{ a: 'T' | 'F' | 'U'; b: 'T' | 'F' | 'U'; and: string; or: string; not: string }> = [
  { a: 'T', b: 'T', and: 'TRUE', or: 'TRUE', not: 'FALSE' },
  { a: 'T', b: 'F', and: 'FALSE', or: 'TRUE', not: 'FALSE' },
  { a: 'T', b: 'U', and: 'UNKNOWN', or: 'TRUE', not: 'FALSE' },
  { a: 'F', b: 'T', and: 'FALSE', or: 'TRUE', not: 'TRUE' },
  { a: 'F', b: 'F', and: 'FALSE', or: 'FALSE', not: 'TRUE' },
  { a: 'F', b: 'U', and: 'FALSE', or: 'UNKNOWN', not: 'TRUE' },
  { a: 'U', b: 'T', and: 'UNKNOWN', or: 'TRUE', not: 'UNKNOWN' },
  { a: 'U', b: 'F', and: 'FALSE', or: 'UNKNOWN', not: 'UNKNOWN' },
  { a: 'U', b: 'U', and: 'UNKNOWN', or: 'UNKNOWN', not: 'UNKNOWN' },
];
