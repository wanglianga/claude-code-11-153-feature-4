/**
 * SVG renderers for the join laboratory:
 *   - ConditionGraph: the query itself (tables + equality conditions), drawn
 *     once; it never changes when the planner reorders anything.
 *   - JoinTreeSvg: a binary join tree annotated, per internal node, with the
 *     predicted and real row counts so a wrong estimate is visible on the tree.
 *
 * Layout is computed with plain arithmetic (no layout library): join trees use
 * a recursive tidy placement; the condition graph places its tables on a
 * circle. Everything scales to the fixed 12-table maximum.
 */

import { EquiCondition, JoinExperiment, conditionLabel } from '../../engine/joinlab/model';
import { JoinTree } from '../../engine/joinlab/tree';
import { NodeEstimate } from '../../engine/joinlab/cost';
import { ActualNode } from '../../engine/joinlab/compile';

const LEAF_W = 84;
const LEAF_H = 46;
const H_GAP = 18;
const V_GAP = 96;
const NODE_W = 118;
const NODE_H = 60;

export interface PlacedNode {
  id: string;
  kind: 'leaf' | 'join';
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
}

export interface PlacedEdge {
  id: string;
  from: string;
  to: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface TreeLayout {
  nodes: PlacedNode[];
  edges: PlacedEdge[];
  width: number;
  height: number;
}

/** Recursive bottom-up placement: a parent is centred over its two children. */
export function layoutTree(tree: JoinTree): TreeLayout {
  const nodes: PlacedNode[] = [];
  const edges: PlacedEdge[] = [];
  let cursor = 0;

  const place = (t: JoinTree, depth: number): { x: number; w: number; id: string } => {
    if (t.kind === 'leaf') {
      const x = cursor;
      cursor += LEAF_W + H_GAP;
      nodes.push({ id: t.id, kind: 'leaf', label: t.alias!, x, y: depth * V_GAP, w: LEAF_W, h: LEAF_H, depth });
      return { x, w: LEAF_W, id: t.id };
    }
    const l = place(t.left!, depth + 1);
    const r = place(t.right!, depth + 1);
    const leftCenter = l.x + l.w / 2;
    const rightCenter = r.x + r.w / 2;
    const w = NODE_W;
    const x = (leftCenter + rightCenter) / 2 - w / 2;
    nodes.push({ id: t.id, kind: 'join', label: '⋈', x, y: depth * V_GAP, w, h: NODE_H, depth });
    edges.push({ id: `${t.id}-l`, from: t.id, to: t.left!.id, x1: 0, y1: 0, x2: 0, y2: 0 });
    edges.push({ id: `${t.id}-r`, from: t.id, to: t.right!.id, x1: 0, y1: 0, x2: 0, y2: 0 });
    return { x, w: r.x + r.w - l.x, id: t.id };
  };

  place(tree, 0);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const e of edges) {
    const from = byId.get(e.from)!;
    const to = byId.get(e.to)!;
    e.x1 = from.x + from.w / 2;
    e.y1 = from.y + from.h;
    e.x2 = to.x + to.w / 2;
    e.y2 = to.y;
  }
  const width = Math.max(...nodes.map((n) => n.x + n.w));
  const height = Math.max(...nodes.map((n) => n.y + n.h));
  return { nodes, edges, width, height };
}

interface TreeSvgProps {
  tree: JoinTree;
  estimates: Map<string, NodeEstimate>;
  actuals: Map<string, ActualNode>;
  /** Leaf alias -> base-table row count (the rows a source scan pulls). */
  leafRows?: Map<string, number>;
  highlightId?: string;
}

export function JoinTreeSvg({ tree, estimates, actuals, leafRows, highlightId }: TreeSvgProps) {
  const layout = layoutTree(tree);
  const pad = 16;
  return (
    <div className="jl-tree-scroll">
      <svg width={layout.width + pad * 2} height={layout.height + pad * 2} className="jl-svg">
        <g transform={`translate(${pad},${pad})`}>
          {layout.edges.map((e) => (
            <path
              key={e.id}
              d={`M ${e.x1} ${e.y1} L ${e.x2} ${e.y2}`}
              className="jl-edge"
            />
          ))}
          {layout.nodes.map((n) => {
            const est = estimates.get(n.id);
            const act = actuals.get(n.id);
            const mismatch = est && act && est.outRows !== act.outRows;
            return (
              <g
                key={n.id}
                className={`jl-node jl-${n.kind} ${highlightId === n.id ? 'jl-hot' : ''} ${mismatch ? 'jl-mismatch' : ''}`}
                transform={`translate(${n.x},${n.y})`}
              >
                <rect width={n.w} height={n.h} rx={9} />
                <text className="jl-node-label" x={n.w / 2} y={n.kind === 'leaf' ? n.h / 2 + 4 : 18} textAnchor="middle">
                  {n.label}
                </text>
                {n.kind === 'join' && (
                  <text className="jl-node-rows" x={n.w / 2} y={40} textAnchor="middle">
                    估 {est?.outRows ?? '?'} / 实 {act?.outRows ?? '?'}
                  </text>
                )}
                {n.kind === 'leaf' && leafRows?.has(n.id) && (
                  <text className="jl-node-rows" x={n.w / 2} y={37} textAnchor="middle">
                    {leafRows.get(n.id)} 行
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}

interface ConditionGraphProps {
  exp: JoinExperiment;
}

/** Tables on a circle; every equality condition is a labelled edge. */
export function ConditionGraph({ exp }: ConditionGraphProps) {
  const n = exp.tables.length;
  const radius = Math.max(120, n * 17);
  const cx = radius + 40;
  const cy = radius + 40;
  const positions = new Map<string, { x: number; y: number }>();
  exp.tables.forEach((t, i) => {
    const angle = (i / n) * Math.PI * 2 - Math.PI / 2;
    positions.set(t.alias, { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) });
  });
  const size = (radius + 40) * 2;
  return (
    <div className="jl-tree-scroll">
      <svg width={size} height={size} className="jl-svg">
        {exp.conditions.map((c: EquiCondition) => {
          const a = positions.get(c.left.alias)!;
          const b = positions.get(c.right.alias)!;
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          return (
            <g key={c.id}>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="jl-cond-edge" />
              <g transform={`translate(${mx},${my})`}>
                <rect className="jl-cond-label-bg" x={-44} y={-11} width={88} height={22} rx={6} />
                <text className="jl-cond-label" x={0} y={4} textAnchor="middle">
                  {conditionLabel(c).length > 13 ? c.id : conditionLabel(c)}
                </text>
              </g>
            </g>
          );
        })}
        {exp.tables.map((t) => {
          const p = positions.get(t.alias)!;
          return (
            <g key={t.alias} transform={`translate(${p.x},${p.y})`} className="jl-node jl-leaf">
              <circle r={26} />
              <text className="jl-node-label" x={0} y={5} textAnchor="middle">
                {t.alias}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
