/**
 * Plan canvas. Cards are placed by the UI layout map; every edge is derived
 * from the plan graph and drawn under the cards as SVG. Dragging a card edits
 * only its layout coordinates and re-measures the DOM, so the SVG follows the
 * card while the graph itself stays untouched.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  InputPort,
  NodeId,
  PlanNode,
  describeNode,
  getInput,
  nodeKindLabel,
  nodeTitle,
} from '../engine/plan';
import { AppState } from '../state/store';
import { CardPos } from '../data/demos';

export interface CanvasProps {
  state: AppState;
  onMove: (nodeId: NodeId, pos: CardPos) => void;
  onSelect: (nodeId: NodeId) => void;
  onSelectEdge: (edge: AppState['selectedEdge']) => void;
  onStartConnect: (from: NodeId) => void;
  onDropOnPort: (target: NodeId, port: InputPort) => void;
  onCancelConnect: () => void;
}

const CARD_W = 212;
const PORT_ORDER: InputPort[] = ['in', 'left', 'right'];

interface Measured {
  x: number;
  y: number;
  w: number;
  h: number;
  ports: Partial<Record<InputPort, { x: number; y: number }>>;
  out?: { x: number; y: number };
}

function hasPort(node: PlanNode, port: InputPort): boolean {
  if (node.kind === 'join') return port === 'left' || port === 'right';
  return node.kind === 'filter' || node.kind === 'project' ? port === 'in' : false;
}

export default function Canvas(props: CanvasProps) {
  const { state } = props;
  const canvasRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [measured, setMeasured] = useState<Record<string, Measured>>({});
  const [drag, setDrag] = useState<{ nodeId: string; dx: number; dy: number } | null>(null);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const propsRef = useRef(props);
  propsRef.current = props;

  const measure = useCallback(() => {
    const root = canvasRef.current;
    if (!root) return;
    const rootRect = root.getBoundingClientRect();
    const scrollX = root.scrollLeft;
    const scrollY = root.scrollTop;
    const next: Record<string, Measured> = {};
    for (const [id, el] of Object.entries(cardRefs.current)) {
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const ports: Measured['ports'] = {};
      let out: { x: number; y: number } | undefined;
      el.querySelectorAll<HTMLElement>('[data-port]').forEach((p) => {
        const pr = p.getBoundingClientRect();
        const point = {
          x: pr.left + pr.width / 2 - rootRect.left + scrollX,
          y: pr.top + pr.height / 2 - rootRect.top + scrollY,
        };
        if (p.dataset.port === 'out') out = point;
        else ports[p.dataset.port as InputPort] = point;
      });
      next[id] = {
        x: r.left - rootRect.left + scrollX,
        y: r.top - rootRect.top + scrollY,
        w: r.width,
        h: r.height,
        ports,
        out,
      };
    }
    setMeasured(next);
  }, []);

  useLayoutEffect(() => {
    measure();
  }, [state.plan, state.layout, state.connect, measure]);

  useEffect(() => {
    const root = canvasRef.current;
    if (!root) return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(root);
    // Scrolling the canvas shifts card positions; re-measure on scroll so the
    // SVG edge layer (which scrolls with the cards) stays aligned.
    const onScroll = () => measure();
    root.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      ro.disconnect();
      root.removeEventListener('scroll', onScroll);
    };
  }, [measure]);

  useEffect(() => {
    if (!drag) return;
    const onPointerMove = (e: PointerEvent) => {
      const d = dragRef.current;
      const root = canvasRef.current;
      if (!d || !root) return;
      const rootRect = root.getBoundingClientRect();
      // Content coordinates: viewport delta plus the container's scroll offset.
      const pos = {
        x: Math.max(0, e.clientX - rootRect.left - d.dx + root.scrollLeft),
        y: Math.max(0, e.clientY - rootRect.top - d.dy + root.scrollTop),
      };
      propsRef.current.onMove(d.nodeId, pos);
    };
    const onPointerUp = () => setDrag(null);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [drag]);

  const edges = useMemo(() => {
    const list: Array<{
      id: string;
      to: NodeId;
      port: InputPort;
      d: string;
      label: { x: number; y: number } | null;
      error: boolean;
    }> = [];
    for (const node of state.plan.nodes) {
      for (const port of PORT_ORDER) {
        if (!hasPort(node, port)) continue;
        const src = getInput(node, port);
        if (!src) continue;
        const sm = measured[src];
        const tm = measured[node.id];
        if (!sm || !tm) continue;
        const sx = sm.out ? sm.out.x : sm.x + sm.w;
        const sy = sm.out ? sm.out.y : sm.y + sm.h * 0.62;
        const t = tm.ports[port];
        const tx = t ? t.x : tm.x;
        const ty = t ? t.y : tm.y + tm.h / 2;
        const bend = Math.max(36, Math.abs(tx - sx) / 2);
        const d = `M ${sx} ${sy} C ${sx + bend} ${sy}, ${tx - bend} ${ty}, ${tx} ${ty}`;
        list.push({
          id: `${src}->${node.id}:${port}`,
          to: node.id,
          port,
          d,
          label: port === 'left' || port === 'right' ? { x: (sx + tx) / 2, y: (sy + ty) / 2 - 7 } : null,
          error: Boolean(state.compiled.get(node.id)?.error),
        });
      }
    }
    return list;
  }, [state.plan, state.compiled, measured]);

  const canvasHeight = useMemo(() => {
    let h = 620;
    for (const p of Object.values(state.layout)) h = Math.max(h, p.y + 230);
    return h;
  }, [state.layout]);

  const startDrag = (e: React.PointerEvent, nodeId: string) => {
    if ((e.target as HTMLElement).closest('button,input,select,textarea,[data-port],.drop-zone')) return;
    const card = cardRefs.current[nodeId];
    const root = canvasRef.current;
    if (!card || !root) return;
    const rootRect = root.getBoundingClientRect();
    const pos = state.layout[nodeId] ?? { x: 0, y: 0 };
    const dx = e.clientX - rootRect.left + root.scrollLeft - pos.x;
    const dy = e.clientY - rootRect.top + root.scrollTop - pos.y;
    setDrag({ nodeId, dx, dy });
    props.onSelect(nodeId);
  };

  const connectSource = state.connect?.from ?? null;

  return (
    <div className="canvas-shell">
      <div className="canvas-toolbar">
        <span className="hint">拖动卡片只改位置，连线随卡片移动但结构不变</span>
        {state.connect && (
          <span className="connect-hint">
            正在从 <strong>{connectSource}</strong> 拉线：点击目标卡片的输入口完成连接
            <button className="mini" onClick={props.onCancelConnect}>
              取消
            </button>
          </span>
        )}
      </div>
      <div
        className="canvas"
        ref={canvasRef}
        style={{ height: canvasHeight }}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('.card') || (e.target as HTMLElement).closest('.edge-hit')) return;
          if (state.connect) props.onCancelConnect();
        }}
      >
        <svg className="edge-layer" width="100%" height={canvasHeight}>
          <defs>
            <marker id="arrow" markerWidth="9" markerHeight="9" refX="7" refY="3.5" orient="auto">
              <path d="M0,0 L7,3.5 L0,7 z" fill="var(--edge)" />
            </marker>
            <marker id="arrow-active" markerWidth="9" markerHeight="9" refX="7" refY="3.5" orient="auto">
              <path d="M0,0 L7,3.5 L0,7 z" fill="var(--accent)" />
            </marker>
            <marker id="arrow-bad" markerWidth="9" markerHeight="9" refX="7" refY="3.5" orient="auto">
              <path d="M0,0 L7,3.5 L0,7 z" fill="var(--danger)" />
            </marker>
          </defs>
          {edges.map((edge) => {
            const active = state.selectedEdge?.nodeId === edge.to && state.selectedEdge?.port === edge.port;
            return (
              <g key={edge.id}>
                <path
                  d={edge.d}
                  className={`edge ${active ? 'active' : ''} ${edge.error ? 'bad' : ''}`}
                  markerEnd={edge.error ? 'url(#arrow-bad)' : active ? 'url(#arrow-active)' : 'url(#arrow)'}
                />
                <path
                  d={edge.d}
                  className="edge-hit"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onSelectEdge({ nodeId: edge.to, port: edge.port as 'left' | 'right' | 'in' });
                  }}
                >
                  <title>点击查看该步的实际输入与输出</title>
                </path>
                {edge.label && (
                  <text className="edge-label" x={edge.label.x} y={edge.label.y} textAnchor="middle">
                    {edge.port === 'left' ? '左' : '右'}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        {state.plan.nodes.map((node) => {
          const pos = state.layout[node.id] ?? { x: 120, y: 120 };
          const isSelected = state.selectedNode === node.id;
          const info = state.compiled.get(node.id);
          const isRoot = state.plan.rootId === node.id;
          return (
            <div
              key={node.id}
              ref={(el) => {
                cardRefs.current[node.id] = el;
              }}
              className={`card card-${node.kind} ${state.selectedNode === node.id ? 'selected' : ''} ${
                isRoot ? 'root' : ''
              } ${info?.error ? 'has-error' : ''} ${connectSource === node.id ? 'connecting' : ''}`}
              style={{ left: pos.x, top: pos.y, width: CARD_W }}
              onPointerDown={(e) => startDrag(e, node.id)}
              onClick={() => props.onSelect(node.id)}
            >
              <div className="card-head">
                <span className="card-kind">{nodeKindLabel[node.kind]}</span>
                <span className="card-id mono">{node.id}</span>
                {isRoot && <span className="root-badge">输出</span>}
              </div>
              <div className="card-title">{nodeTitle(node, state.tables)}</div>
              <div className="card-desc">{describeNode(node, state.compiled, state.tables)}</div>
              {info?.error && <div className="card-error">{info.error}</div>}
              {node.kind === 'join' && (
                <div className="card-row">
                  <span className="strategy-pill">{node.joinKind === 'left' ? '左外' : '内连'}</span>
                  <span className="strategy-pill alt">{node.strategy === 'hash' ? '右侧建桶哈希' : '逐行嵌套'}</span>
                  <span className="hint">{node.leftAlias || 'l'} / {node.rightAlias || 'r'}</span>
                </div>
              )}
              <div className="port-row">
                {PORT_ORDER.filter((p) => hasPort(node, p)).map((p) => (
                  <div key={p} className="port" data-port={p} title={`输入口：${p}`}>
                    <span className="port-dot" />
                    {p === 'in' ? '入' : p === 'left' ? '左' : '右'}
                  </div>
                ))}
                <button
                  className="port-out"
                  data-port="out"
                  title="从这里开始连线到下游输入口"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onStartConnect(node.id);
                  }}
                >
                  出
                </button>
              </div>
              {connectSource && connectSource !== node.id && (
                <div className="drop-zones">
                  {PORT_ORDER.filter((p) => hasPort(node, p)).map((p) => (
                    <button
                      key={p}
                      className="drop-zone"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onDropOnPort(node.id, p);
                      }}
                    >
                      接入{p === 'in' ? '' : p === 'left' ? '左侧' : '右侧'}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {state.plan.nodes.length === 0 && <div className="canvas-empty">从左侧工具箱添加卡片</div>}
      </div>
    </div>
  );
}
