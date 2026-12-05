/**
 * Row-side provenance for the inspector. Given a joined row, resolve the exact
 * left/right base rows by stable id even after the consumer chain (project /
 * filter) drops the direct parent links.
 */

import { BaseRef, BagRow } from '../engine/schema';
import { ExecResult } from '../engine/executor';

export interface ResolvedSide {
  label: '左侧来源行' | '右侧来源行';
  row: BagRow | null;
  note: string;
  sourceTable?: string;
  sourceRid?: number;
}

/** Follow `up` links until the row that produced a join (has `parents`). */
export function findJoinOrigin(row: BagRow): BagRow | null {
  let cur: BagRow | undefined = row;
  const seen = new Set<number>();
  while (cur && !seen.has(cur.rid)) {
    seen.add(cur.rid);
    if (cur.parents) return cur;
    cur = cur.up;
  }
  return null;
}

/** Resolve the two sides of a result row for display. */
export function resolveSides(result: ExecResult, row: BagRow): ResolvedSide[] | null {
  const origin = findJoinOrigin(row);
  if (!origin || !origin.parents) return null;
  // A join input may itself be a project/filter output with no `base`; walk
  // down through `up` until we hit the original source row with a base ref.
  const sourceOf = (r: BagRow | null): BaseRef | null => {
    let cur = r;
    const seen = new Set<number>();
    while (cur && !seen.has(cur.rid)) {
      seen.add(cur.rid);
      if (cur.base) return cur.base;
      cur = cur.up ?? null;
    }
    return null;
  };
  const baseNote = (r: BagRow | null): { note: string; table?: string; rid?: number } => {
    if (!r) return { note: '' };
    const ref = sourceOf(r);
    if (ref) return { note: `来源表 ${ref.tableId} · 稳定行 #${ref.rid}`, table: ref.tableId, rid: ref.rid };
    return { note: r.producer ? `由卡片 ${r.producer} 产出` : '' };
  };
  const lb = baseNote(origin.parents.l);
  const rb = baseNote(origin.parents.r);
  return [
    {
      label: '左侧来源行',
      row: origin.parents.l,
      note: origin.parents.l ? lb.note : '（应有左行）',
      sourceTable: lb.table,
      sourceRid: lb.rid,
    },
    {
      label: '右侧来源行',
      row: origin.parents.r,
      note: origin.parents.r ? rb.note : '无匹配：左外连接补的一条 NULL 行，不是任何右表记录',
      sourceTable: rb.table,
      sourceRid: rb.rid,
    },
  ];
}

