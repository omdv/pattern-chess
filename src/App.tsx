import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Puzzle } from './domain/types';
import { cycleOrder } from './domain/scoring';
import { reminderDue } from './domain/reminders';
import { type PuzzleFilters, type SelectionResult, type Weight } from './domain/selection';
import { openStore, contentId, type PatternStore, type Snapshot, type TrainingSet, type Cycle, type TestBatch, type JsonObject, type SessionKind } from './data/store';
import { createCatalogSet as createCatalogTrainingSet } from './data/catalog-set';
import { Catalog, Builder, type Manifest, type Pack } from './features/Catalog';
import { SetCreator } from './features/SetCreator';
import Insights, { type InsightAttempt, type InsightCycle, type InsightTest } from './features/Insights';
import { INSIGHTS_SELECTION_META, selectInsightSet } from './features/insights-selection';
import { Session } from './features/Session';
import { Settings } from './features/Settings';
import { Board } from './ui/Board';
import { registerSW } from 'virtual:pwa-register';
import './features/sets.css';

const uid = () => crypto.randomUUID();
const empty: Snapshot = { contents: [], packs: [], sets: [], cycles: [], tests: [], attempts: [], exposures: [], preferences: [], meta: [] };
const object = (value: unknown): JsonObject => JSON.parse(JSON.stringify(value)) as JsonObject;
const text = (error: unknown) => error instanceof Error ? error.message : String(error);
function runSelectionWorker(message: { puzzles: Puzzle[]; options: unknown; kind?: 'unseen' }): Promise<SelectionResult> {
  const worker = new Worker(new URL('./data/selection-worker.ts', import.meta.url), { type: 'module' });
  return new Promise((resolve, reject) => {
    worker.onmessage = event => { worker.terminate(); if (event.data.error) reject(new Error(event.data.error)); else resolve(event.data.result as SelectionResult); };
    worker.onerror = event => { worker.terminate(); reject(new Error(event.message)); };
    worker.postMessage(message);
  });
}
const route = () => location.hash.slice(1) || 'sets';

function savedSetLabels(sets: TrainingSet[]): Map<string, string> {
  const labels = new Map<string, string>();
  const groups = new Map<string, TrainingSet[]>();
  for (const set of sets) groups.set(set.name, [...(groups.get(set.name) ?? []), set]);
  for (const [name, group] of groups) {
    if (group.length === 1) { labels.set(group[0].id, name); continue; }
    const versions = group.map(set => {
      const recipe = set.recipe as { prepared?: { version?: unknown } };
      return typeof recipe.prepared?.version === 'string' ? recipe.prepared.version : '';
    });
    const useVersions = versions.every(Boolean) && new Set(versions).size === group.length;
    const values = useVersions ? versions : group.map(set => set.id);
    let length = 8;
    const part = (value: string) => useVersions ? value.slice(0, length) : value.slice(-length);
    while (new Set(values.map(part)).size !== values.length) length++;
    group.forEach((set, i) => labels.set(set.id, `${name} (${useVersions ? 'release' : 'set'} ${part(values[i])})`));
  }
  return labels;
}

export default function App() {
  const [store, setStore] = useState<PatternStore | null>(null);
  const [data, setData] = useState<Snapshot>(empty);
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [page, setPage] = useState(route);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState<{ kind: SessionKind; id: string; puzzleId?: string } | null>(null);
  const [testSet, setTestSet] = useState('');
  const [testSize, setTestSize] = useState(10);
  const [testDraft, setTestDraft] = useState<{ setId: string; size: number; selection: SelectionResult; filters: PuzzleFilters } | null>(null);
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<Puzzle | null>(null);
  const [updateApp, setUpdateApp] = useState<(() => Promise<void>) | null>(null);
  const [insightsChoice, setInsightsChoice] = useState<string | null>(null);
  const [insightsSaveError, setInsightsSaveError] = useState('');
  const insightsWrites = useRef<Promise<void>>(Promise.resolve());
  const insightsWriteVersion = useRef(0);
  useEffect(() => {
    const update = registerSW({ onNeedRefresh: () => setUpdateApp(() => async () => { await update(true); }) });
  }, []);
  const refresh = useCallback(async () => { if (store) setData(await store.snapshot()); }, [store]);
  useEffect(() => {
    let disposed = false;
    let opened: PatternStore | undefined;
    openStore().then(async value => {
      opened = value;
      const snapshot = await value.snapshot();
      if (disposed) { value.close(); return; }
      setStore(value); setData(snapshot);
      const cached = snapshot.meta.find(item => item.id === 'catalog-manifest')?.values;
      if (cached && typeof cached.version === 'string' && Array.isArray(cached.packs)) setManifest(cached as unknown as Manifest);
      fetch(`${import.meta.env.BASE_URL}catalog/manifest.json`).then(response => {
        if (!response.ok) throw new Error('Catalog unavailable');
        return response.json() as Promise<Manifest>;
      }).then(async manifest => {
        if (!manifest.version || !Array.isArray(manifest.packs) || !manifest.policy) throw new Error('Invalid catalog manifest');
        if (!disposed) setManifest(manifest);
        await value.saveMeta('catalog-manifest', object(manifest));
      }).catch(() => { /* cached manifest and installed content remain available offline */ });
      if (navigator.storage?.persist) void navigator.storage.persist().catch(() => false);
    }).catch(e => setError(`Local storage could not be opened: ${text(e)}`));
    const changed = () => setPage(route());
    window.addEventListener('hashchange', changed);
    return () => { disposed = true; window.removeEventListener('hashchange', changed); opened?.close(); };
  }, []);
  const contents = useMemo(() => new Map(data.contents.map(item => [item.id, item.puzzle])), [data.contents]);
  const installed = useMemo(() => new Set(data.packs.filter(pack => pack.metadata.preparedPool !== true).flatMap(pack => pack.puzzleIds)), [data.packs]);
  const puzzles = useMemo(() => data.contents.filter(item => installed.has(item.id)).map(item => item.puzzle), [data.contents, installed]);
  const preferences = data.preferences[0]?.values ?? {};
  const setLabels = useMemo(() => savedSetLabels(data.sets), [data.sets]);
  const rememberedInsightSet = data.meta.find(item => item.id === INSIGHTS_SELECTION_META)?.values.setId;
  const selectedInsightSet = selectInsightSet(data.sets, data.cycles, insightsChoice ?? rememberedInsightSet);
  const saveInsightSelection = (id: string) => {
    if (!store) return;
    setInsightsChoice(id);
    setInsightsSaveError('');
    const version = ++insightsWriteVersion.current;
    insightsWrites.current = insightsWrites.current.then(async () => {
      try {
        await store.saveMeta(INSIGHTS_SELECTION_META, { setId: id });
        if (version === insightsWriteVersion.current) {
          setData(current => ({ ...current, meta: [...current.meta.filter(item => item.id !== INSIGHTS_SELECTION_META), { version: 1, id: INSIGHTS_SELECTION_META, values: { setId: id } }] }));
        }
      } catch {
        if (version === insightsWriteVersion.current) setInsightsSaveError('Could not remember this set. Your current selection is still available.');
      }
    });
  };
  useEffect(() => {
    const appearance = data.preferences[0]?.values.appearance;
    document.documentElement.dataset.theme = appearance === 'light' || appearance === 'dark' ? appearance : 'system';
    const configuredSize = data.preferences[0]?.values.testBatchSize;
    if (typeof configuredSize === 'number' && configuredSize > 0) setTestSize(configuredSize);
  }, [data.preferences]);
  const settings = {
    palette: preferences.palette === 'blue' ? 'blue' as const : 'brown' as const,
    pieceSet: preferences.pieceSet === 'merida' ? 'merida' as const : 'cburnett' as const,
    coordinates: preferences.coordinates !== false,
    animationMs: typeof preferences.animationMs === 'number' ? preferences.animationMs : 200,
    showTimer: preferences.showTimer !== false,
  };

  async function fetchPack(pack: Pack, directory: 'catalog' | 'prepared'): Promise<Puzzle[]> {
    if (!/^[a-f0-9]{64}\.json$/.test(pack.file) || pack.id !== pack.sha256 || pack.file !== `${pack.sha256}.json`) throw new Error('Invalid pack identity');
    const url = new URL(`${import.meta.env.BASE_URL}${directory}/${pack.file}`, location.origin).href;
    const worker = new Worker(new URL('./data/pack-worker.ts', import.meta.url), { type: 'module' });
    const received = await new Promise<Puzzle[]>((resolve, reject) => {
      worker.onmessage = event => { worker.terminate(); if (event.data.error) reject(new Error(event.data.error)); else resolve(event.data.data as Puzzle[]); };
      worker.onerror = event => { worker.terminate(); reject(new Error(event.message)); };
      worker.postMessage({ url, sha256: pack.sha256 });
    });
    if (received.length !== pack.count) throw new Error('Pack count does not match manifest');
    return received;
  }
  async function packRecord(pack: Pack, catalogVersion: string, received: Puzzle[], preparedPool = false) {
    const puzzleIds = await Promise.all(received.map(contentId));
    return { version: 1 as const, id: pack.id, catalogVersion, hash: pack.sha256, puzzleIds, metadata: object({ ...pack, ...(preparedPool ? { preparedPool: true } : {}) }) };
  }
  async function download(pack: Pack) {
    if (!store || !manifest) throw new Error('Storage or manifest unavailable');
    const received = await fetchPack(pack, 'catalog');
    await store.installPack(await packRecord(pack, manifest.version, received), received);
    await refresh();
  }
  async function createCatalogSet(minRating: number, maxRating: number, size: number) {
    if (!store || !manifest) throw new Error('Catalog unavailable. Connect to download its index.');
    await createCatalogTrainingSet(store, manifest, minRating, maxRating, size, pack => fetchPack(pack, 'catalog'), (puzzles, options) => runSelectionWorker({ puzzles, options }));
    await refresh();
  }
  async function saveSet(name: string, selection: SelectionResult, filters: PuzzleFilters, weights: Weight[] | undefined, seed: string) {
    if (!store || !selection.ok) throw new Error('Selection is not ready');
    const ids = await Promise.all(selection.puzzles.map(contentId));
    const allocation: Record<string, string> = {};
    for (const item of selection.allocations) allocation[await contentId(item.puzzle)] = item.bucket;
    const set: TrainingSet = { version: 1, id: uid(), name, puzzleIds: ids, recipe: object({ filters, weights: weights ?? null }), allocation, seed, catalogVersion: manifest?.version ?? selection.puzzles[0]?.sourceVersion ?? '', policyVersion: manifest?.policy.version ?? '1', createdAt: Date.now(), startedAt: null };
    await store.saveSet(set); await refresh(); location.hash = 'sets';
  }
  async function startCycle(set: TrainingSet) {
    if (!store) return;
    const previous = data.cycles.filter(cycle => cycle.setId === set.id).sort((a, b) => b.number - a.number);
    const active = previous.find(cycle => cycle.status === 'active');
    if (active) { setSession({ kind: 'cycles', id: active.id }); return; }
    const cycle: Cycle = { version: 1, id: uid(), setId: set.id, order: cycleOrder(set.puzzleIds, previous[0]?.order), cursor: 0, status: 'active', createdAt: Date.now(), completedAt: null, settings: object(settings), revision: 0, owner: null, number: (previous[0]?.number ?? 0) + 1 };
    await store.createCycle(cycle); await refresh(); setSession({ kind: 'cycles', id: cycle.id });
  }
  async function previewTest(set: TrainingSet) {
    setTestDraft(null);
    if (!Number.isSafeInteger(testSize) || testSize <= 0) throw new Error('Test size must be a positive whole number');
    if (!store) throw new Error('Storage unavailable');
    const saved = set.recipe as { filters?: PuzzleFilters; weights?: Weight[] | null; prepared?: { id: string; version: string; testPacks: Pack[] } };
    let snapshot = await store.snapshot();
    const allInstalled = new Set(snapshot.packs.flatMap(pack => pack.puzzleIds));
    let candidates = snapshot.contents.filter(item => allInstalled.has(item.id)).map(item => item.puzzle);
    if (saved.prepared) {
      if (!Array.isArray(saved.prepared.testPacks) || !saved.prepared.testPacks.length) throw new Error('Prepared test pool metadata is unavailable');
      const currentContents = new Set(snapshot.contents.map(item => item.id));
      const missing = saved.prepared.testPacks.filter(pack => {
        const local = snapshot.packs.find(item => item.id === pack.id && item.hash === pack.sha256);
        return !local || local.puzzleIds.length !== pack.count || local.puzzleIds.some(id => !currentContents.has(id));
      });
      const staged = await Promise.all(missing.map(async pack => {
        const received = await fetchPack(pack, 'prepared');
        return { pack: await packRecord(pack, set.catalogVersion, received, true), puzzles: received };
      }));
      if (staged.length) { await store.installPackGroup(staged); snapshot = await store.snapshot(); setData(snapshot); }
      const refs = new Set(saved.prepared.testPacks.flatMap(pack => {
        const local = snapshot.packs.find(item => item.id === pack.id && item.hash === pack.sha256);
        if (!local || local.puzzleIds.length !== pack.count) throw new Error('Prepared test pool is incomplete');
        return local.puzzleIds;
      }));
      candidates = snapshot.contents.filter(item => refs.has(item.id)).map(item => item.puzzle);
      if (candidates.length !== refs.size) throw new Error('Prepared test pool content is unavailable');
    }
    const currentContents = new Map(snapshot.contents.map(item => [item.id, item.puzzle]));
    const excluded = new Set([...snapshot.sets.flatMap(item => item.puzzleIds), ...snapshot.tests.filter(test => test.status === 'active').flatMap(test => test.order)]);
    const excludedPuzzles = [...excluded].flatMap(ref => currentContents.get(ref) ? [currentContents.get(ref)!] : []);
    const training = set.puzzleIds.map(ref => {
      const puzzle = currentContents.get(ref);
      if (!puzzle) throw new Error('A saved puzzle is unavailable');
      return { puzzle, theme: typeof set.allocation[ref] === 'string' ? set.allocation[ref] as string : undefined };
    });
    const filters = saved.filters ?? {};
    const selection = await runSelectionWorker({ kind: 'unseen', puzzles: candidates, options: { size: testSize, seed: uid(), filters, training, balanced: !!saved.weights, excludedIds: [...snapshot.exposures.flatMap(item => item.sourceIds), ...excludedPuzzles.map(p => p.id)], excludedPositionKeys: [...snapshot.exposures.map(item => item.positionKey), ...excludedPuzzles.map(p => p.positionKey)] } });
    if (!selection.ok) throw new Error(`Not enough fresh matching puzzles: ${selection.shortages.map(s => `${s.bucket}: ${s.assigned}/${s.requested}`).join('; ')}. Download more packs or choose a smaller batch.`);
    setTestDraft({ setId: set.id, size: testSize, selection, filters });
  }
  async function startTest() {
    if (!store || !testDraft || testDraft.setId !== testSet || testDraft.size !== testSize) throw new Error('Preview the current test selection first');
    const order = await Promise.all(testDraft.selection.puzzles.map(contentId));
    const test: TestBatch = { version: 1, id: uid(), setId: testDraft.setId, order, cursor: 0, status: 'active', createdAt: Date.now(), completedAt: null, settings: object(settings), revision: 0, owner: null, matchingPolicy: 'joint-v1', composition: object({ quotas: testDraft.selection.quotas, filters: testDraft.filters }) };
    await store.createTest(test); setTestDraft(null); await refresh(); setSession({ kind: 'tests', id: test.id });
  }
  async function finishSession(current: { kind: SessionKind; id: string }) {
    if (!store) return;
    try {
      const snapshot = await store.snapshot();
      if (current.kind === 'cycles') {
        const cycle = snapshot.cycles.find(item => item.id === current.id);
        const interval = Number(snapshot.preferences[0]?.values.reminderInterval ?? 0);
        if (cycle?.status === 'complete' && Number.isSafeInteger(interval) && interval > 0) {
          const key = `reminder:${cycle.setId}`;
          const saved = snapshot.meta.find(item => item.id === key)?.values;
          const completed = snapshot.cycles.filter(item => item.setId === cycle.setId && item.status === 'complete').length;
          const baseline = typeof saved?.baseline === 'number' ? saved.baseline : 0;
          const offered = typeof saved?.offered === 'number' ? saved.offered : 0;
          const due = reminderDue(completed, baseline, offered, interval);
          if (due !== null) {
            await store.saveMeta(key, { baseline, offered: due });
            setTestSet(cycle.setId);
            location.hash = 'sets';
            setNotice('Time for an unseen test? Choose a batch size below, or dismiss this reminder.');
          }
        }
      }
      setData(await store.snapshot());
    } catch (e) { setError(`Could not update progress: ${text(e)}`); }
  }
  async function savePreferences(values: JsonObject) {
    if (!store) return;
    const previous = Number(preferences.reminderInterval ?? 0);
    const next = Number(values.reminderInterval ?? 0);
    if (next !== previous) {
      for (const set of data.sets) {
        const baseline = data.cycles.filter(cycle => cycle.setId === set.id && cycle.status === 'complete').length;
        await store.saveMeta(`reminder:${set.id}`, { baseline, offered: 0 });
      }
    }
    await store.savePreferences(values);
    await refresh();
  }
  async function run(action: () => Promise<void>) {
    setError(''); setBusy(true);
    try { await action(); } catch (e) { setError(text(e)); } finally { setBusy(false); }
  }
  const insightAttempts = (kind: SessionKind, id: string): InsightAttempt[] => data.attempts.filter(a => a.sessionKind === kind && a.sessionId === id).flatMap(a => {
    const puzzle = contents.get(a.puzzleId);
    return puzzle ? [{ puzzle, outcome: a.outcome, solveTime: a.solveTime, firstMoveTime: a.firstMoveTime, reviewTime: a.reviewTime, failureReason: a.reason }] : [];
  });
  const cycles: InsightCycle[] = data.cycles.map(c => ({ id: c.id, setId: c.setId, number: c.number, createdAt: c.createdAt, complete: c.status === 'complete', attempts: insightAttempts('cycles', c.id), puzzles: c.order.flatMap(id => contents.get(id) ? [contents.get(id)!] : []) }));
  const tests: InsightTest[] = data.tests.map((t, i) => ({ id: t.id, setId: t.setId, number: i + 1, complete: t.status === 'complete', attempts: insightAttempts('tests', t.id), puzzles: t.status === 'complete' ? t.order.flatMap(id => contents.get(id) ? [contents.get(id)!] : []) : [], policy: t.matchingPolicy, recipe: JSON.stringify(t.composition) }));
  if (session && store) return <main className="app playing"><Session store={store} kind={session.kind} sessionId={session.id} setLabels={setLabels} initialReviewPuzzleId={session.puzzleId} onExit={() => { const current = session; setSession(null); void finishSession(current); }} onChange={refresh} settings={settings} /></main>;
  return <main className="app"><header className="header"><a href="#sets" className="brand">pattern<span>chess</span></a><nav className="nav" aria-label="Main navigation">{[['sets','My sets'],['catalog','Catalog'],['insights','Insights'],['settings','Settings']].map(([id,label]) => <a href={`#${id}`} key={id} aria-current={page === id ? 'page' : undefined}>{label}</a>)}</nav></header>
    {error && <div className="error" role="alert">{error} <button onClick={() => setError('')}>Dismiss</button></div>}
    {updateApp && <div className="panel" role="status">An update is ready. Save your progress before updating. <button className="button" onClick={() => void updateApp()}>Update app</button></div>}
    {notice && <div className="panel" role="status">{notice} <button onClick={() => setNotice('')}>Dismiss</button></div>}
    {!store && !error && <p>Opening local library…</p>}
    {store && page === 'sets' && <div className="layout sets-layout">
      <section className="panel sets-main">
        <header className="sets-heading"><h1>Training sets</h1><p>Practice a set, then repeat it in a new order.</p></header>
        <section className="saved-sets" aria-labelledby="saved-sets-heading">
        <h2 id="saved-sets-heading" className="sets-section-title">Your sets</h2>
        {data.sets.length === 0 && <p className="saved-empty">No sets yet. Create a training set below.</p>}
        {data.sets.length > 0 && <ul className="set-list">{data.sets.map(set => {
          const active = data.cycles.find(c => c.setId === set.id && c.status === 'active');
          const done = data.cycles.filter(c => c.setId === set.id && c.status === 'complete').length;
          return <li key={set.id}><div><strong>{setLabels.get(set.id)}</strong><small><span>{set.puzzleIds.length} puzzles</span><span>{done} completed cycles</span>{data.cycles.some(c => c.setId === set.id) && <button className="set-reset" disabled={busy} aria-label={`Reset progress for ${setLabels.get(set.id)}`} onClick={() => { if (window.confirm(`Reset progress for ${setLabels.get(set.id)}? All training cycles and results will be permanently deleted. Your puzzles and unseen-test history will remain. This cannot be undone without a backup.`)) void run(async () => { await store.resetSetProgress(set.id); await refresh(); }); }}>Reset progress</button>}<button className="set-reset" disabled={busy} aria-label={`Delete ${setLabels.get(set.id)}`} onClick={() => { if (window.confirm(`Delete ${setLabels.get(set.id)}? Its training cycles, results, and linked unseen-test results will be permanently deleted. Exposure history remains. This cannot be undone without a backup.`)) void run(async () => { await store.deleteSet(set.id); if (testSet === set.id) { setTestSet(''); setTestDraft(null); } await refresh(); }); }}>Delete</button></small></div><button className="button" disabled={busy} onClick={() => void run(() => startCycle(set))}>{active ? 'Resume' : done ? 'Next cycle' : 'Start cycle'}</button></li>;
        })}</ul>}
        </section>
        <SetCreator onCreate={createCatalogSet} />
        <div className="sets-custom"><span>Make your own</span><a className="button" href="#builder">Build a custom set</a><a className="button" href="#catalog">Download custom puzzles</a></div>
      </section>
      <aside className="panel sets-test"><h2>Unseen test</h2>{data.sets.length === 0 ? <p className="muted">Add a training set to preview an unseen test.</p> : <p className="muted">Try fresh puzzles matched to a set. Results are separate from training.</p>}<div className="stack">
        {data.sets.length > 0 && <>
        <label className="field">Training set<select value={testSet} onChange={e => { setTestSet(e.target.value); setTestDraft(null); }}><option value="">Select a set</option>{data.sets.map(set => <option value={set.id} key={set.id}>{setLabels.get(set.id)}</option>)}</select></label>
        <label className="field">Batch size<input type="number" min="1" value={testSize} onChange={e => { setTestSize(Number(e.target.value)); setTestDraft(null); }} /></label>
        <button className="button" disabled={busy || !testSet} onClick={() => void run(async () => { const set = data.sets.find(s => s.id === testSet); if (!set) throw new Error('Select a set'); await previewTest(set); })}>Preview unseen test</button>
        {testDraft && testDraft.setId === testSet && testDraft.size === testSize && <div>
          <h3>Matched batch</h3><p>{testDraft.size} fresh puzzles; policy joint-v1. Position details remain hidden until solving.</p>
          <ul>{testDraft.selection.quotas.filter(quota => quota.count > 0).map(quota => { const [rating, theme, length] = JSON.parse(quota.id) as [number, string, string]; return <li key={quota.id}>{rating}–{rating + 199} · {theme} · {length} solver moves: {quota.count}</li>; })}</ul>
          <details><summary>Actual theme coverage</summary><p>Tags can overlap; totals can exceed the batch size.</p><ul>{Object.entries(testDraft.selection.puzzles.reduce<Record<string, number>>((counts, puzzle) => { for (const theme of new Set(puzzle.themes)) counts[theme] = (counts[theme] ?? 0) + 1; return counts; }, {})).sort(([a], [b]) => a.localeCompare(b)).map(([theme, count]) => <li key={theme}>{theme}: {count}</li>)}</ul></details>
          <button className="button primary" disabled={busy} onClick={() => void run(startTest)}>Start unseen test</button>
        </div>}
        </>}
        {data.tests.filter(t => t.status === 'active').map(t => <button className="button" key={t.id} onClick={() => setSession({ kind: 'tests', id: t.id })}>Resume unseen test</button>)}
      </div></aside>
    </div>}
    {store && page === 'builder' && <section className="panel"><Builder puzzles={puzzles} onSave={saveSet} onInspect={async puzzle => { await store.expose(await contentId(puzzle), 'builder-preview'); await refresh(); setPreview(puzzle); }} />{preview && <section className="panel" aria-label="Puzzle preview"><h2>Puzzle {preview.id}</h2><p>This position is now recorded as seen and cannot be used in an unseen test.</p><div className="board-area"><Board fen={preview.startFen} disabled onMove={() => undefined} orientation={preview.startFen.split(' ')[1] === 'w' ? 'white' : 'black'} {...settings} /></div><button className="button" onClick={() => setPreview(null)}>Close preview</button></section>}</section>}
    {store && page === 'catalog' && <section className="panel"><Catalog manifest={manifest} installedIds={data.packs.map(p => p.id)} onDownload={download} /></section>}
    {store && page === 'insights' && <section className="panel"><Insights cycles={cycles} tests={tests} setNames={data.sets.map(set => ({ id: set.id, name: setLabels.get(set.id) ?? set.name }))} selectedSetId={selectedInsightSet} onSelectSet={saveInsightSelection} selectionError={insightsSaveError} onRetrySelection={() => { if (selectedInsightSet) saveInsightSelection(selectedInsightSet); }} onReviewPuzzle={(puzzle, cycleId) => setSession({ kind: 'cycles', id: cycleId, puzzleId: puzzle.id })} /></section>}
    {store && page === 'settings' && <section className="panel"><Settings store={store} preferences={preferences} onSave={savePreferences} onRestore={async () => { setInsightsChoice(null); await refresh(); }} /></section>}
  </main>;
}
