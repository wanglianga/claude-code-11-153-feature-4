/**
 * Base-table data panel. Tabs per table; each tab hosts the editable grid.
 * Editing values or copying rows changes data only: the current plan is
 * re-executed but never rewritten.
 */

import { useEffect, useState } from 'react';
import { AppState } from '../state/store';
import TableEditor from './TableEditor';
import { BaseTable, baseRelation } from '../engine/table';
import { cellLabel } from '../engine/values';

interface Props {
  state: AppState;
  onTable: (next: BaseTable) => void;
  onAddTable: () => void;
}

export default function DataPanel({ state, onTable, onAddTable }: Props) {
  const [active, setActive] = useState<string>(state.tables[0]?.id ?? '');
  useEffect(() => {
    // If the active table disappeared (e.g. a demo load replaced tables), fall
    // back to the first available table.
    if (!state.tables.some((t) => t.id === active)) setActive(state.tables[0]?.id ?? '');
  }, [state.tables, active]);
  const table = state.tables.find((t) => t.id === active) ?? state.tables[0];

  if (!table) {
    return (
      <div className="panel empty-panel">
        还没有基础表。
        <button onClick={onAddTable}>+ 新建表</button>
      </div>
    );
  }

  const relation = baseRelation(table);

  return (
    <div className="data-panel">
      <div className="tabs">
        {state.tables.map((t) => (
          <button key={t.id} className={`tab ${t.id === table.id ? 'active' : ''}`} onClick={() => setActive(t.id)}>
            {t.alias}
            <span className="tab-count">{t.rows.length}</span>
          </button>
        ))}
        <button className="tab ghost" onClick={onAddTable}>
          + 表
        </button>
      </div>
      <TableEditor table={table} onChange={onTable} />
      <div className="base-preview">
        <h4>该表当前来源行（按稳定 id）</h4>
        <div className="hint">
          结果面板里的“来源表#{'{'}id{'}'}”对应这里的行；复制行会生成新的 id，内容相同但身份不同。
        </div>
        <div className="sample-list">
          {relation.rows.slice(0, 12).map((r) => (
            <div key={r.rid} className="sample-row">
              <span className="rid-tag">#{r.rid}</span>
              {r.values.map((v, i) => (
                <span key={i} className={`sample-cell ${v.t === 'null' ? 'cell-null' : ''}`}>
                  {cellLabel(v)}
                </span>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
