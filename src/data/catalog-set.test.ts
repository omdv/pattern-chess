import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePuzzle } from '../domain/puzzle';
import { selectTrainingSet } from '../domain/selection';
import type { Manifest, Pack } from '../features/Catalog';
import { createCatalogSet } from './catalog-set';
import { openStore } from './store';

const one = normalizePuzzle({ PuzzleId: '00sHx', FEN: 'q3k1nr/1pp1nQpp/3p4/1P2p3/4P3/B1PP1b2/B5PP/5K2 b k - 0 17', Moves: 'e8d7 a2e6 d7d8 f7f8', Rating: '1760', RatingDeviation: '80', Popularity: '83', NbPlays: '172', Themes: 'mate middlegame short', GameUrl: 'https://lichess.org/yyznGmXs/black#34' }, 'snapshot');
const two = normalizePuzzle({ PuzzleId: '00sO1', FEN: '1k1r4/pp3pp1/2p1p3/4b3/P3n1P1/8/KPP2PN1/3rBR1R b - - 2 31', Moves: 'b8c7 e1a5 b7b6 f1d1', Rating: '998', RatingDeviation: '85', Popularity: '94', NbPlays: '293', Themes: 'advantage middlegame short', GameUrl: 'https://lichess.org/vsfFkG0s/black#62' }, 'snapshot');
const pack = (id: string, rating: number): Pack => ({ id, file: `${id}.json`, sha256: id, bytes: 1, count: 1, ratingMin: rating, ratingMax: rating, themes: {} });
const packs = [pack('first', one.rating), pack('second', two.rating)];
const manifest = { version: 'v1', policy: { version: '1' }, packs } as Manifest;
const select = async (...args: Parameters<typeof selectTrainingSet>) => selectTrainingSet(...args);

test('catalog sets enforce sizes and ranges, reuse installed packs offline, and fail safely on shortages', async () => {
  const store = await openStore(`catalog-set-${crypto.randomUUID()}`);
  const seen: string[] = [];
  const download = async (item: Pack) => { seen.push(item.id); return item.id === 'first' ? [one] : [two]; };
  await assert.rejects(createCatalogSet(store, manifest, 999, 998, 1, download, select), /valid rating range/);
  await assert.rejects(createCatalogSet(store, manifest, 0, 2000, 101, download, select), /size from 1 to 100/);
  await assert.rejects(createCatalogSet(store, manifest, 0, 2000, 0, download, select), /size from 1 to 100/);
  await assert.rejects(createCatalogSet(store, manifest, 0, 2000, 1, async () => { throw new Error('offline'); }, select), /offline/);
  assert.equal((await store.snapshot()).sets.length, 0);
  await createCatalogSet(store, manifest, 998, 998, 1, download, select);
  assert.deepEqual(seen, ['second']);
  await createCatalogSet(store, manifest, 998, 998, 1, async () => { throw new Error('offline'); }, select);
  const saved = await store.snapshot();
  assert.equal(saved.sets.length, 2);
  assert.notEqual(saved.sets[0].id, saved.sets[1].id);
  assert.ok(saved.sets.every(set => set.puzzleIds.length === 1 && saved.contents.find(item => item.id === set.puzzleIds[0])?.puzzle.rating === 998));
  await assert.rejects(createCatalogSet(store, manifest, 998, 998, 2, download, select), /Only 1 eligible/);
  assert.equal((await store.snapshot()).sets.length, 2);
  const corrupt = { ...manifest, packs: [{ ...packs[0], count: 2 }] };
  await assert.rejects(createCatalogSet(store, corrupt, 1760, 1760, 1, download, select), /count does not match/);
  assert.equal((await store.snapshot()).sets.length, 2);
  store.close();
});

test('a full 100-puzzle set retains distinct selected positions', async () => {
  const store = await openStore(`catalog-size-${crypto.randomUUID()}`);
  const puzzles = Array.from({ length: 100 }, (_, index) => ({ ...one, id: `p${index}`, positionKey: `position${index}` }));
  const fullPack = { ...packs[0], count: puzzles.length };
  await createCatalogSet(store, { ...manifest, packs: [fullPack] }, one.rating, one.rating, 100, async () => puzzles, select);
  const snapshot = await store.snapshot();
  assert.equal(snapshot.sets[0].puzzleIds.length, 100);
  assert.equal(new Set(snapshot.sets[0].puzzleIds).size, 100);
  store.close();
});

test('catalog pack worker rejects checksum mismatch before accepting a valid pack', async () => {
  const messages: Array<{ data?: unknown; error?: string }> = [];
  const worker = { onmessage: null as null | ((event: { data: { url: string; sha256: string } }) => Promise<void>), postMessage: (message: { data?: unknown; error?: string }) => messages.push(message) };
  const originalSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  const originalFetch = globalThis.fetch;
  Object.defineProperty(globalThis, 'self', { configurable: true, value: worker });
  const payload = JSON.stringify([one]);
  globalThis.fetch = async () => new Response(payload);
  try {
    await import('./pack-worker');
    const bytes = new TextEncoder().encode(payload);
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
    await worker.onmessage!({ data: { url: 'https://example.test/pack', sha256: '0'.repeat(64) } });
    assert.match(messages[0].error!, /checksum mismatch/);
    await worker.onmessage!({ data: { url: 'https://example.test/pack', sha256: digest } });
    assert.deepEqual(messages[1].data, [one]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalSelf) Object.defineProperty(globalThis, 'self', originalSelf);
    else Reflect.deleteProperty(globalThis, 'self');
  }
});

test('selection worker handles training and unseen requests and reports invalid input', async () => {
  const messages: Array<{ result?: { ok: boolean }; error?: string }> = [];
  const worker = { onmessage: null as null | ((event: { data: unknown }) => void), postMessage: (message: { result?: { ok: boolean }; error?: string }) => messages.push(message) };
  const originalSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
  Object.defineProperty(globalThis, 'self', { configurable: true, value: worker });
  try {
    await import('./selection-worker');
    worker.onmessage!({ data: { puzzles: [one], options: { size: 1, seed: 'test', filters: {} } } });
    assert.equal(messages[0].result?.ok, true);
    worker.onmessage!({ data: { kind: 'unseen', puzzles: [one], options: { size: 1, seed: 'test', filters: {}, balanced: false, training: [{ puzzle: one }] } } });
    assert.equal(messages[1].result?.ok, false, 'a trained puzzle is not eligible as unseen');
    worker.onmessage!({ data: { puzzles: [one], options: { size: 0, seed: 'test' } } });
    assert.match(messages[2].error!, /Size must be a positive integer/);
  } finally {
    if (originalSelf) Object.defineProperty(globalThis, 'self', originalSelf);
    else Reflect.deleteProperty(globalThis, 'self');
  }
});
