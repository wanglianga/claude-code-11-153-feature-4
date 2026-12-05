/**
 * Virtualized result grid. Handles tens of thousands of rows by rendering
 * only the visible window (supports retained samples and any foreign row count
 * metadata), with horizontal overflow for wide join outputs.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Cell, cellLabel } from '../engine/values';
import { BagRow, ColumnSpec } from '../engine/schema';

export const ROW_HEIGHT = 28;
export const OVERSCAN = 8;

export interface ResultGridProps {
  schema: ColumnSpec[];
  rows: BagRow[];
  /** Actual retained rows may exceed rows.length; show a placeholder tail. */
  totalHint?: number | null;
  height?: number;
  selectedRow: number | null;
  onSelectRow: (index: number) => void;
  /** Shown when rows are truncated by the root retention cap. */
  truncatedNote?: string | null;
  emptyText?: string;
  /** Whether cell values belong to base rows (editable) — unused here. */
}

export function cellClass(cell: Cell): string {
  return cell.t === 'null' ? 'cell-null' : cell.t === 'int' ? 'cell-int' : cell.t === 'str' ? 'cell-str' : 'cell-bool';
}

export default function ResultGrid(props: ResultGridProps) {
  const { schema, rows, totalHint, height = 360, selectedRow, onSelectRow, truncatedNote } = props;
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(height);
  const scrollRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setViewportH(el.clientHeight || height);
    const observer = new ResizeObserver(() => setViewportH(el.clientHeight || height));
    observer.observe(el);
    return () => observer.disconnect();
  }, [height]);

  // When the backing rows change (new run), reset scroll to the top so the
  // selection index and the visible window stay aligned.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = 0;
      setScrollTop(0);
    }
  }, [rows]);

  const count = rows.length;
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visible = Math.ceil(viewportH / ROW_HEIGHT) + OVERSCAN * 2;
  const last = Math.min(count, first + visible);

  const slice = useMemo(() => rows.slice(first, last), [rows, first, last]);

  const headerCells = useMemo(
    () => [
      { key: '__rowno', name: '#', type: 'int' as const },
      ...schema.map((c) => ({ key: c.key, name: c.name, type: c.type })),
    ],
    [schema],
  );

  return (
    <div className="grid-wrap">
      <div className="grid-head" role="row">
        {headerCells.map((c) => (
          <div key={c.key} className={`grid-cell head ${c.key === '__rowno' ? 'head-no' : ''}`} title={c.name}>
            {c.name}
            {c.key !== '__rowno' && <span className="type-pill">{c.type}</span>}
          </div>
        ))}
      </div>
      <div
        className="grid-scroll"
        ref={scrollRef}
        style={{ height }}
        onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
      >
        {count === 0 ? (
          <div className="grid-empty">{props.emptyText ?? '无输出行'}</div>
        ) : (
          <div style={{ height: count * ROW_HEIGHT, position: 'relative' }}>
            {slice.map((row, i) => {
              const index = first + i;
              return (
                <div
                  key={`${row.rid}-${index}`}
                  className={`grid-row ${selectedRow === index ? 'selected' : ''}`}
                  style={{ top: index * ROW_HEIGHT, position: 'absolute', left: 0, right: 0 }}
                  onClick={() => onSelectRow(index)}
                  role="row"
                >
                  <div className="grid-cell rowno">{index + 1}</div>
                  {schema.map((c, ci) => {
                    const cell = row.values[ci];
                    return (
                      <div key={c.key} className={`grid-cell ${cellClass(cell ?? { t: 'null' })}`} title={cell ? cellLabel(cell) : ''}>
                        {cell ? cellLabel(cell) : '—'}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {truncatedNote && <div className="grid-note">{truncatedNote}</div>}
      {totalHint != null && totalHint > count && !truncatedNote && (
        <div className="grid-note">仅保留前 {count} 行供浏览（共 {totalHint} 行）。</div>
      )}
    </div>
  );
}
