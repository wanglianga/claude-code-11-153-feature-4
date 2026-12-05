/**
 * Inspector: two panels driven by selection.
 *  - Row lineage: a clicked output row expands to the exact left/right source
 *    rows (with their base-table ids), or a "no right match" pad note.
 *  - Edge probe: a clicked edge shows that step's real input/output samples and
 *    the operator's counters from the recorded run (billed run vs peek run).
 */

import { useMemo } from 'react';
import { ExecResult, PortSample, schemaForRow, traceRow, TraceNode, nodeMetricsOf } from '../engine/executor';
import { cellLabel } from '../engine/values';
import { BagRow } from '../engine/schema';
import { fmtInt, fmtMs } from './util';
import { AppState } from '../state/store';
import { resolveSides } from './provenance';

interface RowInspectorProps {
  result: ExecResult;
  rowIndex: number;
  row: BagRow;
}

export function RowInspector({ result, rowIndex, row }: RowInspectorProps) {
  const trace = useMemo(() => traceRow(result, row), [result, row]);
  const sides = useMemo(() => resolveSides(result, row), [result, row]);
  const schema = schemaForRow(result, row);
  return (
    <div className="panel">
      <h4>结果行 #{rowIndex + 1}</h4>
      <div className="kv-list">
        {schema.map((c, i) => (
          <div key={c.key} className="kv">
            <span className="kv-key">{c.name}</span>
            <span className={`kv-val ${row.values[i]?.t === 'null' ? 'cell-null' : ''}`}>{cellLabel(row.values[i] ?? { t: 'null' })}</span>
          </div>
        ))}
      </div>
      {sides && (
        <div className="side-cards">
          {sides.map((side) => (
            <div key={side.label} className={`side-card ${side.row ? '' : 'empty'}`}>
              <div className="side-label">{side.label}</div>
              {side.row ? (
                <>
                  <div className="side-note">{side.note}</div>
                  <div className="sample-row">
                    {side.row.values.map((v, i) => (
                      <span key={i} className={`sample-cell ${v.t === 'null' ? 'cell-null' : ''}`}>
                        {cellLabel(v)}
                      </span>
                    ))}
                  </div>
                </>
              ) : (
                <div className="side-note pad">无匹配：左连接补出的一条 NULL 行，不对应任何右表记录</div>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="hint">按行追溯：展开到产生它的两侧来源行（含来源表与稳定行 id）。</div>
      <TraceView node={trace} depth={0} />
    </div>
  );
}

function TraceView({ node, depth }: { node: TraceNode; depth: number }) {
  return (
    <div className={`trace depth-${Math.min(depth, 4)}`}>
      <div className="trace-label">
        {node.label}
        {node.note && <span className="trace-note">{node.note}</span>}
      </div>
      {node.values.length > 0 && (
        <div className="trace-values">
          {node.values.map((v) => (
            <span key={v.name} className={`trace-cell ${v.type === 'null' ? 'cell-null' : ''}`}>
              <span className="kv-key">{v.name}</span>
              {v.value}
            </span>
          ))}
        </div>
      )}
      {node.children.map((c) => (
        <TraceView key={c.id} node={c} depth={depth + 1} />
      ))}
    </div>
  );
}

interface EdgeInspectorProps {
  state: AppState;
  /** The run currently shown in the grid; defaults to full, else peek. */
  result?: ExecResult | null;
}

export function EdgeInspector({ state, result: shown }: EdgeInspectorProps) {
  const edge = state.selectedEdge;
  if (!edge) return <div className="panel empty-panel">点击一条连线查看该步的输入与输出</div>;
  const node = state.plan.nodes.find((n) => n.id === edge.nodeId);
  if (!node) return <div className="panel empty-panel">连线目标不存在</div>;
  // Follow the grid's current view so the edge panel describes what's on screen.
  const result = shown ?? state.full ?? state.peek;
  if (!result) return <div className="panel empty-panel">尚未执行</div>;
  const info = result.compiled.get(edge.nodeId);
  const nodeRun = result.nodes[edge.nodeId];
  const m = nodeMetricsOf(result, edge.nodeId);
  const input: PortSample | undefined = result.edgeInputs[edge.nodeId]?.[edge.port];
  const portLabel = edge.port === 'left' ? '左侧输入' : edge.port === 'right' ? '右侧输入' : '输入';
  const fromNodeId = (() => {
    if (node.kind === 'join') return edge.port === 'left' ? node.left : node.right;
    if (node.kind === 'filter' || node.kind === 'project') return node.input;
    return null;
  })();
  const inputSchema =
    edge.port === 'left'
      ? info?.inputSchemas.find((s) => s.port === 'left')?.schema
      : edge.port === 'right'
        ? info?.inputSchemas.find((s) => s.port === 'right')?.schema
        : info?.inputSchemas.find((s) => s.port === 'in')?.schema;

  return (
    <div className="panel">
      <h4>
        运算步骤 <span className="mono">{edge.nodeId}</span> · {portLabel}
      </h4>
      {nodeRun?.error && <div className="banner error">{nodeRun.error}</div>}
      <div className="stat-strip">
        <div className="stat">
          <span className="stat-label">该口拉入行</span>
          <span className="stat-value">{fmtInt(input?.pulled ?? 0)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">本卡产出</span>
          <span className="stat-value">{fmtInt(m?.rowsEmitted ?? 0)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">比较次数</span>
          <span className="stat-value">{fmtInt(m?.comparisons ?? 0)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">建桶 / 探测</span>
          <span className="stat-value">
            {fmtInt(m?.hashBuilds ?? 0)} / {fmtInt(m?.bucketProbes ?? 0)}
          </span>
        </div>
        <div className="stat">
          <span className="stat-label">首批产出</span>
          <span className="stat-value">{fmtMs(m?.firstOutMs ?? null)}</span>
        </div>
        <div className="stat">
          <span className="stat-label">峰值驻留</span>
          <span className="stat-value">{fmtInt(m?.residentPeak ?? 0)}</span>
        </div>
      </div>
      {m && (
        <div className="phase-strip">
          <div className="phase">
            <span className="stat-label">建桶完成</span>
            <span className="stat-value mono">{m.buckets > 0 ? `${fmtInt(m.buckets)} 桶` : '无预建'}</span>
            <span className="hint">{fmtMs(m.arrivalMs)} · 至此 {fmtInt(m.arrivalWork ?? 0)} 单位工作</span>
          </div>
          <div className="phase">
            <span className="stat-label">首批产出</span>
            <span className="stat-value mono">{fmtMs(m.firstOutMs)}</span>
            <span className="hint">此前累计 {fmtInt(m.firstOutWork ?? 0)} 单位工作</span>
          </div>
          <div className="phase">
            <span className="stat-label">驻留（当前）</span>
            <span className="stat-value mono">{fmtInt(m.residentNow)}</span>
            <span className="hint">{m.residentNow > 0 ? '建桶后仍持有引用（peek 未释放）' : '已释放'}</span>
          </div>
          <div className="phase">
            <span className="stat-label">右输入重扫</span>
            <span className="stat-value mono">{fmtInt(result.metrics.perNode[fromNodeId ?? '']?.rescans ?? 0)}</span>
          </div>
        </div>
      )}
      {(!result.complete || m?.stoppedEarly) && (
        <div className="banner warn">
          本次执行未跑完（peek 或触发嵌套扫描上限）；该卡在停止前已产出 {fmtInt(m?.rowsEmitted ?? 0)} 行，
          尚无匹配结果的卡也不例外，总量仍属未定。
        </div>
      )}
      <div className="split">
        <div>
          <h5>{portLabel} · 实际拉入样本（前 {input?.sample.length ?? 0} 条，共 {fmtInt(input?.pulled ?? 0)} 次拉入）</h5>
          <SampleList rows={input?.sample ?? []} schema={inputSchema ?? []} result={result} />
        </div>
        <div>
          <h5>该卡输出样本（前 {nodeRun?.rowsSample.length ?? 0} 条，共 {fmtInt(m?.rowsEmitted ?? 0)} 行）</h5>
          <SampleList rows={nodeRun?.rowsSample ?? []} schema={nodeRun?.schema ?? []} result={result} />
        </div>
      </div>
    </div>
  );
}

function SampleList({ rows, schema, result }: { rows: BagRow[]; schema: { key: string; name: string }[]; result: ExecResult }) {
  if (!rows.length) return <div className="hint">（本卡未从该口拉入任何行）</div>;
  return (
    <div className="sample-list">
      {rows.slice(0, 30).map((r, i) => {
        const real = schemaForRow(result, r);
        const useSchema = real.length ? real : schema;
        return (
          <div className="sample-row" key={`${r.rid}-${i}`}>
            {useSchema.map((c, ci) => (
              <span key={c.key} className={`sample-cell ${r.values[ci]?.t === 'null' ? 'cell-null' : ''}`} title={c.name}>
                {r.values[ci] ? cellLabel(r.values[ci]) : '—'}
              </span>
            ))}
          </div>
        );
      })}
      {rows.length > 30 && <div className="hint">仅展示前 30 条样本</div>}
    </div>
  );
}
