import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePuzzle } from '../domain/puzzle';
import { openStore, contentId, attemptId, ConflictError, type Attempt, type TestBatch } from './store';

const source = { PuzzleId: '00sO1', FEN: '1k1r4/pp3pp1/2p1p3/4b3/P3n1P1/8/KPP2PN1/3rBR1R b - - 2 31', Moves: 'b8c7 e1a5 b7b6 f1d1', Rating: '998', RatingDeviation: '85', Popularity: '94', NbPlays: '293', Themes: 'advantage discoveredAttack master middlegame short', GameUrl: 'https://lichess.org/vsfFkG0s/black#62' };
const candidate = normalizePuzzle(source, 'snapshot');
const training = normalizePuzzle({ PuzzleId: '00sHx', FEN: 'q3k1nr/1pp1nQpp/3p4/1P2p3/4P3/B1PP1b2/B5PP/5K2 b k - 0 17', Moves: 'e8d7 a2e6 d7d8 f7f8', Rating: '1760', RatingDeviation: '80', Popularity: '83', NbPlays: '172', Themes: 'mate middlegame short', GameUrl: 'https://lichess.org/yyznGmXs/black#34' }, 'snapshot');

async function setup() {
  const store = await openStore(`exposure-${crypto.randomUUID()}`);
  const alias = { ...candidate, id: 'alias', sourceVersion: 'later' };
  const [trainId, candidateId, aliasId] = await Promise.all([training, candidate, alias].map(contentId));
  await store.installPack({ version: 1, id: 'pack', catalogVersion: 'snapshot', hash: 'hash', puzzleIds: [trainId, candidateId, aliasId], metadata: {} }, [training, candidate, alias]);
  await store.saveSet({ version: 1, id: 'set', name: 'Set', puzzleIds: [trainId], recipe: {}, allocation: {}, seed: '1', catalogVersion: 'snapshot', policyVersion: '1', createdAt: 1, startedAt: null });
  return { store, candidateId, aliasId };
}
function batch(id: string, ref: string): TestBatch {
  return { version: 1, id, setId: 'set', order: [ref], cursor: 0, status: 'active', createdAt: 1, completedAt: null, settings: {}, revision: 0, owner: null, matchingPolicy: 'joint-v1', composition: {} };
}

test('previewed position excludes a source alias from unseen tests', async () => {
  const { store, candidateId, aliasId } = await setup();
  await store.expose(candidateId, 'builder-preview');
  await assert.rejects(store.createTest(batch('test', aliasId)), ConflictError);
  assert.equal((await store.snapshot()).tests.length, 0);
  store.close();
});

test('saved training positions cannot be reserved under a different source identity', async () => {
  const { store } = await setup();
  const alias = { ...training, id: 'otherid', sourceVersion: 'later' };
  const aliasId = await contentId(alias);
  await store.installPack({ version: 1, id: 'other', catalogVersion: 'later', hash: 'hash2', puzzleIds: [aliasId], metadata: {} }, [alias]);
  await assert.rejects(store.createTest(batch('test', aliasId)), ConflictError);
  store.close();
});

test('active reservations block aliases and abandonment releases unshown positions', async () => {
  const { store, candidateId, aliasId } = await setup();
  await store.createTest(batch('first', candidateId));
  await assert.rejects(store.createTest(batch('second', aliasId)), ConflictError);
  const claimed = await store.claimSession('tests', 'first', 'owner');
  await store.abandonTest('first', 'owner', claimed.revision);
  await store.createTest(batch('second', aliasId));
  assert.equal((await store.snapshot()).tests.find(row => row.id === 'second')?.status, 'active');
  store.close();
});

test('abandoning a shown test keeps its exposure and incomplete attempt', async () => {
  let { store, candidateId, aliasId } = await setup();
  await store.createTest(batch('first', candidateId));
  const claimed = await store.claimSession('tests', 'first', 'owner');
  const attempt: Attempt = { version: 1, id: attemptId('tests', 'first', candidateId), sessionKind: 'tests', sessionId: 'first', puzzleId: candidateId, moves: [], stage: 'solver', outcome: null, reason: null, failedPly: null, firstMoveTime: null, solveTime: 0, reviewTime: 0, checkpoint: {} };
  const shown = await store.presentPuzzle('tests', 'first', 'owner', claimed.revision, attempt);
  const dbName = store.db.name;
  await store.releaseSession('tests', 'first', 'owner', shown.session.revision);
  store.close();
  store = await openStore(dbName);
  const resumed = await store.claimSession('tests', 'first', 'new-owner');
  const beforeAbandon = await store.snapshot();
  assert.deepEqual(resumed.order, [candidateId]);
  assert.equal(beforeAbandon.attempts[0].id, attempt.id);
  await store.abandonTest('first', 'new-owner', resumed.revision);
  await assert.rejects(store.createTest(batch('second', aliasId)), ConflictError);
  const snapshot = await store.snapshot();
  assert.equal(snapshot.tests[0].status, 'abandoned');
  assert.equal(snapshot.attempts[0].outcome, null);
  assert.equal(snapshot.exposures[0].positionKey, candidate.positionKey);
  store.close();
});

test('test solution review remains locked until the full batch completes', async () => {
  const { store, candidateId } = await setup();
  const other = normalizePuzzle({ ...source, PuzzleId: 'other', FEN: '4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1', Moves: 'd7d5 e5d6' }, 'snapshot');
  const otherId = await contentId(other);
  await store.installPack({ version: 1, id: 'other', catalogVersion: 'snapshot', hash: 'other', puzzleIds: [otherId], metadata: {} }, [other]);
  await store.createTest({ ...batch('first', candidateId), order: [candidateId, otherId] });
  const claimed = await store.claimSession('tests', 'first', 'owner');
  const attempt: Attempt = { version: 1, id: attemptId('tests', 'first', candidateId), sessionKind: 'tests', sessionId: 'first', puzzleId: candidateId, moves: [], stage: 'solver', outcome: null, reason: null, failedPly: null, firstMoveTime: null, solveTime: 0, reviewTime: 0, checkpoint: {} };
  const shown = await store.presentPuzzle('tests', 'first', 'owner', claimed.revision, attempt);
  const failed = await store.commitAttempt('tests', 'first', 'owner', shown.session.revision, { ...attempt, stage: 'failure', outcome: 'failure', reason: 'gave-up', failedPly: 0 });
  await assert.rejects(store.updateReview('tests', 'first', 'owner', failed.revision, candidateId, 1000), /locked until completion/);
  assert.equal((await store.snapshot()).attempts[0].reviewTime, 0);
  store.close();
});
