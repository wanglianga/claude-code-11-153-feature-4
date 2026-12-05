/**
 * Built-in join-order scenarios. Every table/condition set is generated
 * deterministically (no randomness) so the predicted and actual numbers are
 * reproducible. Each scenario bundles the hand-written "original" tree that a
 * student might first draw; the planner then proposes its own tree over the
 * SAME tables and conditions.
 */

import { Cell, intCell, NULL_CELL } from '../values';
import { BaseTable, createBaseTable, setBaseRows } from '../table';
import { EquiCondition, JoinExperiment } from './model';
import { JoinTree, join, leaf } from './tree';

export interface JoinScenario extends JoinExperiment {
  /** The typical hand-drawn plan; the planner's result is the "suggested" one. */
  originalTree: JoinTree;
  /** Bullets explaining what to look for in the predicted-vs-actual trace. */
  teaching: string[];
}

const I = (n: number): Cell => intCell(BigInt(n));

const NULL_MARKER = Number.NaN;

function table(alias: string, columns: string[], rows: number[][]): BaseTable {
  const t = createBaseTable(
    alias,
    columns.map((name) => ({ name, type: 'int' as const })),
  );
  // Number.isNaN (not ===) because NaN is never equal to itself.
  return setBaseRows(
    t,
    rows.map((r) => r.map((v) => (Number.isNaN(v) ? NULL_CELL : I(v)))),
  );
}

function cond(id: string, la: string, lc: string, ra: string, rc: string): EquiCondition {
  return { id, left: { alias: la, column: lc }, right: { alias: ra, column: rc } };
}

/**
 * The brief's headline scenario.
 * R(a)={0}; S(a,b) all 1000 (a 0..9)×(b 0..99); T(b,c) all 1000
 * (b 0..99)×(c 0..9); U(c)={0}. Final result is exactly 100 rows.
 */
export function rstuScenario(): JoinScenario {
  const R = table('R', ['a'], [[0]]);
  const S = table(
    'S',
    ['a', 'b'],
    Array.from({ length: 1000 }, (_, i) => [i % 10, Math.floor(i / 10)]),
  );
  const T = table(
    'T',
    ['b', 'c'],
    Array.from({ length: 1000 }, (_, i) => [i % 100, Math.floor(i / 100)]),
  );
  const U = table('U', ['c'], [[0]]);
  const conditions = [
    cond('c1', 'R', 'a', 'S', 'a'),
    cond('c2', 'S', 'b', 'T', 'b'),
    cond('c3', 'T', 'c', 'U', 'c'),
  ];
  // Typical left-deep drawing: ((R ⋈ S) ⋈ T) ⋈ U → intermediates 100,1000,100.
  const originalTree = join('j3', join('j2', join('j1', leaf('R'), leaf('S')), leaf('T')), leaf('U'));
  return {
    id: 'rstu',
    title: 'R/S/T/U 四表：同一查询的两种树（最终 100 行）',
    blurb:
      'R(a) 只有 0；S、T 各 1000 行；U(c) 只有 0。三张等值条件把四表连成链。左深 ((R⋈S)⋈T)⋈U 的中间结果是 100、1000、100；先做 R⋈S 与 T⋈U 再合并的浓密树中间结果是 100、100、100。最终都是 100 行。',
    tables: [R, S, T, U],
    conditions,
    originalTree,
    teaching: [
      '左深树的第二步要先扛住 1000 行中间关系；浓密树把两个 100 行的小关系先各自算好，合并时只有 100+100 行输入。',
      '本数据独立且均匀，代价模型的估计行数与真实行数恰好一致——这正是“独立均匀假设”成立时的样子。',
      '改任意一列的分布后重新规划：建议树可能改变，但等值条件与最终查询逻辑不变。',
    ],
  };
}

/**
 * 12-table connected graph: an 11-edge chain plus two chords. Tiny uniform
 * tables keep materialization instant while the planner enumerates 2^12
 * subset states in the bushy family.
 */
export function chain12Scenario(): JoinScenario {
  const aliases = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'];
  const chordTables = new Set(['A', 'D', 'F', 'I']);
  const tables: BaseTable[] = aliases.map((alias) => {
    const cols = chordTables.has(alias) ? ['k', 'k2', 'v'] : ['k', 'v'];
    // Two rows per table: k ∈ {0,1}, k2 tracks k, v is the row index.
    const rows = [0, 1].map((r) => (chordTables.has(alias) ? [r, r, r] : [r, r]));
    return table(alias, cols, rows);
  });
  const conditions: EquiCondition[] = [];
  for (let i = 0; i < aliases.length - 1; i++) {
    conditions.push(cond(`chain${i}`, aliases[i], 'k', aliases[i + 1], 'k'));
  }
  conditions.push(cond('chord1', 'A', 'k2', 'D', 'k2'));
  conditions.push(cond('chord2', 'F', 'k2', 'I', 'k2'));
  // A left-deep chain walk, always joining the next leaf on the right.
  let originalTree: JoinTree = join('j1', leaf('A'), leaf('B'));
  for (let i = 2; i < aliases.length; i++) {
    originalTree = join(`j${i}`, originalTree, leaf(aliases[i]));
  }
  return {
    id: 'chain12',
    title: '12 表连通图：看规划状态与拆分试验如何激增',
    blurb:
      '12 张各 2 行的表，由 11 条链式等值条件加 2 条弦连成连通图。左深族只查很少的子集拆分；浓密族枚举约 2^12 个子集状态，大量切口因没有等值条件被当作中间笛卡尔积拒绝。表越多，可选二叉树增长越快。',
    tables,
    conditions,
    originalTree,
    teaching: [
      '浓密族的状态数与拆分试验远多于左深族，但它允许两侧都是中间关系，可能找到中间结果更小的树。',
      '被拒绝的拆分都带着原因“切口上没有等值条件”，规划器不会把它们悄悄算成笛卡尔积。',
      '读取 12 张源表的行数被单独计账，没有把源表扫描当成免费输入。',
    ],
  };
}

/** Skewed duplicate keys: the uniform part of the assumption fails. */
export function skewScenario(): JoinScenario {
  // 100 copies of key 0 plus one key 1 on each side.
  const X = table('X', ['k'], [...Array.from({ length: 100 }, () => [0]), [1]]);
  const Y = table('Y', ['k'], [...Array.from({ length: 100 }, () => [0]), [1]]);
  const conditions = [cond('c1', 'X', 'k', 'Y', 'k')];
  const originalTree = join('j1', leaf('X'), leaf('Y'));
  return {
    id: 'skew-keys',
    title: '重复键倾斜：均匀假设低估了输出',
    blurb:
      '两侧各 101 行，其中键 0 各重复 100 次、键 1 各 1 次。模型按“每个不同值均匀分摊”估计 ≈ 101×101÷2；真实连接是 100×100 + 1 = 10001 行。',
    tables: [X, Y],
    conditions,
    originalTree,
    teaching: [
      'V(k)=2 只告诉模型有两个不同值，却没有说它们各有多频繁；均匀假设默认各占一半，严重低估了热键 0 的贡献。',
      '这是“估计不是实际行数”的典型来源：公式没有错，是前提（独立均匀）与数据不符。',
    ],
  };
}

/** An all-NULL join column: zero usable distinct values forces a zero estimate. */
export function allNullScenario(): JoinScenario {
  const P = table('P', ['id', 'k'], [
    [1, NULL_MARKER],
    [2, NULL_MARKER],
    [3, NULL_MARKER],
    [4, NULL_MARKER],
  ]);
  const Q = table('Q', ['k'], [[0], [1], [2]]);
  const conditions = [cond('c1', 'P', 'k', 'Q', 'k')];
  const originalTree = join('j1', leaf('P'), leaf('Q'));
  return {
    id: 'all-null',
    title: '全 NULL 连接列：非 NULL 不同值数为 0，直接估 0',
    blurb:
      'P.k 四行全是 NULL，Q.k 是 0、1、2。P.k 的非 NULL 不同值数为 0，代价模型不做除法直接估 0；真实内连接也是 0 行，因为 NULL 永不参与相等匹配。',
    tables: [P, Q],
    conditions,
    originalTree,
    teaching: [
      '规则顺序：先看是否有一侧 0 行，再看任一连接键一侧的非 NULL 不同值数是否为 0；命中即估 0，避免除 0。',
      '这里估计与真实都为 0，但要理解原因是“NULL 不匹配”，而不是表为空——P 明明有 4 行。',
    ],
  };
}

/** An empty base table anywhere in the join zeroes the whole result. */
export function emptyTableScenario(): JoinScenario {
  const E1 = table('E1', ['k'], [[0], [1], [2]]);
  const E2 = table('E2', ['k'], []);
  const E3 = table('E3', ['k', 'v'], [
    [0, 7],
    [1, 8],
  ]);
  const conditions = [cond('c1', 'E1', 'k', 'E2', 'k'), cond('c2', 'E2', 'k', 'E3', 'k')];
  const originalTree = join('j2', join('j1', leaf('E1'), leaf('E2')), leaf('E3'));
  return {
    id: 'empty-table',
    title: '空表：任一侧 0 行，连接输出直接为 0',
    blurb:
      'E2 是 0 行的空表，夹在 E1 与 E3 之间。E1⋈E2 立刻是 0 行并向上传播，整条链的最终结果为 0；代价模型在第一个连接就因“有一侧为 0 行”估 0。',
    tables: [E1, E2, E3],
    conditions,
    originalTree,
    teaching: [
      '空表与全 NULL 列都会得到 0，但触发的是不同规则：空表命中“有一侧输入为 0 行”，全 NULL 命中“非 NULL 不同值数为 0”。',
      '0 行中间关系继续向上连接时仍是 0，输出键值数也被限制在 0 以内。',
    ],
  };
}

/**
 * Perfectly correlated composite keys: the independence between the two join
 * columns assumed by the Π-of-max divisor does not hold.
 */
export function correlatedScenario(): JoinScenario {
  // 100 rows where a == b always; each of the 10 pairs appears 10 times.
  const rows = Array.from({ length: 100 }, (_, i) => [i % 10, i % 10]);
  const M = table('M', ['a', 'b'], rows);
  const N = table('N', ['a', 'b'], rows);
  const conditions = [
    cond('c1', 'M', 'a', 'N', 'a'),
    cond('c2', 'M', 'b', 'N', 'b'),
  ];
  const originalTree = join('j1', leaf('M'), leaf('N'));
  return {
    id: 'correlated-keys',
    title: '相关键分布：两个连接列并不独立',
    blurb:
      'M、N 各 100 行，a 与 b 完全相关（a 永远等于 b），10 种组合各出现 10 次。模型把两个键当成独立，除以 10×10=100，估出 100 行；真实按 (a,b) 组合匹配是 10×(10×10)=1000 行。',
    tables: [M, N],
    conditions,
    originalTree,
    teaching: [
      '分母用了各键最大不同值数的乘积，等于假设两个列独立、应有 100 种组合；实际只有 10 种组合，选择性被估得过高，输出被低估 10 倍。',
      '把其中一列打乱（编辑数据破坏相关性），估计与真实的差距会随之变化，可以直接观察假设的作用。',
    ],
  };
}

export function allJoinScenarios(): JoinScenario[] {
  return [rstuScenario(), chain12Scenario(), skewScenario(), allNullScenario(), emptyTableScenario(), correlatedScenario()];
}
