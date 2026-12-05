/**
 * Table editor: shows the base table's stable row ids, lets the user edit
 * cells in place, copy a row (fresh identity), add/delete rows, add columns.
 * Any change re-executes the current plan; it never rewrites the plan itself.
 */

import { useState } from 'react';
import { BaseTable, addBaseColumn, addBaseRow, copyBaseRow, deleteBaseRow, editBaseCell } from '../engine/table';
import { Cell, NULL_CELL, cellLabel, parseLiteral, ColType } from '../engine/values';

interface Props {
  table: BaseTable;
  onChange: (next: BaseTable) => void;
}

export default function TableEditor({ table, onChange }: Props) {
  const [editing, setEditing] = useState<{ rid: number; col: number } | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [newColName, setNewColName] = useState('');
  const [newColType, setNewColType] = useState<ColType>('int');

  const beginEdit = (rid: number, col: number, cell: Cell) => {
    setEditing({ rid, col });
    setDraft(cellLabel(cell));
    setError(null);
  };

  const commitEdit = () => {
    if (!editing) return;
    try {
      onChange(editBaseCell(table, editing.rid, editing.col, draft));
      setEditing(null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const addRow = () => {
    // New rows start fully NULL so the user assigns every value explicitly.
    onChange(addBaseRow(table, table.columns.map(() => NULL_CELL)));
  };

  const copyRow = (rid: number) => {
    onChange(copyBaseRow(table, rid));
  };

  const removeRow = (rid: number) => {
    onChange(deleteBaseRow(table, rid));
  };

  const addColumn = () => {
    try {
      onChange(addBaseColumn(table, newColName, newColType));
      setNewColName('');
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const previewCell = (raw: string, type: ColType): string => {
    const parsed = parseLiteral(raw, type);
    if (!parsed) return '无效值';
    return cellLabel(parsed);
  };

  return (
    <div className="table-editor">
      <div className="table-editor-head">
        <div>
          <h3>表 {table.alias}</h3>
          <div className="hint">
            {table.rows.length} 行 · 每行有稳定 id；内容相同的两行仍是两条记录
          </div>
        </div>
        <div className="row-actions">
          <button onClick={addRow}>+ 空行</button>
          <button className="ghost" onClick={() => onChange({ ...table, rows: [] })}>清空行</button>
        </div>
      </div>

      {error && <div className="banner error">{error}</div>}

      <div className="base-grid-wrap">
        <table className="base-grid">
          <thead>
            <tr>
              <th className="sticky-no">行 id</th>
              {table.columns.map((c) => (
                <th key={c.id}>
                  {c.name}
                  <span className={`type-pill type-${c.type}`}>{c.type}</span>
                </th>
              ))}
              <th className="sticky-ops">操作</th>
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row) => (
              <tr key={row.rid}>
                <td className="sticky-no mono">#{row.rid}</td>
                {table.columns.map((c, ci) => {
                  const cell = row.cells[ci] ?? NULL_CELL;
                  const isEditing = editing?.rid === row.rid && editing.col === ci;
                  return (
                    <td
                      key={c.id}
                      className={`${cellClassLocal(cell)} ${isEditing ? 'editing' : ''}`}
                      onClick={() => !isEditing && beginEdit(row.rid, ci, cell)}
                    >
                      {isEditing ? (
                        <input
                          autoFocus
                          value={draft}
                          spellCheck={false}
                          onChange={(e) => setDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitEdit();
                            if (e.key === 'Escape') setEditing(null);
                          }}
                          onBlur={commitEdit}
                          placeholder={`${c.type} 或 NULL`}
                        />
                      ) : (
                        <span title={`点击编辑（${c.type}）`}>{cellLabel(cell)}</span>
                      )}
                    </td>
                  );
                })}
                <td className="sticky-ops">
                  <button className="mini" onClick={() => copyRow(row.rid)} title="复制这一行（新的行 id）">
                    复制
                  </button>
                  <button className="mini danger" onClick={() => removeRow(row.rid)}>
                    删除
                  </button>
                </td>
              </tr>
            ))}
            {table.rows.length === 0 && (
              <tr>
                <td colSpan={table.columns.length + 2} className="grid-empty-row">
                  空表：添加行后再编辑
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {editing && (
        <div className="edit-preview">
          预览：<strong>{previewCell(draft, table.columns[editing.col].type)}</strong>
          <span className="hint">（整数按任意精度解析；空串/浮点/指数不算整数）</span>
        </div>
      )}

      <div className="add-col">
        <input value={newColName} onChange={(e) => setNewColName(e.target.value)} placeholder="新列名" spellCheck={false} />
        <select value={newColType} onChange={(e) => setNewColType(e.target.value as ColType)}>
          <option value="int">int</option>
          <option value="str">str</option>
          <option value="bool">bool</option>
        </select>
        <button onClick={addColumn} disabled={!newColName.trim()}>
          + 列（默认 NULL）
        </button>
      </div>
    </div>
  );
}

function cellClassLocal(cell: Cell): string {
  return cell.t === 'null' ? 'cell-null' : cell.t === 'int' ? 'cell-int' : cell.t === 'str' ? 'cell-str' : 'cell-bool';
}
