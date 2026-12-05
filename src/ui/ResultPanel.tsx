/**
 * Result/lineage workspace. The grid may be switched between the complete run
 * and the peek run of the exact same plan. The header never fabricates totals:
 * an unfinished run reports 未定.
 */

import { useEffect, useRef, useState } from 'react';
import { AppState } from '../state/store';
import ResultGrid from './ResultGrid';
import { EdgeInspector, RowInspector } from './Inspector';
import { fmtInt, fmtMs } from './util';

interface Props {
  state: AppState;
  onSelectRow: (index: number | null) => void;
  onRunFull: () => void;
  onPreview: (limit: number) => void;
}

export default function ResultPanel({ state, onSelectRow, onRunFull, onPreview }: Props) {
  const [previewN, setPreviewN] = useState(20);
  const [showPeek, setShowPeek] = useState(false);
  // When no full run exists we can only show the peek. Otherwise let the
  // student flip between the complete run and the early-stop peek — same plan.
  const usePeek = state.full == null || showPeek;
  const result = usePeek ? state.peek : state.full;
  // Switching the visible run (full vs peek) makes a previously selected row
  // index refer to a different row, so drop the selection when that happens.
  const firstViewRender = useRef(true);
  useEffect(() => {
    if (firstViewRender.current) {
      firstViewRender.current = false;
      return;
    }
    if (state.selectedRow != null) onSelectRow(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPeek]);
  if (!result) return <div className="panel empty-panel">尚未执行计划</div>;

  // Guard against a stale selection index outliving its rows.
  const row =
    state.selectedRow != null && state.selectedRow < result.rows.length ? result.rows[state.selectedRow] : null;
  const complete = result.complete;
  // Incomplete runs never guess a total: even an empty peek is "未定" because
  // more rows may still be produced downstream of the stop point.
  const totalText = complete ? fmtInt(result.totalRows) : '未定';
  const truncated = result.rowsTruncated;

  return (
    <div className="result-panel">
      <div className="result-head">
        {!complete && <span className="partial-flag">显示的是部分结果：总量未知</span>}
        {state.full && (
          <div className="view-toggle">
            <button className={!showPeek ? 'active' : ''} onClick={() => setShowPeek(false)}>
              完整执行
            </button>
            <button className={showPeek ? 'active' : ''} onClick={() => setShowPeek(true)}>
              peek 前 {state.peekN} 行
            </button>
          </div>
        )}
        <div className="result-title">
          <h3>输出结果</h3>
          <span className={`status-pill ${complete ? 'ok' : 'pending'}`}>{complete ? '已跑完' : '未跑完（peek）'}</span>
        </div>
        <div className="result-stats">
          <div className="stat">
            <span className="stat-label">总行数</span>
            <span className={`stat-value ${complete ? '' : 'unknown'}`}>{totalText}</span>
          </div>
          <div className="stat">
            <span className="stat-label">已展示</span>
            <span className="stat-value">{fmtInt(result.rows.length)}</span>
          </div>
          <div className="stat">
            <span className="stat-label">比较</span>
            <span className="stat-value">{fmtInt(result.metrics.comparisons)}</span>
          </div>
          <div className="stat">
            <span className="stat-label">首批产出</span>
            <span className="stat-value">{fmtMs(result.metrics.firstOutMs)}</span>
          </div>
        </div>
        {state.full == null && (
          <div className="result-actions">
            <button onClick={onRunFull} className="run-full-btn" disabled={state.running}>
              {state.running ? '执行中…' : '完整执行'}
            </button>
            <span className="peek-input">
              只看前
              <input
                type="number"
                min={1}
                value={previewN}
                onChange={(e) => setPreviewN(Number(e.target.value))}
                onKeyDown={(e) => e.key === 'Enter' && onPreview(previewN)}
              />
              行
              <button className="mini" onClick={() => onPreview(previewN)}>
                预览
              </button>
            </span>
          </div>
        )}
      </div>

      {result.error && <div className="banner error">无法执行：{result.error}</div>}

      <ResultGrid
        schema={result.rootSchema}
        rows={result.rows}
        selectedRow={state.selectedRow}
        onSelectRow={(i) => onSelectRow(i)}
        height={430}
        totalHint={complete ? result.totalRowsEmitted : null}
        truncatedNote={
          truncated
            ? `结果太大：仅保留前 ${fmtInt(result.rows.length)} 行供浏览${complete ? `（共 ${fmtInt(result.totalRowsEmitted)} 行）` : ''}。`
            : !complete
              ? `本次只查看已产出的前 ${fmtInt(result.totalRowsEmitted)} 行（limit=${result.limit}）；未跑完前总量未定。`
              : null
        }
        emptyText={complete ? '查询结果为空（0 行）' : '尚未产出任何行'}
      />

      {row && state.selectedRow != null ? (
        <RowInspector result={result} rowIndex={state.selectedRow} row={row} />
      ) : (
        <EdgeInspector state={state} result={result} />
      )}
    </div>
  );
}
