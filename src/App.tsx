/**
 * Top-level workspace: left toolbox + card editor, center canvas + results/data,
 * right comparison + walk-through. Theme toggle, exercise persistence and demo
 * loading live here. All execution is local; no database answers are fetched.
 */

import { useEffect, useMemo, useState } from 'react';
import {
  AppState,
  getActions,
  getState,
  initStore,
  runFullNow,
  subscribe,
} from './state/store';
import {
  deleteExercise,
  exerciseFromJson,
  exerciseToJson,
  getExercise,
  getLastOpened,
  listExercises,
  saveExercise,
  setLastOpened,
  SavedExercise,
} from './state/db';
import { BaseTable, createBaseTable } from './engine/table';
import { PlanNode } from './engine/plan';
import Canvas from './ui/Canvas';
import Toolbox from './ui/Toolbox';
import CardEditor from './ui/CardEditor';
import DataPanel from './ui/DataPanel';
import ResultPanel from './ui/ResultPanel';
import Walkthrough from './ui/Walkthrough';
import JoinLabPanel from './ui/joinlab/JoinLabPanel';
import { fmtInt, fmtMs } from './ui/util';
import { nullKeyDemo } from './data/demos';

function useStore(): AppState {
  const [, setTick] = useState(0);
  useEffect(() => subscribe(() => setTick((t) => t + 1)), []);
  return getState();
}

function downloadJson(text: string, name: string) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name || 'exercise'}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function App() {
  const [booted, setBooted] = useState(false);
  useEffect(() => {
    initStore();
    setBooted(true);
  }, []);
  if (!booted) return <div className="boot">加载中…</div>;
  return <Shell />;
}

function Shell() {
  const state = useStore();
  const actions = getActions();
  const [dark, setDark] = useState(true);
  const [exercises, setExercises] = useState<SavedExercise[]>([]);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }, [dark]);

  useEffect(() => {
    let alive = true;
    const refreshExercises = async () => {
      const list = await listExercises();
      if (alive) setExercises(list);
    };
    const openById = async (id: string) => {
      const ex = await getExercise(id);
      if (!ex || !alive) return;
      actions.loadExercise(ex);
      await setLastOpened(id);
    };
    void refreshExercises().catch(() => {});
    void (async () => {
      const last = await getLastOpened();
      if (last) await openById(last);
    })().catch(() => {});
    // Mount-only convenience: reopen the most recent exercise.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => {
      alive = false;
    };
  }, []);

  const refreshExercises = async () => setExercises(await listExercises());
  const refreshOpen = async (id: string) => {
    const ex = await getExercise(id);
    if (ex) actions.loadExercise(ex);
    await setLastOpened(id);
  };

  const selectedNode = state.selectedNode ? state.plan.nodes.find((n) => n.id === state.selectedNode) ?? null : null;

  const addTable = () => {
    const next: BaseTable = createBaseTable(`t${state.tables.length + 1}`, [
      { name: 'id', type: 'int' },
      { name: 'payload', type: 'str' },
    ]);
    actions.addTable(next);
  };

  const save = async (name: string) => {
    const now = new Date().toISOString();
    const existing = exercises.find((e) => e.id === state.exerciseId);
    const ex: SavedExercise = {
      id: state.exerciseId || `ex-${Date.now()}`,
      name,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      tables: state.tables,
      plan: state.plan,
      layout: state.layout,
    };
    await saveExercise(ex);
    await setLastOpened(ex.id);
    actions.markSaved(ex.id, name);
    await refreshExercises();
    actions.setMessage(`已保存到 IndexedDB：${name}`);
  };

  const removeExercise = async (id: string) => {
    await deleteExercise(id);
    await refreshExercises();
    actions.setMessage('已删除练习');
  };

  const importJson = (text: string) => {
    try {
      const parsed = exerciseFromJson(text);
      if (!Array.isArray(parsed.tables) || !parsed.plan) throw new Error('缺少 tables 或 plan');
      actions.loadExercise({ ...parsed, id: '', name: parsed.name ?? '导入的练习' });
      actions.setMessage('已导入练习');
    } catch (e) {
      actions.setMessage(`导入失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const runFull = () => {
    // Yield one frame so the running banner paints before the synchronous local
    // execution starts; totals stay 未定 until the cursor actually finishes.
    actions.setRunning(true);
    setTimeout(() => {
      try {
        const res = runFullNow();
        actions.setMessage(
          res.error
            ? `执行失败：${res.error}`
            : res.complete
              ? `完整执行完成：${fmtInt(res.totalRowsEmitted)} 行，${fmtMs(res.metrics.elapsedMs)}`
              : '执行未跑完，总量未定',
        );
      } finally {
        actions.setRunning(false);
      }
    }, 40);
  };

  const exportJson = () =>
    downloadJson(
      exerciseToJson({
        id: state.exerciseId || 'draft',
        name: state.exerciseName,
        createdAt: '',
        updatedAt: new Date().toISOString(),
        tables: state.tables,
        plan: state.plan,
        layout: state.layout,
      }),
      state.exerciseName,
    );

  const headerHint = useMemo(() => {
    const root = state.plan.rootId ? state.compiled.get(state.plan.rootId) : null;
    return root?.schema.map((c) => c.name).join(' , ') ?? '';
  }, [state.compiled, state.plan.rootId]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">⋈</span>
          <div>
            <h1>关系运算编排台</h1>
            <div className="sub">袋语义 · 三值逻辑 · 行级追溯 · 全部本地执行</div>
          </div>
        </div>
        <div className="topbar-actions">
          <div className={`dirty-pill ${state.dirty ? 'dirty' : ''}`}>{state.dirty ? '未保存改动' : '已保存'}</div>
          <button className="ghost" onClick={() => setDark(!dark)}>
            {dark ? '☀ 浅色' : '☾ 深色'}
          </button>
          <button className="ghost" onClick={() => actions.replaceBundle(nullKeyDemo())}>
            重置为示例
          </button>
        </div>
      </header>

      {state.message && (
        <div className="message-bar">
          <span>{state.message}</span>
          <button className="mini" onClick={() => actions.setMessage(null)}>
            关闭
          </button>
        </div>
      )}

      <div className="layout">
        <aside className="left-pane">
          <Toolbox
            state={state}
            onAdd={(node: PlanNode) => actions.addNode(node)}
            onDemo={(b) => actions.replaceBundle(b)}
            onRunFull={runFull}
            onSave={save}
            onPeekN={(n) => actions.setPeekN(n)}
            exercises={exercises.map((e) => ({ id: e.id, name: e.name, updatedAt: e.updatedAt }))}
            onOpenExercise={refreshOpen}
            onDeleteExercise={removeExercise}
            onExport={exportJson}
            onImport={importJson}
          />
          {selectedNode ? (
            <CardEditor
              key={selectedNode.id}
              state={state}
              node={selectedNode}
              onRoot={() => actions.setRoot(selectedNode.id)}
              onRemove={() => actions.removeNode(selectedNode.id)}
              onUpdate={(node) => actions.updateNode(selectedNode.id, () => node)}
              onDisconnect={(port) => actions.disconnect(selectedNode.id, port)}
            />
          ) : (
            <div className="panel empty-panel">选择画布上的卡片来编辑</div>
          )}
        </aside>

        <main className="center-pane">
          <div className="section-head">
            <h2>运算计划</h2>
            <span className="hint">输出列：{headerHint || '（未设置）'}</span>
          </div>
          <Canvas
            state={state}
            onMove={(id, pos) => actions.moveCard(id, pos)}
            onSelect={(id) => actions.selectNode(id)}
            onSelectEdge={(edge) => actions.selectEdge(edge)}
            onStartConnect={(from) => actions.startConnect(from)}
            onDropOnPort={(target, port) => {
              if (state.connect) actions.tryConnect(state.connect.from, target, port);
            }}
            onCancelConnect={() => actions.cancelConnect()}
          />

          <div className="center-tabs">
            <button className={state.rightTab === 'result' ? 'active' : ''} onClick={() => actions.setRightTab('result')}>
              输出与追溯
            </button>
            <button className={state.rightTab === 'data' ? 'active' : ''} onClick={() => actions.setRightTab('data')}>
              表数据（编辑即重算）
            </button>
            <button className={state.rightTab === 'walk' ? 'active' : ''} onClick={() => actions.setRightTab('walk')}>
              课堂检查清单
            </button>
            <button className={state.rightTab === 'joinlab' ? 'active' : ''} onClick={() => actions.setRightTab('joinlab')}>
              内连接计划实验
            </button>
          </div>
          <div className="center-body">
            {state.rightTab === 'result' && (
              <ResultPanel state={state} onSelectRow={(i) => actions.selectRow(i)} onRunFull={runFull} onPreview={(n) => actions.preview(n)} />
            )}
            {state.rightTab === 'data' && (
              <DataPanel
                state={state}
                onTable={(next) => actions.setTables(state.tables.map((t) => (t.id === next.id ? next : t)))}
                onAddTable={addTable}
              />
            )}
            {state.rightTab === 'walk' && <Walkthrough onDemo={(b) => actions.replaceBundle(b)} />}
            {state.rightTab === 'joinlab' && <JoinLabPanel />}
          </div>
        </main>

        <aside className="right-pane">
          <section className="panel">
            <h4>完整执行 vs peek</h4>
            <p className="hint">
              两种查看都跑同一份计划。peek 拉够 N 行就停；未跑完前总行数是“未定”，计数只覆盖已发生的工作。
            </p>
            <div className="compare">
              <div>
                <div className="stat-label">完整执行总行数</div>
                <div className="stat-value big">
                  {state.full ? (state.full.complete ? fmtInt(state.full.totalRowsEmitted) : '未定') : '未执行'}
                </div>
              </div>
              <div>
                <div className="stat-label">peek 总行数</div>
                <div className="stat-value big">
                  {state.peek ? (state.peek.complete ? fmtInt(state.peek.totalRowsEmitted) : '未定') : '—'}
                </div>
              </div>
            </div>
            {!state.full && <button onClick={runFull}>现在完整执行</button>}
            {state.full?.error && <div className="banner error">{state.full.error}</div>}
          </section>
          <Walkthrough onDemo={(b) => actions.replaceBundle(b)} />
        </aside>
      </div>
    </div>
  );
}
