import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePuzzle } from '../domain/puzzle';
import { cycleOrder } from '../domain/scoring';
import { summarizeAttempts } from '../domain/metrics';
import { openStore, contentId, attemptId, type Attempt, type Cycle, type TestBatch } from './store';
import { exportBackup, importBackup } from './backup';

const common = { Rating: '1500', RatingDeviation: '80', Popularity: '90', NbPlays: '150', Themes: 'middlegame short', GameUrl: 'https://lichess.org/yyznGmXs' };
const puzzles = [
  normalizePuzzle({ ...common, PuzzleId: 'train', FEN: 'q3k1nr/1pp1nQpp/3p4/1P2p3/4P3/B1PP1b2/B5PP/5K2 b k - 0 17', Moves: 'e8d7 a2e6 d7d8 f7f8' }, 'snapshot'),
  normalizePuzzle({ ...common, PuzzleId: 'testone', FEN: '1k1r4/pp3pp1/2p1p3/4b3/P3n1P1/8/KPP2PN1/3rBR1R b - - 2 31', Moves: 'b8c7 e1a5 b7b6 f1d1' }, 'snapshot'),
  normalizePuzzle({ ...common, PuzzleId: 'testtwo', FEN: '4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1', Moves: 'd7d5 e5d6' }, 'snapshot'),
];
function attempt(kind: 'cycles' | 'tests', sessionId: string, puzzleId: string): Attempt {
  return { version: 1, id: attemptId(kind, sessionId, puzzleId), sessionKind: kind, sessionId, puzzleId, moves: [], stage: 'solver', outcome: null, reason: null, failedPly: null, firstMoveTime: null, solveTime: 0, reviewTime: 0, checkpoint: {} };
}

test('backup restores pinned contents and both partial session kinds offline', async () => {
  const store = await openStore(`partial-${crypto.randomUUID()}`);
  const ids = await Promise.all(puzzles.map(contentId));
  await store.installPack({ version: 1, id: 'pack', catalogVersion: 'snapshot', hash: 'hash', puzzleIds: ids, metadata: {} }, puzzles);
  await store.saveSet({ version: 1, id: 'set', name: 'Set', puzzleIds: [ids[0]], recipe: {}, allocation: {}, seed: '1', catalogVersion: 'snapshot', policyVersion: '1', createdAt: 1, startedAt: null });
  const cycle: Cycle = { version: 1, id: 'cycle', setId: 'set', order: [ids[0]], cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, number: 1 };
  await store.createCycle(cycle);
  const cycleOwner = await store.claimSession('cycles', 'cycle', 'owner');
  const oldAttempt = attempt('cycles', 'cycle', ids[0]);
  const oldPresented = await store.presentPuzzle('cycles', 'cycle', 'owner', cycleOwner.revision, oldAttempt);
  const oldComplete = await store.commitAttempt('cycles', 'cycle', 'owner', oldPresented.session.revision, { ...oldAttempt, stage: 'failure', outcome: 'failure', reason: 'gave-up', failedPly: 0, solveTime: 2000 });
  await store.releaseSession('cycles', 'cycle', 'owner', oldComplete.revision);
  const nextCycle: Cycle = { ...cycle, id: 'cycle-two', number: 2 };
  await store.createCycle(nextCycle);
  const nextOwner = await store.claimSession('cycles', nextCycle.id, 'owner');
  await store.presentPuzzle('cycles', nextCycle.id, 'owner', nextOwner.revision, attempt('cycles', nextCycle.id, ids[0]));
  const batch: TestBatch = { version: 1, id: 'test', setId: 'set', order: ids.slice(1), cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, matchingPolicy: 'joint-v1', composition: {} };
  await store.createTest(batch);
  const testOwner = await store.claimSession('tests', 'test', 'owner');
  const first = attempt('tests', 'test', ids[1]);
  const presented = await store.presentPuzzle('tests', 'test', 'owner', testOwner.revision, first);
  const failed: Attempt = { ...first, stage: 'failure', outcome: 'failure', reason: 'gave-up', failedPly: 0, solveTime: 500 };
  const next = await store.commitAttempt('tests', 'test', 'owner', presented.session.revision, failed, true);
  await store.presentPuzzle('tests', 'test', 'owner', next.revision, attempt('tests', 'test', ids[2]));
  await store.savePreferences({ palette: 'blue' });
  const backup = await exportBackup(store);
  const destination = await openStore(`partial-target-${crypto.randomUUID()}`);
  await importBackup(destination, backup, true);
  const result = await destination.snapshot();
  assert.equal(result.contents.length, 3);
  assert.equal(result.cycles.find(item => item.id === 'cycle')?.status, 'complete');
  assert.equal(result.cycles.find(item => item.id === 'cycle-two')?.status, 'active');
  assert.equal(result.attempts.find(item => item.sessionId === 'cycle')?.solveTime, 2000);
  const restoredAttempt = result.attempts.find(item => item.sessionId === 'cycle')!;
  const restoredPuzzle = result.contents.find(item => item.id === restoredAttempt.puzzleId)!.puzzle;
  const history = summarizeAttempts([{ puzzle: restoredPuzzle, outcome: restoredAttempt.outcome, solveTime: restoredAttempt.solveTime, firstMoveTime: restoredAttempt.firstMoveTime, reviewTime: restoredAttempt.reviewTime }]);
  assert.equal(history.accuracy, 0);
  assert.equal(history.solveTime.total, 2000);
  assert.equal(result.tests[0].cursor, 1);
  assert.equal(result.attempts.find(item => item.puzzleId === ids[1])?.outcome, 'failure');
  assert.equal(result.attempts.find(item => item.puzzleId === ids[2])?.outcome, null);
  assert.equal(result.preferences[0].values.palette, 'blue');
  assert.equal(result.exposures.length, 3);
  store.close(); destination.close();
});

test('new cycles reshuffle the same membership and a partial cycle resumes in order', async () => {
  const name = `cycle-${crypto.randomUUID()}`;
  let store = await openStore(name);
  const ids = await Promise.all(puzzles.slice(0, 2).map(contentId));
  await store.installPack({ version: 1, id: 'pack', catalogVersion: 'snapshot', hash: 'hash', puzzleIds: ids, metadata: {} }, puzzles.slice(0, 2));
  await store.saveSet({ version: 1, id: 'set', name: 'Set', puzzleIds: ids, recipe: {}, allocation: {}, seed: '1', catalogVersion: 'snapshot', policyVersion: '1', createdAt: 1, startedAt: null });
  const first: Cycle = { version: 1, id: 'first', setId: 'set', order: ids, cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, number: 1 };
  await store.createCycle(first);
  let current = await store.claimSession('cycles', first.id, 'owner');
  for (const id of ids) {
    const initial = attempt('cycles', first.id, id);
    current = (await store.presentPuzzle('cycles', first.id, 'owner', current.revision, initial)).session;
    current = await store.commitAttempt('cycles', first.id, 'owner', current.revision, { ...initial, stage: 'failure', outcome: 'failure', reason: 'gave-up', failedPly: 0 }, true);
  }
  await store.releaseSession('cycles', first.id, 'owner', current.revision);
  const order = cycleOrder(ids, first.order);
  const second: Cycle = { ...first, id: 'second', order, number: 2 };
  await store.createCycle(second);
  current = await store.claimSession('cycles', second.id, 'owner');
  current = (await store.presentPuzzle('cycles', second.id, 'owner', current.revision, attempt('cycles', second.id, order[0]))).session;
  await store.releaseSession('cycles', second.id, 'owner', current.revision);
  store.close();
  store = await openStore(name);
  const saved = (await store.snapshot()).cycles.find(item => item.id === second.id)!;
  assert.deepEqual([...saved.order].sort(), [...first.order].sort());
  assert.notDeepEqual(saved.order, first.order);
  assert.deepEqual(saved.order, order);
  assert.equal(saved.cursor, 0);
  store.close();
});
