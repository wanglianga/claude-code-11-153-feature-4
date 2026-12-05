/**
 * Join-order laboratory panel.
 *
 * One screen ties together the whole experiment: pick a scenario (or edit its
 * data), switch the searched plan family, flip between the original condition
 * graph / the hand-drawn tree / the planner's suggested tree, and inspect — at
 * every node — predicted rows against real rows, the enumeration work the
 * planner spent, the statistics it collected, and a bag-equivalence verdict
 * that ignores order but counts duplicates.
 */

import { useMemo, useState } from 'react';
import {
  allJoinScenarios,
  JoinScenario,
} from '../../engine/joinlab/scenarios';
import {
  ActualNode,
  ActualTree,
  NodeEstimate,
  PlanFamily,
  PlanResult,
  TreeEstimate,
  conditionLabel,
} from '../../engine/joinlab';
import { BaseTable } from '../../engine/table';
import { fmtInt, fmtMs } from '../util';
import TableEditor from '../TableEditor';
import { ConditionGraph, JoinTreeSvg } from './JoinLabGraphs';
import { useJoinLab } from './useJoinLab';

type GraphView = 'condition' | 'original' | 'suggested';

const FAMILY_NAME: Record<PlanFamily, string> = {
  'left-deep': '左深树族',
  bushy: '浓密树族',
};

function estimateMap(est: TreeEstimate | null): Map<string, NodeEstimate> {
  return new Map((est?.nodes ?? []).map((n) => [n.nodeId, n]));
}

function actualMap(act: ActualTree | null): Map<string, ActualNode> {
  return new Map((act?.nodes ?? []).map((n) => [n.nodeId, n]));
}

function deviation(predicted: number, actual: number): { diff: number; ratio: string; cls: string } {
  const diff = actual - predicted;
  const ratio = predicted === 0 ? (actual === 0 ? '1.00×' : '∞') : `${(actual / predicted).toFixed(2)}×`;
  return { diff, ratio, cls: diff === 0 ? 'dev-ok' : diff > 0 ? 'dev-high' : 'dev-low' };
}

export default function JoinLabPanel() {
  const { scenario, tables, family, setFamily, lab, loadScenario, updateTable, resetTables } = useJoinLab();
  const [view, setView] = useState<GraphView>('condition');
  const [editAlias, setEditAlias] = useState<string | null>(null);

  const estMap = useMemo(() => estimateMap(lab.selectedPlan?.estimate ?? null), [lab.selectedPlan]);
  const actMap = useMemo(() => actualMap(lab.suggestedActual), [lab.suggestedActual]);
  const origEstMap = useMemo(() => estimateMap(lab.originalEstimate), [lab.originalEstimate]);
  const origActMap = useMemo(() => actualMap(lab.originalActual), [lab.originalActual]);

  const editingTable = tables.find((t) => t.alias === editAlias) ?? null;
  const leafRows = useMemo(
    () => new Map(lab.stats ? tables.map((t) => [t.alias, lab.stats!.tableRowCounts.get(t.alias) ?? 0] as [string, number]) : []),
    [lab.stats, tables],
  );

  return (
    <div className="joinlab">
      <div className="jl-toolbar panel">
        <div className="jl-scenario-row">
          <label className="jl-field">
            实验场景
            <select value={scenario.id} onChange={(e) => loadScenario(e.target.value)}>
              {allJoinScenarios().map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
          </label>
          <label className="jl-field">
            搜索的计划族
            <select value={family} onChange={(e) => setFamily(e.target.value as PlanFamily)}>
              <option value="bushy">浓密树族（两侧都允许中间关系）</option>
              <option value="left-deep">左深树族（右子树只能是单表）</option>
            </select>
          </label>
          <button className="ghost" onClick={resetTables}>
            重置该场景数据
          </button>
        </div>
        <p className="jl-blurb">{scenario.blurb}</p>
        <ul className="jl-teaching">
          {scenario.teaching.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
        </ul>
        <div className="banner warn jl-caveat">
          代价模型只在“独立 + 均匀”假设下给预测；估价最低仅代表该模型下的预测最优，
          <strong>不等于所有物理实现（哈希/嵌套循环、索引、并行）都最快</strong>。估计是预测，不是实际行数。
        </div>
      </div>

      {!lab.valid && (
        <div className="panel">
          <h4>实验定义不合法，规划器拒绝运行</h4>
          <ul className="jl-error-list">
            {lab.validationErrors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      {lab.materializeError && <div className="banner error">{lab.materializeError}</div>}

      {lab.valid && (
        <>
          <div className="jl-view-tabs">
            <button className={view === 'condition' ? 'active' : ''} onClick={() => setView('condition')}>
              查询原图（等值条件图）
            </button>
            <button className={view === 'original' ? 'active' : ''} onClick={() => setView('original')}>
              学生原始树
            </button>
            <button className={view === 'suggested' ? 'active' : ''} onClick={() => setView('suggested')}>
              编排器建议树（{FAMILY_NAME[family]}）
            </button>
          </div>

          <div className="panel jl-graph-panel">
            {view === 'condition' && <ConditionGraph exp={{ ...scenario, tables }} />}
            {view === 'original' && (
              <JoinTreeSvg tree={scenario.originalTree} estimates={origEstMap} actuals={origActMap} leafRows={leafRows} />
            )}
            {view === 'suggested' && lab.selectedPlan && (
              <JoinTreeSvg tree={lab.selectedPlan.tree} estimates={estMap} actuals={actMap} leafRows={leafRows} />
            )}
            <div className="hint jl-legend">
              内部节点标注“估 X / 实 Y”；<span className="dev-high">红色</span>表示预测与真实行数不一致。叶子上的数字是该源表被扫描的行数（不免费）。
            </div>
          </div>

          <PlanningTrajectory selected={lab.selectedPlan} other={lab.otherPlan} sourceReads={lab.stats?.sourceReads ?? 0} />

          <StatsCollection scenario={scenario} tables={tables} lab={lab} />

          <NodeDeviation
            title="建议树：逐算子预测 vs 真实"
            estimate={lab.selectedPlan?.estimate ?? null}
            actual={lab.suggestedActual}
          />
          <NodeDeviation
            title="原始树：逐算子预测 vs 真实"
            estimate={lab.originalEstimate}
            actual={lab.originalActual}
          />

          <EquivalenceCard lab={lab} />

          <div className="panel jl-data-panel">
            <h4>改一列分布，观察估计如何偏离（查询条件不变）</h4>
            <div className="jl-table-tabs">
              {tables.map((t) => (
                <button
                  key={t.id}
                  className={`tab ${editAlias === t.alias ? 'active' : ''}`}
                  onClick={() => setEditAlias(editAlias === t.alias ? null : t.alias)}
                >
                  {t.alias}
                  <span className="tab-count">{t.rows.length}</span>
                </button>
              ))}
            </div>
            {editingTable ? (
              <TableEditor table={editingTable} onChange={updateTable} />
            ) : (
              <div className="hint">点上方表名展开内联编辑器；任何改动都会用同一等值条件重新采集统计、重新规划并重新物化。</div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function PlanningTrajectory({
  selected,
  other,
  sourceReads,
}: {
  selected: PlanResult | null;
  other: PlanResult | null;
  sourceReads: number;
}) {
  if (!selected || !other) return null;
  const row = (label: string, get: (p: PlanResult) => string | number) => (
    <tr>
      <td>{label}</td>
      <td className="mono">{get(selected)}</td>
      <td className="mono">{get(other)}</td>
    </tr>
  );
  return (
    <div className="panel">
      <h4>规划状态与拆分试验（准确标注所搜索的计划族）</h4>
      <table className="jl-metrics">
        <thead>
          <tr>
            <th></th>
            <th>{FAMILY_NAME[selected.family]}</th>
            <th>{FAMILY_NAME[other.family]}</th>
          </tr>
        </thead>
        <tbody>
          {row('子集状态数（含叶子）', (p) => fmtInt(p.totalStates))}
          {row('可达（存在无笛卡尔积计划）状态', (p) => fmtInt(p.reachableStates))}
          {row('拆分试验总数', (p) => fmtInt(p.totalTrials))}
          {row('其中可行（切口有等值条件）', (p) => fmtInt(p.admissibleTrials))}
          {row('被拒：中间笛卡尔积/无可行子计划', (p) => fmtInt(p.rejectedCartesian))}
          {row('规划耗时', (p) => fmtMs(p.elapsedMs))}
          {row('预测全树代价（各连接 in+in+out 求和）', (p) => fmtInt(p.estimate.totalCost))}
        </tbody>
      </table>
      <div className="jl-source-reads">
        源表扫描计账：读取全部基础表共 <strong className="mono">{fmtInt(sourceReads)}</strong> 行，单独计入工作量，
        不把读取源表当成免费。
      </div>
      <details className="jl-trials">
        <summary>查看拆分试验样本（最多保留 240 条；拒绝原因始终保留，总数见上表精确计数）</summary>
        <table className="jl-trial-table">
          <thead>
            <tr>
              <th>子集</th>
              <th>左</th>
              <th>右</th>
              <th>跨切口等值条件</th>
              <th>结论</th>
              <th>预测代价</th>
            </tr>
          </thead>
          <tbody>
            {selected.trials.map((t, i) => (
              <tr key={i} className={t.admissible ? '' : 'trial-rejected'}>
                <td className="mono">{t.subset}</td>
                <td className="mono">{t.left}</td>
                <td className="mono">{t.right}</td>
                <td>{t.crossing}</td>
                <td>{t.admissible ? '可行' : `拒绝：${t.reason}`}</td>
                <td className="mono">{t.estimatedCost === null ? '—' : fmtInt(t.estimatedCost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

function StatsCollection({
  scenario,
  tables,
  lab,
}: {
  scenario: JoinScenario;
  tables: BaseTable[];
  lab: ReturnType<typeof useJoinLab>['lab'];
}) {
  if (!lab.stats) return null;
  return (
    <div className="panel">
      <h4>统计采集（非 NULL 不同值数；NULL 不参与相等匹配）</h4>
      <table className="jl-metrics">
        <thead>
          <tr>
            <th>列</th>
            <th>表行数</th>
            <th>非 NULL 不同值</th>
            <th>NULL 行数</th>
          </tr>
        </thead>
        <tbody>
          {[...lab.stats.columnStats.values()].map((s) => (
            <tr key={`${s.ref.alias}.${s.ref.column}`}>
              <td className="mono">
                {s.ref.alias}.{s.ref.column}
              </td>
              <td className="mono">{fmtInt(s.rowCount)}</td>
              <td className="mono">{fmtInt(s.distinctNonNull)}</td>
              <td className="mono">{fmtInt(s.nullCount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="hint">当前 {tables.length} 张表，别名互异；等值条件 {scenario.conditions.length} 条，图连通。</div>
    </div>
  );
}

function NodeDeviation({
  title,
  estimate,
  actual,
}: {
  title: string;
  estimate: TreeEstimate | null;
  actual: ActualTree | null;
}) {
  if (!estimate) return null;
  const actMapLocal = actualMap(actual);
  return (
    <div className="panel">
      <h4>{title}</h4>
      <table className="jl-metrics jl-deviation">
        <thead>
          <tr>
            <th>节点</th>
            <th>应用的等值条件</th>
            <th>左入 估/实</th>
            <th>右入 估/实</th>
            <th>输出 估</th>
            <th>输出 实</th>
            <th>偏差(实−估)</th>
            <th>实/估</th>
            <th>零值规则</th>
          </tr>
        </thead>
        <tbody>
          {estimate.nodes.map((n) => {
            const real = actMapLocal.get(n.nodeId);
            const dev = deviation(n.outRows, real?.outRows ?? 0);
            return (
              <tr key={n.nodeId}>
                <td className="mono">{n.nodeId}</td>
                <td>{n.conditions.map(conditionLabel).join(' 且 ')}</td>
                <td className="mono">
                  {fmtInt(n.leftRows)} / {fmtInt(real?.leftRows ?? 0)}
                </td>
                <td className="mono">
                  {fmtInt(n.rightRows)} / {fmtInt(real?.rightRows ?? 0)}
                </td>
                <td className="mono">{fmtInt(n.outRows)}</td>
                <td className="mono">{fmtInt(real?.outRows ?? 0)}</td>
                <td className={`mono ${dev.cls}`}>
                  {real ? fmtInt(dev.diff) : '—'}
                </td>
                <td className={`mono ${dev.cls}`}>{real ? dev.ratio : '—'}</td>
                <td>{n.detail.forcedZero ? n.detail.zeroReason : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {actual && (
        <div className="jl-cost-line">
          真实全树代价（各连接 in+in+out 求和）：<strong className="mono">{fmtInt(actual.totalJoinCost)}</strong>
          ；预测：<strong className="mono">{fmtInt(estimate.totalCost)}</strong>
        </div>
      )}
    </div>
  );
}

function EquivalenceCard({ lab }: { lab: ReturnType<typeof useJoinLab>['lab'] }) {
  if (!lab.equivalence) return null;
  const eq = lab.equivalence;
  return (
    <div className="panel">
      <h4>原始树 vs 建议树：结果等价核对（袋语义）</h4>
      <div className={`equivalence-pill ${eq.equivalent ? 'ok' : 'bad'}`}>
        {eq.equivalent ? '✔ 两树结果等价' : '✘ 两树结果不等价'}
      </div>
      <div className="hint">{eq.note}</div>
      <table className="jl-metrics">
        <tbody>
          <tr>
            <td>原始树行数</td>
            <td className="mono">{fmtInt(eq.rowsA)}</td>
          </tr>
          <tr>
            <td>建议树行数</td>
            <td className="mono">{fmtInt(eq.rowsB)}</td>
          </tr>
          <tr>
            <td>按别名列规范化的值多重集</td>
            <td>{eq.firstValueDiff ? `不一致：${eq.firstValueDiff}` : '一致（忽略顺序）'}</td>
          </tr>
          <tr>
            <td>来源行身份多重集</td>
            <td>{eq.firstOriginDiff ? `不一致：${eq.firstOriginDiff}` : '一致（重复次数保留）'}</td>
          </tr>
          <tr>
            <td>主执行器独立交叉核对行数</td>
            <td className="mono">{fmtInt(lab.mainEngineRows ?? 0)}</td>
          </tr>
        </tbody>
      </table>
      <div className="hint">
        核对按别名列规范化并比较来源行身份的多重集：不会因输出顺序不同误报，也不会用“值集合相等”掩盖重复次数的变化。
      </div>
    </div>
  );
}
