/**
 * Toolbox: add cards, load demos, save/open exercises, and the performance
 * comparison between the full run and the peek run of the same plan.
 */

import { useEffect, useState } from 'react';
import { PlanNode } from '../engine/plan';
import { AppState } from '../state/store';
import { allDemos, DemoBundle } from '../data/demos';
import { fmtInt, fmtMs } from './util';

export interface ToolboxProps {
  state: AppState;
  onAdd: (node: PlanNode) => void;
  onDemo: (b: DemoBundle) => void;
  onRunFull: () => void;
  onSave: (name: string) => void;
  onPeekN: (n: number) => void;
  exercises: Array<{ id: string; name: string; updatedAt: string }>;
  onOpenExercise: (id: string) => void;
  onDeleteExercise: (id: string) => void;
  onExport: () => void;
  onImport: (text: string) => void;
}

let seq = 0;
export function newId(prefix: string): string {
  seq += 1;
  return `${prefix}${seq}`;
}

export default function Toolbox(props: ToolboxProps) {
  const { state } = props;
  const [name, setName] = useState(state.exerciseName);
  const [importText, setImportText] = useState('');
  useEffect(() => {
    setName(state.exerciseName);
  }, [state.exerciseName]);

  const sourceNode = () => (state.tables[0] ? newId('src') : 'src');

  return (
    <div className="toolbox">
      <section>
        <h3>添加卡片</h3>
        <div className="tool-grid">
          <button
            onClick={() => {
              const table = state.tables[0];
              if (!table) return;
              props.onAdd({ id: sourceNode(), kind: 'source', tableId: table.id });
            }}
          >
            <span className="tool-icon">▭</span> 来源表
          </button>
          <button onClick={() => props.onAdd({ id: newId('flt'), kind: 'filter', input: null, predicate: { kind: 'lit', type: 'bool', raw: 'true' } })}>
            <span className="tool-icon">σ</span> 筛选
          </button>
          <button
            onClick={() =>
              props.onAdd({ id: newId('pj'), kind: 'project', input: null, columns: [] })
            }
          >
            <span className="tool-icon">π</span> 投影
          </button>
          <button
            onClick={() =>
              props.onAdd({
                id: newId('jn'),
                kind: 'join',
                left: null,
                right: null,
                joinKind: 'inner',
                strategy: 'hash',
                leftKeys: [],
                rightKeys: [],
                leftAlias: 'l',
                rightAlias: 'r',
              })
            }
          >
            <span className="tool-icon">⋈</span> 连接
          </button>
        </div>
        <div className="hint">
          添加后用卡片右侧的“出”按钮拉线到目标输入口；连线形成环或重复占用输出会被拒绝。
        </div>
      </section>

      <section>
        <h3>示例与练习</h3>
        <select className="demo-select" defaultValue="" onChange={(e) => {
          const demo = allDemos().find((d) => d.id === e.target.value);
          if (demo) props.onDemo(demo);
          e.target.value = '';
        }}>
          <option value="" disabled>
            载入示例…
          </option>
          {allDemos().map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}
            </option>
          ))}
        </select>
        <div className="save-row">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="练习名称" />
          <button onClick={() => props.onSave(name || '未命名练习')}>保存到本地</button>
        </div>
        <div className="save-row">
          <button className="ghost" onClick={props.onExport}>导出 JSON</button>
          <button
            className="ghost"
            onClick={() => {
              if (importText.trim()) props.onImport(importText);
              setImportText('');
            }}
          >
            导入 JSON
          </button>
        </div>
        <textarea
          className="import-box"
          placeholder="粘贴导出的练习 JSON"
          value={importText}
          onChange={(e) => setImportText(e.target.value)}
          rows={2}
        />
        <div className="exercise-list">
          <h4>本地练习（IndexedDB）</h4>
          {props.exercises.length === 0 && <div className="hint">暂无保存的练习</div>}
          {props.exercises.map((ex) => (
            <div key={ex.id} className="exercise-item">
              <button className="link" onClick={() => props.onOpenExercise(ex.id)}>
                {ex.name}
              </button>
              <span className="hint">{ex.updatedAt.slice(0, 16).replace('T', ' ')}</span>
              <button className="mini danger" onClick={() => props.onDeleteExercise(ex.id)}>
                删除
              </button>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h3>执行对比（计数来自本机执行器）</h3>
        <div className="run-controls">
          <button onClick={props.onRunFull} disabled={state.running}>
            {state.running ? '执行中…' : '完整执行'}
          </button>
          <label className="peek-input">
            peek 前
            <input
              type="number"
              min={1}
              value={state.peekN}
              onChange={(e) => props.onPeekN(Number(e.target.value))}
            />
            行
          </label>
        </div>
        <MetricsCompare state={state} />
        {state.message && <div className="banner info">{state.message}</div>}
        <div className="hint">
          超过 {600} 行的来源输入不会自动做完整执行，避免卡顿；用上面的“完整执行”明确地全跑，或先用“只看前 N 行”。
        </div>
      </section>
    </div>
  );
}

function MetricsCompare({ state }: { state: AppState }) {
  if (!state.peek) return null;
  const full = state.full;
  const peek = state.peek;
  const fullRows = full ? (full.complete ? fmtInt(full.totalRowsEmitted) : '未定') : '未执行';
  const peekStage = peek.complete ? '已跑完' : '未跑完（peek）';
  const row = (label: string, key: 'hashBuilds' | 'comparisons' | 'bucketProbes' | 'nullKeySkipped' | 'maxResident') => (
    <tr>
      <td>{label}</td>
      <td className="mono">{full ? fmtInt(full.metrics[key]) : '—'}</td>
      <td className="mono">{fmtInt(peek.metrics[key])}</td>
    </tr>
  );
  return (
    <div className="metrics-table">
      <table>
        <thead>
          <tr>
            <th></th>
            <th>完整执行</th>
            <th>peek 前 {state.peekN} 行</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>是否跑完</td>
            <td>{full ? (full.complete ? '是' : '否') : '未执行'}</td>
            <td>{peekStage}</td>
          </tr>
          <tr>
            <td>总行数</td>
            <td className="mono">{fullRows}</td>
            <td className="mono">{peek.complete ? fmtInt(peek.totalRowsEmitted) : '未定'}</td>
          </tr>
          {row('建桶', 'hashBuilds')}
          {row('比较', 'comparisons')}
          {row('桶探测', 'bucketProbes')}
          {row('NULL 键跳过', 'nullKeySkipped')}
          {row('峰值驻留', 'maxResident')}
          <tr>
            <td>最后输入到达（首批产出前）耗时</td>
            <td className="mono">{fmtMs(full?.nodes[state.plan.rootId ?? '']?.metrics.arrivalMs ?? null)}</td>
            <td className="mono">{fmtMs(peek.nodes[state.plan.rootId ?? '']?.metrics.arrivalMs ?? null)}</td>
          </tr>
          <tr>
            <td>首批产出耗时</td>
            <td className="mono">{fmtMs(full?.metrics.firstOutMs ?? null)}</td>
            <td className="mono">{fmtMs(peek.metrics.firstOutMs)}</td>
          </tr>
          <tr>
            <td>首批产出前工作量</td>
            <td className="mono">{full?.metrics.firstOutWork != null ? fmtInt(full.metrics.firstOutWork) : '—'}</td>
            <td className="mono">{peek.metrics.firstOutWork != null ? fmtInt(peek.metrics.firstOutWork) : '—'}</td>
          </tr>
          <tr>
            <td>执行耗时</td>
            <td className="mono">{fmtMs(full?.metrics.elapsedMs ?? null)}</td>
            <td className="mono">{fmtMs(peek.metrics.elapsedMs)}</td>
          </tr>
        </tbody>
      </table>
      {full && !full.complete && peek && (
        <div className="hint">完整执行未跑完时，总行数显示“未定”；peek 的计数只覆盖已拉取的部分。</div>
      )}
    </div>
  );
}
