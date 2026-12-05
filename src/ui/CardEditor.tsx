/**
 * Per-card configuration panel. Edits change the card's operator meaning and
 * re-run the plan (table data is never touched here). Positions are not edited
 * from this panel: dragging on the canvas is the only layout control.
 */

import { useState } from 'react';
import { Expr } from '../engine/expr';
import { JoinKind, JoinStrategy, PlanNode, getInput } from '../engine/plan';
import { AppState } from '../state/store';
import { ExprEditor, wrapExpr } from './ExprEditor';
import TruthTable from './TruthTable';

interface Props {
  state: AppState;
  node: PlanNode;
  onRoot: () => void;
  onRemove: () => void;
  onUpdate: (next: PlanNode) => void;
  onDisconnect: (port: 'in' | 'left' | 'right') => void;
}

export default function CardEditor({ state, node, onRoot, onRemove, onUpdate, onDisconnect }: Props) {
  const info = state.compiled.get(node.id);
  const inputSchemaFor = (port: 'in' | 'left' | 'right') =>
    info?.inputSchemas.find((s) => s.port === port)?.schema ?? null;

  const [keyPick, setKeyPick] = useState<{ left: string; right: string }>({
    left: node.kind === 'join' ? node.leftKeys[0] ?? '' : '',
    right: node.kind === 'join' ? node.rightKeys[0] ?? '' : '',
  });
  const [pairError, setPairError] = useState<string | null>(null);

  if (node.kind === 'source') {
    return (
      <div className="card-editor">
        <div className="editor-head">
          <h3>来源表卡片 <span className="mono">{node.id}</span></h3>
          <div className="editor-actions">
            <button className="mini" onClick={onRoot}>
              设为输出
            </button>
            <button className="mini danger" onClick={onRemove}>
              删除
            </button>
          </div>
        </div>
        <label className="field">
          <span>绑定表</span>
          <select
            value={node.tableId}
            onChange={(e) => onUpdate({ ...node, tableId: e.target.value })}
          >
            {state.tables.map((t) => (
              <option key={t.id} value={t.id}>
                {t.alias}（{t.rows.length} 行）
              </option>
            ))}
          </select>
        </label>
        <div className="hint">
          每个来源行在结果中保留稳定行 id；在下方表数据面板里改值/复制行会触发重新执行，但不会改变计划结构。
        </div>
      </div>
    );
  }

  if (node.kind === 'filter') {
    const schema = inputSchemaFor('in') ?? [];
    const predicate = node.predicate;
    return (
      <div className="card-editor">
        <div className="editor-head">
          <h3>筛选 σ <span className="mono">{node.id}</span></h3>
          <div className="editor-actions">
            <button className="mini" onClick={onRoot}>设为输出</button>
            <button className="mini danger" onClick={onRemove}>删除</button>
          </div>
        </div>
        <InputLinks node={node} ports={['in']} onDisconnect={onDisconnect} />
        {!inputSchemaFor('in') && <div className="banner warn">先连接一个输入卡片</div>}
        <div className="field">
          <span>WHERE 谓词</span>
          {schema.length ? (
            <ExprEditor expr={predicate} schema={schema} onChange={(next) => onUpdate({ ...node, predicate: next })} />
          ) : (
            <div className="hint">等待输入 schema 后可编辑表达式</div>
          )}
        </div>
        <div className="field">
          <span>换成其他表达式形</span>
          <div className="chip-row">
            {(['cmp', 'and', 'or', 'not', 'isNull', 'col', 'lit'] as const).map((k) => (
              <button key={k} className="chip" onClick={() => onUpdate({ ...node, predicate: wrapExpr(predicate, k, schema) })}>
                {k}
              </button>
            ))}
          </div>
        </div>
        <TruthTable />
        {info?.error && <div className="banner error">{info.error}</div>}
      </div>
    );
  }

  if (node.kind === 'project') {
    const schema = inputSchemaFor('in') ?? [];
    const selected = node.columns;
    const toggle = (ref: string) => {
      const next = selected.includes(ref) ? selected.filter((r) => r !== ref) : [...selected, ref];
      onUpdate({ ...node, columns: next });
    };
    return (
      <div className="card-editor">
        <div className="editor-head">
          <h3>投影 π <span className="mono">{node.id}</span></h3>
          <div className="editor-actions">
            <button className="mini" onClick={onRoot}>设为输出</button>
            <button className="mini danger" onClick={onRemove}>删除</button>
          </div>
        </div>
        <InputLinks node={node} ports={['in']} onDisconnect={onDisconnect} />
        {!inputSchemaFor('in') && <div className="banner warn">先连接一个输入卡片</div>}
        <div className="hint">按列名保留整列；不消除重复——每一条输入行对应一条输出行（保袋）。</div>
        <div className="col-picker">
          {schema.map((c) => (
            <label key={c.key} className={`col-chip ${selected.includes(c.key) ? 'on' : ''}`}>
              <input type="checkbox" checked={selected.includes(c.key)} onChange={() => toggle(c.key)} />
              {c.name}
              <span className="type-pill">{c.type}</span>
            </label>
          ))}
          {schema.length === 0 && <div className="hint">等待输入 schema</div>}
        </div>
        {selected.length === 0 && schema.length > 0 && (
          <div className="hint">未选任何列时仍保留袋：每个输入行映射为一条空行，行数不变。</div>
        )}
        {info?.error && <div className="banner error">{info.error}</div>}
      </div>
    );
  }

  // Join card.
  const leftSchema = inputSchemaFor('left') ?? [];
  const rightSchema = inputSchemaFor('right') ?? [];
  const addPair = () => {
    if (!keyPick.left || !keyPick.right) {
      setPairError('请选择左右各一列');
      return;
    }
    setPairError(null);
    onUpdate({ ...node, leftKeys: [...node.leftKeys, keyPick.left], rightKeys: [...node.rightKeys, keyPick.right] });
  };
  const removePair = (i: number) => {
    onUpdate({
      ...node,
      leftKeys: node.leftKeys.filter((_, j) => j !== i),
      rightKeys: node.rightKeys.filter((_, j) => j !== i),
    });
  };
  const pairNames = node.leftKeys.map((l, i) => ({
    left: leftSchema.find((c) => c.key === l)?.name ?? l,
    right: rightSchema.find((c) => c.key === node.rightKeys[i])?.name ?? node.rightKeys[i],
    leftType: leftSchema.find((c) => c.key === l)?.type,
    rightType: rightSchema.find((c) => c.key === node.rightKeys[i])?.type,
  }));

  return (
    <div className="card-editor">
      <div className="editor-head">
        <h3>
          连接 ⋈ <span className="mono">{node.id}</span>
        </h3>
        <div className="editor-actions">
          <button className="mini" onClick={onRoot}>设为输出</button>
          <button className="mini danger" onClick={onRemove}>删除</button>
        </div>
      </div>
      <InputLinks node={node} ports={['left', 'right']} onDisconnect={onDisconnect} />
      {(leftSchema.length === 0 || rightSchema.length === 0) && <div className="banner warn">先连接左右两个输入卡片</div>}

      <div className="inline-fields">
        <label className="field">
          <span>类型</span>
          <select
            value={node.joinKind}
            onChange={(e) => onUpdate({ ...node, joinKind: e.target.value as JoinKind })}
          >
            <option value="inner">内连接（保留匹配行对）</option>
            <option value="left">左外连接（无匹配左行补一条 NULL）</option>
          </select>
        </label>
        <label className="field">
          <span>策略</span>
          <select
            value={node.strategy}
            onChange={(e) => onUpdate({ ...node, strategy: e.target.value as JoinStrategy })}
          >
            <option value="hash">右侧建桶哈希</option>
            <option value="nested">逐行嵌套扫描</option>
          </select>
        </label>
      </div>
      <div className="hint">
        哈希：先完整建桶再探测，比较少、驻留高、首批产出晚。嵌套：右侧反复重扫，可边扫边出，但重复扫描多。
        只有键相同才真正比较；NULL 键不进入普通相等匹配桶。
      </div>

      <div className="field">
        <span>连接键对（左右同名列必须带别名，输出为 {node.leftAlias || 'l'}.列 / {node.rightAlias || 'r'}.列）</span>
        {pairNames.length === 0 && <div className="hint">尚未设置连接键</div>}
        {pairNames.map((p, i) => (
          <div className="pair-row" key={`${p.left}-${p.right}-${i}`}>
            <span className="mono">
              {p.left} {p.leftType && <span className="type-pill">{p.leftType}</span>} = {p.right} {p.rightType && <span className="type-pill">{p.rightType}</span>}
            </span>
            {p.leftType && p.rightType && p.leftType !== p.rightType && <span className="expr-error">类型不同</span>}
            <button className="mini danger" onClick={() => removePair(i)}>
              ✕
            </button>
          </div>
        ))}
        <div className="pair-add">
          <select value={keyPick.left} onChange={(e) => setKeyPick({ ...keyPick, left: e.target.value })}>
            <option value="">左侧列</option>
            {leftSchema.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}（{c.type}）
              </option>
            ))}
          </select>
          <span>=</span>
          <select value={keyPick.right} onChange={(e) => setKeyPick({ ...keyPick, right: e.target.value })}>
            <option value="">右侧列</option>
            {rightSchema.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}（{c.type}）
              </option>
            ))}
          </select>
          <button onClick={addPair}>添加键对</button>
        </div>
        {pairError && <div className="expr-error">{pairError}</div>}
      </div>

      <div className="inline-fields">
        <label className="field">
          <span>左别名</span>
          <input value={node.leftAlias} spellCheck={false} onChange={(e) => onUpdate({ ...node, leftAlias: e.target.value })} />
        </label>
        <label className="field">
          <span>右别名</span>
          <input value={node.rightAlias} spellCheck={false} onChange={(e) => onUpdate({ ...node, rightAlias: e.target.value })} />
        </label>
      </div>

      {node.joinKind === 'left' && (
        <div className="hint">
          左连接只在某个左行<strong>完全没有匹配</strong>时才补一条右侧 NULL；若后续 WHERE 过滤掉匹配行，<strong>不会</strong>再补空。
        </div>
      )}
      {info?.error && <div className="banner error">{info.error}</div>}
    </div>
  );
}

function InputLinks({
  node,
  ports,
  onDisconnect,
}: {
  node: PlanNode;
  ports: Array<'in' | 'left' | 'right'>;
  onDisconnect: (port: 'in' | 'left' | 'right') => void;
}) {
  const src = (p: 'in' | 'left' | 'right') => getInput(node, p);
  return (
    <div className="input-links">
      {ports.map((p) => {
        const from = src(p);
        return (
          <span key={p} className="input-link">
            <span className="hint">{p === 'in' ? '输入' : p === 'left' ? '左侧' : '右侧'}：</span>
            {from ? (
              <>
                <span className="mono">{from}</span>
                <button className="mini danger" onClick={() => onDisconnect(p)} title="断开这条输入连线">
                  断开
                </button>
              </>
            ) : (
              <span className="hint">未连接</span>
            )}
          </span>
        );
      })}
    </div>
  );
}
