/**
 * True-value (three-valued) table shown beside the editor, so students can see
 * whether UNKNOWN survives an AND/OR rather than being quietly turned into
 * FALSE.
 */

import { TRUTH_TABLE } from '../data/demos';

const cellText = (v: string) => (v === 'UNKNOWN' ? 'U' : v === 'TRUE' ? 'T' : 'F');

export default function TruthTable() {
  return (
    <details className="truth-card" open>
      <summary>
        三值逻辑真值表 <span className="hint">（T=TRUE · F=FALSE · U=UNKNOWN）</span>
      </summary>
      <table className="truth-table">
        <thead>
          <tr>
            <th>a</th>
            <th>b</th>
            <th>a AND b</th>
            <th>a OR b</th>
            <th>NOT a</th>
          </tr>
        </thead>
        <tbody>
          {TRUTH_TABLE.map((r) => (
            <tr key={`${r.a}-${r.b}`} className={r.a === 'U' || r.b === 'U' ? 'unknown-row' : ''}>
              <td>{r.a}</td>
              <td>{r.b}</td>
              <td>{cellText(r.and)}</td>
              <td>{cellText(r.or)}</td>
              <td>{cellText(r.not)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="hint">
        WHERE 只保留 T。F AND U = F（结果为 FALSE），T AND U = U（结果为 UNKNOWN，被丢弃）；
        U 不会被一路当作 F 传播。
      </div>
    </details>
  );
}
