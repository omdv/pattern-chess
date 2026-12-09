import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';

const source = { PuzzleId: '00sHx', FEN: 'q3k1nr/1pp1nQpp/3p4/1P2p3/4P3/B1PP1b2/B5PP/5K2 b k - 0 17', Moves: 'e8d7 a2e6 d7d8 f7f8', Rating: '1760', RatingDeviation: '80', Popularity: '83', NbPlays: '172', Themes: 'mate middlegame short', GameUrl: 'https://lichess.org/yyznGmXs/black#34' };

// This integration case exercises the component's actual one-second checkpoint.
async function until(predicate: () => boolean, timeout = 4000) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeout) throw new Error(`Timed out: ${document.body.textContent}`);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  }
}

test('training feedback survives a checkpoint overlapping a failure and resume', async () => {
  const dir = await mkdtemp(resolve('node_modules/.session-test-'));
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true });
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
  const root = createRoot(document.getElementById('root')!);
  let unmounted = false;
  try {
    const out = resolve(dir, 'session.mjs');
    await build({ stdin: { contents: "export { Session } from './src/features/Session.tsx'; export { default as Insights } from './src/features/Insights.tsx'; export { openStore, contentId } from './src/data/store.ts'; export { normalizePuzzle } from './src/domain/puzzle.ts'; export { summarizeAttempts } from './src/domain/metrics.ts';", resolveDir: process.cwd(), loader: 'ts' }, outfile: out, bundle: true, platform: 'node', format: 'esm', packages: 'external', define: { 'import.meta.env.BASE_URL': '\"/\"' }, plugins: [{ name: 'ignore-css', setup(plugin) { plugin.onResolve({ filter: /\.css$/ }, args => ({ path: args.path, namespace: 'empty-css' })); plugin.onLoad({ filter: /.*/, namespace: 'empty-css' }, () => ({ contents: '', loader: 'js' })); } }], logLevel: 'silent' });
    // The bundle path is generated per run so CSS can be removed without changing application imports.
    const { Session, Insights, openStore, contentId, normalizePuzzle, summarizeAttempts } = await import(pathToFileURL(out).href);
    const puzzle = normalizePuzzle(source, 'snapshot');
    const second = { ...puzzle, id: 'second', sourceVersion: 'snapshot-2' };
    const ids = await Promise.all([puzzle, second].map(contentId));
    const store = await openStore(`session-feedback-${crypto.randomUUID()}`);
    await store.installPack({ version: 1, id: 'pack', catalogVersion: 'snapshot', hash: 'hash', puzzleIds: ids, metadata: {} }, [puzzle, second]);
    await store.saveSet({ version: 1, id: 'set', name: 'Set', puzzleIds: ids, recipe: {}, allocation: {}, seed: '1', catalogVersion: 'snapshot', policyVersion: '1', createdAt: 1, startedAt: null });
    await store.createCycle({ version: 1, id: 'cycle', setId: 'set', order: ids, cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, number: 1 });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const original = store.commitAttempt.bind(store);
    let checkpointStarted = false;
    store.commitAttempt = async (...args: Parameters<typeof store.commitAttempt>) => {
      if (!checkpointStarted) { checkpointStarted = true; await gate; }
      return original(...args);
    };
    let exited = false;
    await act(async () => { root.render(React.createElement(Session, { store, kind: 'cycles', sessionId: 'cycle', setLabels: new Map([['set', 'Set (release 12345678)']]), onExit: () => { exited = true; }, onChange: async () => {} })); });
    await until(() => document.body.textContent?.includes('Cycle accuracy: -') === true);
    assert.match(document.querySelector('[aria-label="Played moves"]')!.textContent!, /No moves yet/);
    assert.equal(document.querySelector('[aria-label="Played moves"] tbody')!.textContent, '');
    assert.match(document.body.textContent!, /Puzzle rating: 1760/);
    assert.match(document.body.textContent!, /Set \(release 12345678\)/);
    assert.equal(document.querySelector('[role="timer"]')?.getAttribute('aria-label'), 'Solve time');
    assert.match(document.querySelector('[data-square="e8"]')!.getAttribute('aria-label')!, /last move/);
    assert.match(document.querySelector('[data-square="d7"]')!.getAttribute('aria-label')!, /last move/);
    assert.doesNotMatch(document.querySelector('[data-square="a2"]')!.getAttribute('aria-label')!, /last move/);
    await until(() => checkpointStarted);
    const giveUp = [...document.querySelectorAll('button')].find(button => button.textContent === 'Give up')!;
    assert.equal(giveUp.disabled, false);
    await act(async () => { giveUp.click(); release(); });
    await until(() => document.body.textContent?.includes('Cycle accuracy: 0%') === true);
    const finalSolveTime = document.querySelector('[role="timer"]')!.textContent;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1200)); });
    assert.equal(document.querySelector('[role="timer"]')!.textContent, finalSolveTime);
    assert.doesNotMatch(document.querySelector('[data-square="e8"]')!.getAttribute('aria-label')!, /last move/);
    const lineButtons = [...document.querySelectorAll<HTMLButtonElement>('.session-move-list button')];
    assert.equal(lineButtons.length, 4);
    assert.deepEqual([...document.querySelectorAll('.session-move-list th')].map(th => th.textContent), ['Your move', 'Opponent']);
    const firstRow = document.querySelectorAll<HTMLTableRowElement>('.session-move-list tbody tr')[0];
    assert.match(firstRow.cells[0].textContent!, /18\. Be6/);
    assert.match(firstRow.cells[1].textContent!, /18\.\.\. Kd8/);
    await act(async () => { lineButtons[1].click(); });
    assert.equal(document.querySelectorAll('.session-move-list button')[1].getAttribute('aria-pressed'), 'true');
    assert.match(document.querySelector('[data-square="e6"]')!.getAttribute('aria-label')!, /white bishop/);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Previous move')!.click(); });
    assert.match(document.querySelector('[data-square="a2"]')!.getAttribute('aria-label')!, /white bishop/);
    const snapshot = await store.snapshot();
    assert.equal(snapshot.attempts.length, 1);
    assert.equal(snapshot.attempts[0].outcome, 'failure');
    assert.equal(snapshot.attempts[0].reason, 'gave-up');
    assert.equal(snapshot.cycles[0].cursor, 0);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Replay')!.click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('.session-move-list button')!.click(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 750)); });
    assert.equal(document.querySelector('.session-move-list button')!.getAttribute('aria-pressed'), 'true');
    assert.match(document.body.textContent!, /Cycle accuracy: 0%/);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Next puzzle')!.click(); });
    await until(() => document.body.textContent?.includes('Puzzle 2 / 2') === true);
    let failCheckpoint = true;
    let failedCheckpointStarted = false;
    let releaseFailure!: () => void;
    const failureGate = new Promise<void>(resolve => { releaseFailure = resolve; });
    store.commitAttempt = async (...args: Parameters<typeof store.commitAttempt>) => {
      if (failCheckpoint) { failCheckpoint = false; failedCheckpointStarted = true; await failureGate; throw new Error('storage unavailable'); }
      return original(...args);
    };
    await until(() => failedCheckpointStarted);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Give up')!.click(); releaseFailure(); });
    await until(() => document.body.textContent?.includes('storage unavailable') === true);
    assert.equal([...document.querySelectorAll('button')].find(button => button.textContent === 'Give up')!.disabled, true);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Retry save')!.click(); });
    await until(() => !document.body.textContent?.includes('storage unavailable') && [...document.querySelectorAll('button')].some(button => button.textContent === 'Next puzzle' && !button.disabled));
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Pause & exit')!.click(); });
    await until(() => exited);
    let reportExited = false;
    await act(async () => { root.render(React.createElement(Session, { key: 'reopened', store, kind: 'cycles', sessionId: 'cycle', setLabels: new Map([['set', 'Set']]), onExit: () => { reportExited = true; }, onChange: async () => {} })); });
    await until(() => document.body.textContent?.includes('Set is complete') === true);
    assert.match(document.body.textContent!, /Success rate: 0%/);
    assert.doesNotMatch(document.body.textContent!, /solved cleanly|Total active solve time|Review time is recorded/);
    await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Puzzle 1: failed"]')!.click(); });
    await until(() => document.querySelector('.session-move-list') !== null);
    assert.match(document.querySelector('.session-move-list')!.textContent!, /18\. Be6\+/);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Results')!.click(); });
    await until(() => document.body.textContent?.includes('Set is complete') === true);
    const reopened = await store.snapshot();
    assert.equal(reopened.attempts.filter((attempt: { outcome: string }) => attempt.outcome === 'failure').length, 2);
    assert.equal(reopened.attempts.length, 2);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Done')!.click(); });
    await until(() => reportExited);
    await store.createCycle({ version: 1, id: 'cycle-2', setId: 'set', order: [...ids].reverse(), cursor: 0, status: 'active', createdAt: 2, completedAt: null, settings: {}, revision: 0, owner: null, number: 2 });
    let pausedSecond = false;
    const cycleProps = { store, kind: 'cycles', sessionId: 'cycle-2', settings: { animationMs: 0, showTimer: false }, onExit: () => { pausedSecond = true; }, onChange: async () => {} };
    await act(async () => { root.render(React.createElement(Session, { key: 'new-cycle', ...cycleProps })); });
    await until(() => document.body.textContent?.includes('Cycle accuracy: -') === true);
    assert.match(document.body.textContent!, /Set unavailable/);
    assert.equal(document.querySelector('[role="timer"]'), null);
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-square=\"a2\"]')!.click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-square=\"b1\"]')!.click(); });
    await until(() => document.body.textContent?.includes('Cycle accuracy: 0%') === true);
    const current = await store.snapshot();
    assert.equal(current.attempts.find((attempt: { sessionId: string }) => attempt.sessionId === 'cycle-2')?.reason, 'wrong-move');
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Next puzzle')!.click(); });
    await until(() => document.body.textContent?.includes('Puzzle 2 / 2') === true);
    assert.match(document.querySelector('[aria-label="Played moves"]')!.textContent!, /No moves yet/);
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-square=\"a2\"]')!.click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-square=\"e6\"]')!.click(); });
    await until(() => (document.querySelector('[data-square=\"e6\"]')?.getAttribute('aria-label') ?? '').includes('white bishop'));
    assert.match(document.querySelector('[aria-label="Played moves"]')!.textContent!, /18\. Be6\+18\.\.\. Kd8/);
    assert.doesNotMatch(document.querySelector('[aria-label="Played moves"]')!.textContent!, /Qf8/);
    assert.equal(document.querySelector('[aria-label="Played moves"] button'), null);
    await until(() => document.querySelector('[data-square="d8"]')?.getAttribute('aria-label')?.includes('last move') === true);
    assert.doesNotMatch(document.querySelector('[data-square="e8"]')!.getAttribute('aria-label')!, /last move/);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Pause & exit')!.click(); });
    await until(() => pausedSecond);
    await act(async () => { root.render(React.createElement(Session, { key: 'resumed-cycle', ...cycleProps })); });
    await until(() => document.querySelector('[aria-label="Played moves"]')?.textContent?.includes('Kd8') === true);
    assert.doesNotMatch(document.querySelector('[aria-label="Played moves"]')!.textContent!, /Qf8/);
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-square=\"f7\"]')!.click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-square=\"f8\"]')!.click(); });
    await until(() => document.body.textContent?.includes('Cycle accuracy: 50%') === true);
    assert.match(document.querySelector('[aria-label="Played moves"]')!.textContent!, /19\. Qf8#/);
    const final = await store.snapshot();
    assert.equal(final.attempts.filter((attempt: { sessionId: string; outcome: string }) => attempt.sessionId === 'cycle-2' && attempt.outcome === 'success').length, 1);
    const metrics = summarizeAttempts(final.attempts.filter((attempt: { sessionId: string }) => attempt.sessionId === 'cycle-2').map((attempt: { puzzleId: string }) => ({ ...attempt, puzzle: final.contents.find((content: { id: string }) => content.id === attempt.puzzleId)!.puzzle })));
    assert.equal(metrics.accuracy, 0.5);
    const history = final.attempts.filter((attempt: { sessionId: string }) => attempt.sessionId === 'cycle-2').map((attempt: { puzzleId: string }) => ({ ...attempt, puzzle: final.contents.find((content: { id: string }) => content.id === attempt.puzzleId)!.puzzle }));
    const rendered = renderToStaticMarkup(React.createElement(Insights, { cycles: [{ id: 'cycle-2', setId: 'set', number: 2, complete: false, attempts: history, puzzles: [puzzle, second] }], tests: [], selectedSetId: 'set', setNames: [{ id: 'set', name: 'Set' }] }));
    assert.match(rendered, /Solution time/);
    assert.match(rendered, /Failure/);
    assert.match(rendered, /Success/);
    assert.match(rendered, new RegExp(`${(history[0].solveTime / 1000).toFixed(1)} s`));
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Next puzzle')!.click(); });
    await until(() => document.querySelector('.cycle-results-grid') !== null);
    assert.match(document.body.textContent!, /Success rate: 50%/);
    assert.deepEqual([...document.querySelectorAll('.cycle-result')].map(button => button.getAttribute('aria-label')), ['Puzzle 1: failed', 'Puzzle 2: solved']);
    for (const label of ['Puzzle 1: failed', 'Puzzle 2: solved']) {
      await act(async () => { document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click(); });
      await until(() => document.querySelector('.session-move-list') !== null);
      assert.match(document.body.textContent!, label.includes('1:') ? /Review 1 \/ 2/ : /Review 2 \/ 2/);
      await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Results')!.click(); });
      await until(() => document.querySelector('.cycle-results-grid') !== null);
    }
    const afterReview = await store.snapshot();
    assert.deepEqual(afterReview.attempts.filter((attempt: { sessionId: string }) => attempt.sessionId === 'cycle-2').map((attempt: { outcome: string; solveTime: number }) => [attempt.outcome, attempt.solveTime]), final.attempts.filter((attempt: { sessionId: string }) => attempt.sessionId === 'cycle-2').map((attempt: { outcome: string; solveTime: number }) => [attempt.outcome, attempt.solveTime]));
    const contextStore = await openStore(`setup-context-${crypto.randomUUID()}`);
    const first = normalizePuzzle({ ...source, PuzzleId: 'first', FEN: '4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1', Moves: 'd7d5 e5d6' }, 'snapshot');
    const promotion = normalizePuzzle({ ...source, PuzzleId: 'promotion', FEN: '4k3/8/8/8/8/8/p7/4K3 b - - 0 1', Moves: 'a2a1q e1e2' }, 'snapshot');
    const unseen = normalizePuzzle({ ...source, PuzzleId: 'unseen', FEN: '1k1r4/pp3pp1/2p1p3/4b3/P3n1P1/8/KPP2PN1/3rBR1R b - - 2 31', Moves: 'b8c7 e1a5 b7b6 f1d1' }, 'snapshot');
    const refs = await Promise.all([first, promotion, unseen].map(contentId));
    await contextStore.installPack({ version: 1, id: 'context', catalogVersion: 'snapshot', hash: 'hash', puzzleIds: refs, metadata: {} }, [first, promotion, unseen]);
    await contextStore.saveSet({ version: 1, id: 'context-set', name: 'Context', puzzleIds: refs.slice(0, 2), recipe: {}, allocation: {}, seed: '1', catalogVersion: 'snapshot', policyVersion: '1', createdAt: 1, startedAt: null });
    await contextStore.createCycle({ version: 1, id: 'context-cycle', setId: 'context-set', order: refs.slice(0, 2), cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, number: 1 });
    let paused = false;
    const props = { store: contextStore, kind: 'cycles', sessionId: 'context-cycle', settings: { animationMs: 0 }, onExit: () => { paused = true; }, onChange: async () => {} };
    await act(async () => { root.render(React.createElement(Session, { ...props, key: 'context' })); });
    await until(() => document.querySelector('[data-square="d5"]')?.getAttribute('aria-label')?.includes('last move') === true);
    assert.match(document.querySelector('[data-square="d7"]')!.getAttribute('aria-label')!, /last move/);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Pause & exit')!.click(); });
    await until(() => paused);
    await act(async () => { root.render(React.createElement(Session, { ...props, key: 'context-resume' })); });
    await until(() => document.querySelector('[data-square="d5"]')?.getAttribute('aria-label')?.includes('last move') === true);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Give up')!.click(); });
    await until(() => document.body.textContent?.includes('recorded as a failure') === true);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Next puzzle')!.click(); });
    await until(() => document.querySelector('[data-square="a1"]')?.getAttribute('aria-label')?.includes('last move') === true);
    assert.match(document.querySelector('[data-square="a2"]')!.getAttribute('aria-label')!, /last move/);
    assert.doesNotMatch(document.querySelector('[data-square="d5"]')!.getAttribute('aria-label')!, /last move/);
    await contextStore.createTest({ version: 1, id: 'unseen-test', setId: 'context-set', order: [refs[2]], cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, matchingPolicy: 'joint-v1', composition: {} });
    await act(async () => { root.render(React.createElement(Session, { store: contextStore, kind: 'tests', sessionId: 'unseen-test', key: 'unseen', onExit: () => {}, onChange: async () => {} })); });
    await until(() => document.querySelector('[data-square="c7"]')?.getAttribute('aria-label')?.includes('last move') === true);
    assert.match(document.querySelector('[data-square="b8"]')!.getAttribute('aria-label')!, /last move/);
    assert.doesNotMatch(document.querySelector('[data-square="a5"]')!.getAttribute('aria-label')!, /last move/);
    assert.doesNotMatch(document.body.textContent!, /discoveredAttack|vsfFkG0s/);
    assert.match(document.querySelector('[aria-label="Played moves"]')!.textContent!, /No moves yet/);
    assert.doesNotMatch(document.querySelector('[aria-label="Played moves"]')!.textContent!, /Ba5/);
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-square="e1"]')!.click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-square="a5"]')!.click(); });
    await until(() => document.querySelector('[aria-label="Played moves"]')?.textContent?.includes('b6') === true);
    assert.match(document.querySelector('[aria-label="Played moves"]')!.textContent!, /Ba5\+.*b6/);
    assert.doesNotMatch(document.querySelector('[aria-label="Played moves"]')!.textContent!, /Rd1/);
    await until(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Give up' && !button.disabled));
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Give up')!.click(); });
    await until(() => [...document.querySelectorAll('button')].some(button => button.textContent === 'Next puzzle' && !button.disabled));
    assert.equal(document.querySelector('.session-move-list'), null);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Next puzzle')!.click(); });
    await until(() => document.body.textContent?.includes('Unseen test complete') === true);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent?.startsWith('Puzzle 1:'))!.click(); });
    await until(() => document.querySelector('.session-move-list') !== null);
    assert.match(document.querySelector('.session-move-list')!.textContent!, /Ba5/);
    const blackPromotion = normalizePuzzle({ ...source, PuzzleId: 'blackpromotion', FEN: '4k3/8/8/8/8/8/p7/4K3 w - - 0 1', Moves: 'e1f2 a2a1q' }, 'snapshot');
    const blackRef = await contentId(blackPromotion);
    await contextStore.installPack({ version: 1, id: 'black-pack', catalogVersion: 'snapshot', hash: 'black', puzzleIds: [blackRef], metadata: {} }, [blackPromotion]);
    await contextStore.saveSet({ version: 1, id: 'black-set', name: 'Black', puzzleIds: [blackRef], recipe: {}, allocation: {}, seed: '1', catalogVersion: 'snapshot', policyVersion: '1', createdAt: 1, startedAt: null });
    await contextStore.createCycle({ version: 1, id: 'black-cycle', setId: 'black-set', order: [blackRef], cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, number: 1 });
    await act(async () => { root.render(React.createElement(Session, { store: contextStore, kind: 'cycles', sessionId: 'black-cycle', key: 'black', onExit: () => {}, onChange: async () => {} })); });
    await until(() => document.body.textContent?.includes('Black to move') === true);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Give up')!.click(); });
    await until(() => document.querySelector('[aria-label="Saved solution"]') !== null);
    const blackMove = [...document.querySelectorAll<HTMLButtonElement>('.session-move-list button')][1];
    assert.match(blackMove.textContent!, /1\.\.\. a1=Q/);
    await act(async () => { blackMove.click(); });
    assert.match(document.querySelector('[data-square="a1"]')!.getAttribute('aria-label')!, /black queen/);
    const laterStore = await openStore(`later-review-${crypto.randomUUID()}`);
    const laterRef = await contentId(puzzle);
    await laterStore.installPack({ version: 1, id: 'later-pack', catalogVersion: 'snapshot', hash: 'later', puzzleIds: [laterRef], metadata: {} }, [puzzle]);
    await laterStore.saveSet({ version: 1, id: 'later-set', name: 'Later', puzzleIds: [laterRef], recipe: {}, allocation: {}, seed: '1', catalogVersion: 'snapshot', policyVersion: '1', createdAt: 1, startedAt: null });
    await laterStore.createCycle({ version: 1, id: 'later-cycle', setId: 'later-set', order: [laterRef], cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, number: 1 });
    await act(async () => { root.render(React.createElement(Session, { store: laterStore, kind: 'cycles', sessionId: 'later-cycle', key: 'later', settings: { animationMs: 0 }, onExit: () => {}, onChange: async () => {} })); });
    await until(() => document.querySelector('[data-square="e8"]')?.getAttribute('aria-label')?.includes('last move') === true);
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-square="a2"]')!.click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-square="e6"]')!.click(); });
    await until(() => document.querySelector('[data-square="d8"]')?.getAttribute('aria-label')?.includes('last move') === true);
    await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Give up')!.click(); });
    await until(() => document.querySelector('[aria-label="Saved solution"]') !== null);
    assert.equal(document.querySelectorAll('.session-move-list button')[2].getAttribute('aria-pressed'), 'true');
    assert.match(document.querySelector('[data-square="d8"]')!.getAttribute('aria-label')!, /black king/);
    await act(async () => { document.querySelector<HTMLButtonElement>('.session-move-list button')!.click(); });
    assert.match(document.querySelector('[data-square="d7"]')!.getAttribute('aria-label')!, /black king/);
    assert.equal((await laterStore.snapshot()).attempts[0].outcome, 'failure');
    const edgeStore = await openStore(`played-edges-${crypto.randomUUID()}`);
    const alternate = normalizePuzzle({ ...source, PuzzleId: 'alternate', FEN: 'k1K5/p1Q5/8/8/8/8/8/8 b - - 0 1', Moves: 'a7a6 c7b8' }, 'fixture');
    for (const [index, edge] of [blackPromotion, alternate].entries()) {
      const ref = await contentId(edge);
      await edgeStore.installPack({ version: 1, id: `edge-pack-${index}`, catalogVersion: 'fixture', hash: 'hash', puzzleIds: [ref], metadata: {} }, [edge]);
      await edgeStore.saveSet({ version: 1, id: `edge-set-${index}`, name: 'Edge', puzzleIds: [ref], recipe: {}, allocation: {}, seed: '1', catalogVersion: 'fixture', policyVersion: '1', createdAt: 1, startedAt: null });
      await edgeStore.createCycle({ version: 1, id: `edge-cycle-${index}`, setId: `edge-set-${index}`, order: [ref], cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, number: 1 });
      await act(async () => { root.render(React.createElement(Session, { key: `edge-${index}`, store: edgeStore, kind: 'cycles', sessionId: `edge-cycle-${index}`, settings: { animationMs: 0 }, onExit: () => {}, onChange: async () => {} })); });
      await until(() => document.querySelector('[aria-label="Played moves"]') !== null);
      if (index === 1) {
        const commit = edgeStore.commitAttempt.bind(edgeStore);
        let fail = true;
        edgeStore.commitAttempt = async (...args: Parameters<typeof edgeStore.commitAttempt>) => {
          const candidate = args[4];
          if (fail && candidate && typeof candidate === 'object' && 'moves' in candidate && Array.isArray(candidate.moves) && candidate.moves.length) { fail = false; throw new Error('edge save failed'); }
          return commit(...args);
        };
      }
      const [from, to] = index === 0 ? ['a2', 'a1'] : ['c7', 'b7'];
      await act(async () => { document.querySelector<HTMLButtonElement>(`[data-square="${from}"]`)!.click(); });
      await act(async () => { document.querySelector<HTMLButtonElement>(`[data-square="${to}"]`)!.click(); });
      if (index === 0) {
        await until(() => document.querySelector('[role="dialog"]') !== null);
        await act(async () => { document.querySelector<HTMLButtonElement>('.board-promotion-options button')!.click(); });
      }
      if (index === 1) {
        await until(() => document.body.textContent?.includes('edge save failed') === true);
        assert.match(document.querySelector('[aria-label="Played moves"]')!.textContent!, /No moves yet/);
        await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === 'Retry save')!.click(); });
      }
      await until(() => document.body.textContent?.includes('Solved') === true);
      const historyText = document.querySelector('[aria-label="Played moves"]')!.textContent!;
      if (index === 0) assert.match(historyText, /1\.\.\. a1=Q/);
      else { assert.match(historyText, /Qb7#/); assert.doesNotMatch(historyText, /Qb8/); }
    }
    await act(async () => { root.render(React.createElement('div')); });
    edgeStore.close();
    await act(async () => { root.render(React.createElement('div')); });
    laterStore.close();
    await act(async () => { root.unmount(); }); unmounted = true;
    contextStore.close();
    store.close();
  } finally {
    if (!unmounted) await act(async () => { root.unmount(); });
    dom.window.close();
    await rm(dir, { recursive: true, force: true });
  }
});
