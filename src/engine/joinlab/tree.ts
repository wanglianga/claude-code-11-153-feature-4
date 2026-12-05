/**
 * Binary join trees over an experiment's tables, and the rule that decides
 * WHERE each equality condition must be applied.
 *
 * Rule (the "first common subtree" rule): condition c between tables A and B is
 * applied at the lowest internal node whose leaf set contains both A and B —
 * their lowest common ancestor. Above that node the columns already exist, but
 * applying c later would inflate intermediate results; below it one of the two
 * columns does not exist yet, so comparing there is impossible. This makes the
 * placement unique for any given tree and guarantees a condition is neither
 * omitted nor applied before both its columns exist.
 *
 * A tree is admissible only if EVERY internal node receives at least one
 * condition crossing its own left/right cut. An internal node with no crossing
 * equality is an intermediate Cartesian product and is rejected.
 */

import { EquiCondition, JoinExperiment } from './model';

export interface JoinTree {
  /** Stable id: the alias for leaves, "jN" for internal nodes. */
  id: string;
  kind: 'leaf' | 'join';
  /** Leaf only: the base-table alias. */
  alias?: string;
  left?: JoinTree;
  right?: JoinTree;
}

export interface InternalNode {
  id: string;
  left: JoinTree;
  right: JoinTree;
  /** Conditions whose endpoints first meet at this node. */
  conditions: EquiCondition[];
}

export function leaf(alias: string): JoinTree {
  return { id: alias, kind: 'leaf', alias };
}

export function join(id: string, left: JoinTree, right: JoinTree): JoinTree {
  return { id, kind: 'join', left, right };
}

export function leafAliases(tree: JoinTree): string[] {
  const out: string[] = [];
  const walk = (t: JoinTree): void => {
    if (t.kind === 'leaf') out.push(t.alias!);
    else {
      walk(t.left!);
      walk(t.right!);
    }
  };
  walk(tree);
  return out;
}

export function leafSet(tree: JoinTree): Set<string> {
  return new Set(leafAliases(tree));
}

/**
 * Left-deep trees are the family where every right child is a single base
 * table: at every join, one side is an intermediate relation and the other is
 * a fresh leaf. A bushy tree allows intermediate relations on both sides.
 */
export function isLeftDeep(tree: JoinTree): boolean {
  if (tree.kind === 'leaf') return true;
  return tree.right!.kind === 'leaf' && isLeftDeep(tree.left!) && isLeftDeep(tree.right!);
}

/** Internal nodes in post-order (children before parent), with conditions. */
export function internalNodes(exp: JoinExperiment, tree: JoinTree): InternalNode[] {
  const sets = new Map<string, Set<string>>();
  const buildSets = (t: JoinTree): Set<string> => {
    const s = t.kind === 'leaf' ? new Set([t.alias!]) : union(buildSets(t.left!), buildSets(t.right!));
    sets.set(t.id, s);
    return s;
  };
  buildSets(tree);

  const out: InternalNode[] = [];
  const walk = (t: JoinTree): void => {
    if (t.kind === 'leaf') return;
    walk(t.left!);
    walk(t.right!);
    const leftSet = sets.get(t.left!.id)!;
    const rightSet = sets.get(t.right!.id)!;
    const conditions = exp.conditions.filter(
      (c) =>
        (leftSet.has(c.left.alias) && rightSet.has(c.right.alias)) ||
        (rightSet.has(c.left.alias) && leftSet.has(c.right.alias)),
    );
    out.push({ id: t.id, left: t.left!, right: t.right!, conditions });
  };
  walk(tree);
  return out;
}

function union(a: Set<string>, b: Set<string>): Set<string> {
  const out = new Set(a);
  for (const x of b) out.add(x);
  return out;
}

export interface TreeValidation {
  ok: boolean;
  errors: string[];
  nodes: InternalNode[];
}

/** Full structural + semantic check of a proposed tree. */
export function validateTree(exp: JoinExperiment, tree: JoinTree): TreeValidation {
  const errors: string[] = [];
  const leaves = leafAliases(tree);
  const expected = exp.tables.map((t) => t.alias).sort();
  const actual = [...leaves].sort();
  if (actual.length !== new Set(actual).size) {
    errors.push('树中存在被使用多次的基础表：每张表必须且只能作为叶子出现一次');
  }
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    errors.push(`树的叶子集合与实验表不一致：期望 [${expected.join(', ')}]，实际 [${actual.join(', ')}]`);
  }
  const nodes = internalNodes(exp, tree);
  const applied = new Set<string>();
  for (const node of nodes) {
    if (node.conditions.length === 0) {
      errors.push(
        `节点 ${node.id} 没有任何跨左右子树的等值条件，会产生中间笛卡尔积（${[...leafSet(node.left)].join(
          ',',
        )} ⋈ ${[...leafSet(node.right)].join(',')}）`,
      );
    }
    for (const c of node.conditions) {
      if (applied.has(c.id)) errors.push(`条件 ${c.id} 被重复应用`);
      applied.add(c.id);
    }
  }
  const missing = exp.conditions.filter((c) => !applied.has(c.id));
  for (const c of missing) errors.push(`等值条件 ${c.id}（${c.left.alias}.${c.left.column} = ${c.right.alias}.${c.right.column}）未被任何连接应用`);
  return { ok: errors.length === 0, errors, nodes };
}

/** Human-readable one-line shape, e.g. ((R ⋈ S) ⋈ (T ⋈ U)). */
export function treeShape(tree: JoinTree): string {
  if (tree.kind === 'leaf') return tree.alias!;
  return `(${treeShape(tree.left!)} ⋈ ${treeShape(tree.right!)})`;
}
