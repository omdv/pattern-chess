import type { Puzzle } from '../domain/types';
import type { SelectionResult, TrainingSelectionOptions } from '../domain/selection';
import type { Manifest, Pack } from '../features/Catalog';
import { contentId, type PatternStore, type JsonObject } from './store';

/** Create a frozen set only after every catalog pack in the range is available. */
export async function createCatalogSet(store: PatternStore, release: Manifest, minRating: number, maxRating: number, size: number, fetchPack: (pack: Pack) => Promise<Puzzle[]>, select: (puzzles: Puzzle[], options: TrainingSelectionOptions) => Promise<SelectionResult>): Promise<void> {
  if (!Number.isSafeInteger(size) || size < 1 || size > 100 || !Number.isSafeInteger(minRating) || !Number.isSafeInteger(maxRating) || minRating < 0 || minRating > maxRating) throw new Error('Choose a valid rating range and a size from 1 to 100.');
  const packs = release.packs.filter(pack => pack.ratingMin <= maxRating && pack.ratingMax >= minRating);
  if (!packs.length) throw new Error('No catalog puzzles match this rating range.');
  let snapshot = await store.snapshot();
  const available = new Set(snapshot.contents.map(item => item.id));
  const missing = packs.filter(pack => {
    const local = snapshot.packs.find(item => item.id === pack.id && item.hash === pack.sha256);
    return !local || local.puzzleIds.length !== pack.count || local.puzzleIds.some(id => !available.has(id));
  });
  const staged = await Promise.all(missing.map(async pack => {
    const puzzles = await fetchPack(pack);
    if (puzzles.length !== pack.count) throw new Error('Pack count does not match manifest');
    return { pack: { version: 1 as const, id: pack.id, catalogVersion: release.version, hash: pack.sha256, puzzleIds: await Promise.all(puzzles.map(contentId)), metadata: JSON.parse(JSON.stringify(pack)) as JsonObject }, puzzles };
  }));
  if (staged.length) await store.installPackGroup(staged);
  snapshot = await store.snapshot();
  const refs = new Set(packs.flatMap(pack => {
    const local = snapshot.packs.find(item => item.id === pack.id && item.hash === pack.sha256);
    if (!local || local.puzzleIds.length !== pack.count) throw new Error('A required catalog pack is unavailable.');
    return local.puzzleIds;
  }));
  const installed = new Set(snapshot.contents.map(item => item.id));
  if ([...refs].some(id => !installed.has(id))) throw new Error('A required catalog pack is incomplete.');
  const reservedRefs = new Set(snapshot.tests.filter(test => test.status === 'active').flatMap(test => test.order));
  const reserved = snapshot.contents.filter(item => reservedRefs.has(item.id)).map(item => item.puzzle);
  const reservedIds = new Set(reserved.map(puzzle => puzzle.id));
  const reservedPositions = new Set(reserved.map(puzzle => puzzle.positionKey));
  const candidates = snapshot.contents.filter(item => refs.has(item.id) && !reservedIds.has(item.puzzle.id) && !reservedPositions.has(item.puzzle.positionKey)).map(item => item.puzzle);
  const seed = crypto.randomUUID();
  const filters = { minRating, maxRating };
  const selection = await select(candidates, { size, seed, filters });
  if (!selection.ok) throw new Error(`Only ${selection.eligibleCount} eligible puzzles match; ${size} requested.`);
  const ids = await Promise.all(selection.puzzles.map(contentId));
  const allocation: Record<string, string> = {};
  for (const item of selection.allocations) allocation[await contentId(item.puzzle)] = item.bucket;
  await store.saveSet({ version: 1, id: crypto.randomUUID(), name: `${minRating}–${maxRating} (${size} puzzles)`, puzzleIds: ids, recipe: { filters, weights: null }, allocation, seed, catalogVersion: release.version, policyVersion: release.policy.version, createdAt: Date.now(), startedAt: null });
}
