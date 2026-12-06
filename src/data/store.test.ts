import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePuzzle } from '../domain/puzzle';
import { openStore, contentId, attemptId, ConflictError, type Attempt, type Cycle, type TestBatch, type TrainingSet } from './store';
import { exportBackup, importBackup } from './backup';

const puzzle = normalizePuzzle({ PuzzleId: '00sHx', FEN: 'q3k1nr/1pp1nQpp/3p4/1P2p3/4P3/B1PP1b2/B5PP/5K2 b k - 0 17', Moves: 'e8d7 a2e6 d7d8 f7f8', Rating: '1760', RatingDeviation: '80', Popularity: '83', NbPlays: '172', Themes: 'mate mateIn2 middlegame short', GameUrl: 'https://lichess.org/yyznGmXs/black#34' }, 'snapshot');
const testPuzzle = normalizePuzzle({ PuzzleId: '00sO1', FEN: '1k1r4/pp3pp1/2p1p3/4b3/P3n1P1/8/KPP2PN1/3rBR1R b - - 2 31', Moves: 'b8c7 e1a5 b7b6 f1d1', Rating: '998', RatingDeviation: '85', Popularity: '94', NbPlays: '293', Themes: 'advantage middlegame short', GameUrl: 'https://lichess.org/vsfFkG0s/black#62' }, 'snapshot');
const secondTestPuzzle = normalizePuzzle({ PuzzleId: 'enpassant', FEN: '4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1', Moves: 'd7d5 e5d6', Rating: '1500', RatingDeviation: '80', Popularity: '90', NbPlays: '150', Themes: 'middlegame short', GameUrl: 'https://lichess.org/yyznGmXs' }, 'snapshot');

function initialAttempt(kind: 'cycles' | 'tests', sessionId: string, puzzleId: string): Attempt {
  return { version: 1, id: attemptId(kind, sessionId, puzzleId), sessionKind: kind, sessionId, puzzleId, moves: [], stage: 'solver', outcome: null, reason: null, failedPly: null, firstMoveTime: null, solveTime: 0, reviewTime: 0, checkpoint: {} };
}

async function prepared() {
  const store = await openStore(`test-${crypto.randomUUID()}`);
  const id = await contentId(puzzle);
  await store.installPack({ version: 1, id: 'pack', catalogVersion: 'snapshot', hash: 'hash', puzzleIds: [id], metadata: {} }, [puzzle]);
  const set: TrainingSet = { version: 1, id: 'set', name: 'Set', puzzleIds: [id], recipe: {}, allocation: {}, seed: '1', catalogVersion: 'snapshot', policyVersion: '1', createdAt: 1, startedAt: null };
  await store.saveSet(set);
  const cycle: Cycle = { version: 1, id: 'cycle', setId: set.id, order: [id], cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, number: 1 };
  await store.createCycle(cycle);
  return { store, id };
}

test('reset clears only set training history and retains seen positions and tests', async () => {
  const { store, id } = await prepared();
  const set = (await store.snapshot()).sets[0];
  await store.saveSet({ ...set, id: 'other-set', name: 'Other', startedAt: null });
  await store.createCycle({ version: 1, id: 'other-cycle', setId: 'other-set', order: [id], cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, number: 1 });
  const first = await store.claimSession('cycles', 'cycle', 'owner');
  const attempt: Attempt = { version: 1, id: attemptId('cycles', 'cycle', id), sessionKind: 'cycles', sessionId: 'cycle', puzzleId: id, moves: [], stage: 'solver', outcome: null, reason: null, failedPly: null, firstMoveTime: null, solveTime: 0, reviewTime: 0, checkpoint: {} };
  const presented = await store.presentPuzzle('cycles', 'cycle', 'owner', first.revision, attempt);
  const failed: Attempt = { ...attempt, moves: ['a2b1'], stage: 'failure', outcome: 'failure', reason: 'wrong-move', failedPly: 0, solveTime: 10, firstMoveTime: 10 };
  await store.commitAttempt('cycles', 'cycle', 'owner', presented.session.revision, failed);
  const cycle: Cycle = { version: 1, id: 'cycle-2', setId: 'set', order: [id], cursor: 0, status: 'active', createdAt: 2, completedAt: null, settings: {}, revision: 0, owner: null, number: 2 };
  await store.createCycle(cycle);
  const owned = await store.claimSession('cycles', cycle.id, 'stale');
  const current = { ...attempt, id: attemptId('cycles', cycle.id, id), sessionId: cycle.id };
  const active = await store.presentPuzzle('cycles', cycle.id, 'stale', owned.revision, current);
  const fresh = { ...puzzle, id: 'test-puzzle', positionKey: 'test-position' };
  const freshId = await contentId(fresh);
  await store.installPack({ version: 1, id: 'test-pack', catalogVersion: 'snapshot', hash: 'test', puzzleIds: [freshId], metadata: {} }, [fresh]);
  await store.createTest({ version: 1, id: 'test', setId: 'set', order: [freshId], cursor: 0, status: 'active', createdAt: 3, completedAt: null, settings: {}, revision: 0, owner: null, matchingPolicy: 'joint-v1', composition: {} });
  const testSession = await store.claimSession('tests', 'test', 'tester');
  const testAttempt: Attempt = { ...attempt, id: attemptId('tests', 'test', freshId), sessionKind: 'tests', sessionId: 'test', puzzleId: freshId };
  await store.presentPuzzle('tests', 'test', 'tester', testSession.revision, testAttempt);
  const before = await store.snapshot();
  const original = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, key) {
    if (this.name === 'sets') throw new Error('simulated reset failure');
    return original.call(this, value, key);
  };
  try { await assert.rejects(store.resetSetProgress('set'), /simulated reset failure/); }
  finally { IDBObjectStore.prototype.put = original; }
  assert.deepEqual(await store.snapshot(), before);
  await store.resetSetProgress('set');
  const after = await store.snapshot();
  assert.deepEqual(after.sets.find(row => row.id === 'set'), { ...before.sets.find(row => row.id === 'set'), startedAt: null });
  assert.deepEqual(after.sets.find(row => row.id === 'other-set'), before.sets.find(row => row.id === 'other-set'));
  assert.deepEqual(after.tests, before.tests);
  assert.deepEqual(after.exposures, before.exposures);
  assert.deepEqual(after.attempts, before.attempts.filter(row => row.sessionKind === 'tests'));
  assert.deepEqual(after.cycles, before.cycles.filter(row => row.setId === 'other-set'));
  await assert.rejects(store.commitAttempt('cycles', cycle.id, 'stale', active.session.revision, current), ConflictError);
  await store.resetSetProgress('set');
  assert.deepEqual(await store.snapshot(), after);
  await store.createCycle({ ...cycle, id: 'restarted', number: 1 });
  assert.equal((await store.snapshot()).cycles.find(row => row.id === 'restarted')?.number, 1);
  store.close();
});

test('pinned content survives pack removal and failure cannot be undone', async () => {
  const { store, id } = await prepared();
  await store.removePack('pack');
  assert.equal((await store.snapshot()).contents[0].id, id);
  const newer = { ...puzzle, sourceVersion: 'new-snapshot', rating: 1900 };
  const newerId = await contentId(newer);
  await store.installPack({ version: 1, id: 'new-pack', catalogVersion: 'new-snapshot', hash: 'new-hash', puzzleIds: [newerId], metadata: {} }, [newer]);
  const pinned = await store.snapshot();
  assert.equal(pinned.contents.find(item => item.id === id)?.puzzle.rating, 1760);
  assert.equal(pinned.contents.find(item => item.id === newerId)?.puzzle.rating, 1900);
  const cycle = await store.claimSession('cycles', 'cycle', 'owner');
  const attempt: Attempt = { version: 1, id: attemptId('cycles', 'cycle', id), sessionKind: 'cycles', sessionId: 'cycle', puzzleId: id, moves: [], stage: 'solver', outcome: null, reason: null, failedPly: null, firstMoveTime: null, solveTime: 0, reviewTime: 0, checkpoint: {} };
  const presented = await store.presentPuzzle('cycles', 'cycle', 'owner', cycle.revision, attempt);
  assert.equal((await store.snapshot()).exposures[0].positionKey, puzzle.positionKey);
  const failed: Attempt = { ...attempt, moves: ['a2b1'], stage: 'failure', outcome: 'failure', reason: 'wrong-move', failedPly: 0, solveTime: 10, firstMoveTime: 10 };
  const complete = await store.commitAttempt('cycles', 'cycle', 'owner', presented.session.revision, failed);
  assert.equal(complete.status, 'complete');
  await assert.rejects(store.commitAttempt('cycles', 'cycle', 'owner', presented.session.revision, attempt), ConflictError);
  await assert.rejects(store.commitAttempt('cycles', 'cycle', 'owner', presented.session.revision, failed, true), ConflictError);
  await store.updateReview('cycles', 'cycle', 'owner', complete.revision, id, 1200);
  const snapshot = await store.snapshot();
  assert.equal(snapshot.attempts.length, 1);
  assert.equal(snapshot.attempts[0].outcome, 'failure');
  assert.equal(snapshot.attempts[0].reviewTime, 1200);
  store.close();
});

test('ownership takeover invalidates a stale owner', async () => {
  const { store, id } = await prepared();
  const first = await store.claimSession('cycles', 'cycle', 'first');
  const attempt: Attempt = { version: 1, id: attemptId('cycles', 'cycle', id), sessionKind: 'cycles', sessionId: 'cycle', puzzleId: id, moves: [], stage: 'solver', outcome: null, reason: null, failedPly: null, firstMoveTime: null, solveTime: 0, reviewTime: 0, checkpoint: {} };
  const presented = await store.presentPuzzle('cycles', 'cycle', 'first', first.revision, attempt);
  await assert.rejects(store.claimSession('cycles', 'cycle', 'second'), ConflictError);
  await store.claimSession('cycles', 'cycle', 'second', true);
  await assert.rejects(store.commitAttempt('cycles', 'cycle', 'first', presented.session.revision, attempt), ConflictError);
  await assert.rejects(store.releaseSession('cycles', 'cycle', 'first', first.revision), ConflictError);
  store.close();
});

test('backup round-trip preserves set, active state, and exposure; invalid restore is atomic', async () => {
  const { store: source, id } = await prepared();
  await source.expose(id, 'preview');
  const backup = await exportBackup(source);
  const target = await openStore(`target-${crypto.randomUUID()}`);
  await importBackup(target, backup, true);
  const restored = await target.snapshot();
  assert.equal(restored.sets[0].puzzleIds[0], id);
  assert.equal(restored.cycles[0].status, 'active');
  assert.equal(restored.exposures[0].positionKey, puzzle.positionKey);
  await assert.rejects(importBackup(target, '{bad json', true));
  assert.deepEqual(await target.snapshot(), restored);
  source.close(); target.close();
});

test('restoring an older backup preserves locally known exposure and rejects invalid versions', async () => {
  const { store, id } = await prepared();
  const oldBackup = await exportBackup(store);
  await store.expose(id, 'preview');
  await importBackup(store, oldBackup, true);
  const afterRestore = await store.snapshot();
  assert.equal(afterRestore.exposures[0].positionKey, puzzle.positionKey);
  const invalid = JSON.parse(oldBackup);
  invalid.version = 999;
  await assert.rejects(importBackup(store, invalid, true));
  assert.deepEqual(await store.snapshot(), afterRestore);
  const missing = JSON.parse(oldBackup);
  missing.data.contents = [];
  await assert.rejects(importBackup(store, missing, true));
  assert.deepEqual(await store.snapshot(), afterRestore);
  store.close();
});

test('an import write failure rolls back the entire replacement', async () => {
  const { store } = await prepared();
  const backup = await exportBackup(store);
  await store.savePreferences({ palette: 'blue' });
  const before = await store.snapshot();
  const original = IDBObjectStore.prototype.put;
  let writes = 0;
  IDBObjectStore.prototype.put = function (value, key) {
    if (++writes === 2) throw new Error('simulated quota failure');
    return original.call(this, value, key);
  };
  try {
    await assert.rejects(importBackup(store, backup, true), /quota failure/);
  } finally {
    IDBObjectStore.prototype.put = original;
  }
  assert.deepEqual(await store.snapshot(), before);
  store.close();
});


test('a failed prepared test-pool group leaves no partially installed candidates', async () => {
  const { store } = await prepared();
  const other = { ...puzzle, id: 'other' };
  const id = await contentId(puzzle), otherId = await contentId(other);
  const items = [
    { pack: { version: 1 as const, id: 'pool-1', catalogVersion: 'snapshot', hash: 'one', puzzleIds: [id], metadata: { preparedPool: true } }, puzzles: [puzzle] },
    { pack: { version: 1 as const, id: 'pool-2', catalogVersion: 'snapshot', hash: 'two', puzzleIds: [otherId], metadata: { preparedPool: true } }, puzzles: [other] },
  ];
  const before = await store.snapshot();
  const original = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, key) {
    if (this.name === 'packs' && value && typeof value === 'object' && 'id' in value && value.id === 'pool-2') throw new Error('simulated quota failure');
    return original.call(this, value, key);
  };
  try {
    await assert.rejects(store.installPackGroup(items), /quota failure/);
  } finally {
    IDBObjectStore.prototype.put = original;
  }
  assert.deepEqual(await store.snapshot(), before);
  store.close();
});

test('deleting a set atomically removes only its sessions, attempts and reminder and preserves backups and exposure', async () => {
  const { store, id } = await prepared();
  const thirdTestPuzzle = normalizePuzzle({ PuzzleId: 'promotion', FEN: '4k3/8/8/8/8/8/p7/4K3 b - - 0 1', Moves: 'a2a1q e1e2', Rating: '1500', RatingDeviation: '80', Popularity: '90', NbPlays: '150', Themes: 'middlegame short', GameUrl: 'https://lichess.org/yyznGmXs' }, 'snapshot');
  const alternateSource = { ...puzzle, id: 'alternate-source' };
  const candidates = [testPuzzle, secondTestPuzzle, thirdTestPuzzle, alternateSource];
  const refs = await Promise.all(candidates.map(contentId));
  await store.installPack({ version: 1, id: 'candidates', catalogVersion: 'snapshot', hash: 'candidates', puzzleIds: refs, metadata: {} }, candidates);
  const set = (await store.snapshot()).sets[0];
  await store.saveSet({ ...set, id: 'other-set', name: 'Other', recipe: { prepared: { id: 'legacy', version: '1' } }, startedAt: null });
  await store.createCycle({ version: 1, id: 'other-cycle', setId: 'other-set', order: [id], cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, number: 1 });
  const cycleOwner = await store.claimSession('cycles', 'cycle', 'cycle-owner');
  const cycleAttempt = initialAttempt('cycles', 'cycle', id);
  const cycleActive = await store.presentPuzzle('cycles', 'cycle', 'cycle-owner', cycleOwner.revision, cycleAttempt, 10);
  const otherOwner = await store.claimSession('cycles', 'other-cycle', 'other-owner');
  await store.presentPuzzle('cycles', 'other-cycle', 'other-owner', otherOwner.revision, initialAttempt('cycles', 'other-cycle', id), 11);
  const batch = (batchId: string, setId: string, ref: string): TestBatch => ({ version: 1, id: batchId, setId, order: [ref], cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, matchingPolicy: 'joint-v1', composition: {} });
  // A test and an unrelated cycle deliberately share a session ID.
  await store.createTest(batch('other-cycle', 'set', refs[0]));
  const completedOwner = await store.claimSession('tests', 'other-cycle', 'completed-owner');
  const completedAttempt = initialAttempt('tests', 'other-cycle', refs[0]);
  const completedPresented = await store.presentPuzzle('tests', 'other-cycle', 'completed-owner', completedOwner.revision, completedAttempt, 12);
  const completed = await store.commitAttempt('tests', 'other-cycle', 'completed-owner', completedPresented.session.revision, { ...completedAttempt, stage: 'failure', outcome: 'failure', reason: 'gave-up', failedPly: 0 }, false, 13);
  await store.createTest(batch('active-test', 'set', refs[1]));
  const testOwner = await store.claimSession('tests', 'active-test', 'test-owner');
  const testAttempt = initialAttempt('tests', 'active-test', refs[1]);
  const testActive = await store.presentPuzzle('tests', 'active-test', 'test-owner', testOwner.revision, testAttempt, 14);
  await store.createTest(batch('other-test', 'other-set', refs[2]));
  await store.saveMeta('reminder:set', { enabled: true });
  await store.saveMeta('reminder:other-set', { enabled: true });
  await store.saveMeta('unrelated', { value: 1 });
  await store.savePreferences({ palette: 'blue' });
  const before = await store.snapshot();
  const oldBackup = await exportBackup(store);

  const original = IDBObjectStore.prototype.delete;
  IDBObjectStore.prototype.delete = function (key) {
    if (this.name === 'meta' && key === 'reminder:set') throw new Error('simulated deletion failure');
    return original.call(this, key);
  };
  try { await assert.rejects(store.deleteSet('set'), /simulated deletion failure/); }
  finally { IDBObjectStore.prototype.delete = original; }
  assert.deepEqual(await store.snapshot(), before);

  await store.deleteSet('set');
  const after = await store.snapshot();
  assert.deepEqual(after.sets, before.sets.filter(row => row.id !== 'set'));
  assert.deepEqual(after.cycles, before.cycles.filter(row => row.setId !== 'set'));
  assert.deepEqual(after.tests, before.tests.filter(row => row.setId !== 'set'));
  assert.deepEqual(after.attempts, before.attempts.filter(row => row.sessionKind === 'cycles' && row.sessionId === 'other-cycle'));
  assert.deepEqual(after.meta, before.meta.filter(row => row.id !== 'reminder:set'));
  assert.deepEqual(after.contents, before.contents);
  assert.deepEqual(after.packs, before.packs);
  assert.deepEqual(after.exposures, before.exposures);
  assert.deepEqual(after.preferences, before.preferences);
  await assert.rejects(store.commitAttempt('cycles', 'cycle', 'cycle-owner', cycleActive.session.revision, cycleAttempt), ConflictError);
  await assert.rejects(store.presentPuzzle('tests', 'active-test', 'test-owner', testActive.session.revision, testAttempt), ConflictError);
  await assert.rejects(store.releaseSession('tests', 'active-test', 'test-owner', testActive.session.revision), ConflictError);
  await assert.rejects(store.updateReview('tests', 'other-cycle', 'completed-owner', completed.revision, refs[0], 1), ConflictError);
  await assert.rejects(store.createCycle({ ...before.cycles.find(row => row.id === 'cycle')!, id: 'stale-new-cycle', owner: null, revision: 0 }), /membership/);
  await assert.rejects(store.createTest(batch('stale-new-test', 'set', refs[0])), /Missing reference set/);
  await assert.rejects(store.createTest(batch('seen-test', 'other-set', refs[0])), ConflictError);
  assert.deepEqual(await store.snapshot(), after);

  const restored = await openStore(`deleted-restore-${crypto.randomUUID()}`);
  await importBackup(restored, await exportBackup(store), true);
  const roundtrip = await restored.snapshot();
  assert.deepEqual(roundtrip.sets, after.sets);
  assert.deepEqual(roundtrip.tests.map(row => row.id), after.tests.map(row => row.id));
  assert.deepEqual(roundtrip.cycles.map(row => row.id), after.cycles.map(row => row.id));
  assert.deepEqual(roundtrip.attempts, after.attempts);
  assert.deepEqual(roundtrip.exposures, after.exposures);
  assert.deepEqual(roundtrip.contents, after.contents);
  assert.deepEqual(roundtrip.packs, after.packs);
  assert.deepEqual(roundtrip.meta, after.meta);
  await store.expose(refs[3], 'after-delete', 5);
  await importBackup(store, oldBackup, true);
  const merged = await store.snapshot();
  const exposure = merged.exposures.find(row => row.positionKey === puzzle.positionKey)!;
  assert.equal(exposure.firstSeenAt, 5);
  assert.ok(exposure.reasons.includes('training'));
  assert.ok(exposure.reasons.includes('after-delete'));
  assert.ok(exposure.sourceIds.includes(puzzle.id));
  assert.ok(exposure.sourceIds.includes(alternateSource.id));
  assert.deepEqual(merged.sets.map(row => row.id), before.sets.map(row => row.id));
  restored.close();
  store.close();
});

test('saving a set rejects active test reservations by source ID and position', async () => {
  const { store } = await prepared();
  const samePosition = { ...testPuzzle, id: 'same-position' };
  const sameSource = { ...secondTestPuzzle, id: testPuzzle.id };
  const candidates = [testPuzzle, samePosition, sameSource];
  const refs = await Promise.all(candidates.map(contentId));
  await store.installPack({ version: 1, id: 'candidate-aliases', catalogVersion: 'snapshot', hash: 'aliases', puzzleIds: refs, metadata: {} }, candidates);
  const batch: TestBatch = { version: 1, id: 'reservation', setId: 'set', order: [refs[0]], cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, matchingPolicy: 'joint-v1', composition: {} };
  await store.createTest(batch);
  const template = (await store.snapshot()).sets[0];
  const before = await store.snapshot();
  for (const [index, ref] of refs.entries()) {
    await assert.rejects(store.saveSet({ ...template, id: `conflict-${index}`, puzzleIds: [ref], startedAt: null }), ConflictError);
  }
  assert.deepEqual(await store.snapshot(), before);
  const owner = await store.claimSession('tests', batch.id, 'owner');
  await store.abandonTest(batch.id, 'owner', owner.revision);
  await store.saveSet({ ...template, id: 'released', puzzleIds: [refs[1]], startedAt: null });
  assert.ok((await store.snapshot()).sets.some(row => row.id === 'released'));
  store.close();
});

test('concurrent set saving and test reservation serialize in either order', async () => {
  for (const testFirst of [true, false]) {
    const { store } = await prepared();
    const other = await openStore(store.db.name);
    const ref = await contentId(testPuzzle);
    await store.installPack({ version: 1, id: 'candidate', catalogVersion: 'snapshot', hash: 'candidate', puzzleIds: [ref], metadata: {} }, [testPuzzle]);
    const template = (await store.snapshot()).sets[0];
    const set: TrainingSet = { ...template, id: 'concurrent-set', puzzleIds: [ref], startedAt: null };
    const batch: TestBatch = { version: 1, id: 'concurrent-test', setId: 'set', order: [ref], cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, matchingPolicy: 'joint-v1', composition: {} };
    const operations = testFirst
      ? [store.createTest(batch), other.saveSet(set)]
      : [store.saveSet(set), other.createTest(batch)];
    const results = await Promise.allSettled(operations);
    assert.equal(results[0].status, 'fulfilled');
    assert.equal(results[1].status, 'rejected');
    if (results[1].status === 'rejected') assert.ok(results[1].reason instanceof ConflictError);
    const snapshot = await store.snapshot();
    assert.equal(snapshot.tests.some(row => row.id === batch.id), testFirst);
    assert.equal(snapshot.sets.some(row => row.id === set.id), !testFirst);
    other.close();
    store.close();
  }
});
