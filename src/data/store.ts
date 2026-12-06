import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb';
import type { Puzzle } from '../domain/types';

export const DATABASE_VERSION = 1;
export const DATABASE_NAME = 'pattern-chess';
export const RECORD_VERSION = 1 as const;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };
export interface Content { version: 1; id: string; puzzle: Puzzle }
export interface Pack { version: 1; id: string; catalogVersion: string; hash: string; puzzleIds: string[]; metadata: JsonObject }
export interface TrainingSet { version: 1; id: string; name: string; puzzleIds: string[]; recipe: JsonObject; allocation: JsonObject; seed: string; catalogVersion: string; policyVersion: string; createdAt: number; startedAt: number | null }
export interface SessionBase { version: 1; id: string; setId: string; order: string[]; cursor: number; status: 'active' | 'complete' | 'abandoned'; createdAt: number; completedAt: number | null; settings: JsonObject; revision: number; owner: string | null }
export interface Cycle extends SessionBase { number: number }
export interface TestBatch extends SessionBase { matchingPolicy: string; composition: JsonObject }
export type SessionKind = 'cycles' | 'tests';
export interface Attempt { version: 1; id: string; sessionKind: SessionKind; sessionId: string; puzzleId: string; moves: string[]; stage: 'solver' | 'opponent' | 'success' | 'failure' | 'review' | 'advanced'; outcome: 'success' | 'failure' | null; reason: string | null; failedPly: number | null; firstMoveTime: number | null; solveTime: number; reviewTime: number; checkpoint: JsonObject }
export interface Exposure { version: 1; positionKey: string; sourceIds: string[]; firstSeenAt: number; reasons: string[] }
export interface Preferences { version: 1; id: 'preferences'; values: JsonObject }
export interface Meta { version: 1; id: string; values: JsonObject }
export interface Snapshot { contents: Content[]; packs: Pack[]; sets: TrainingSet[]; cycles: Cycle[]; tests: TestBatch[]; attempts: Attempt[]; exposures: Exposure[]; preferences: Preferences[]; meta: Meta[] }

interface PatternDB extends DBSchema {
  contents: { key: string; value: Content };
  packs: { key: string; value: Pack };
  sets: { key: string; value: TrainingSet };
  cycles: { key: string; value: Cycle };
  tests: { key: string; value: TestBatch };
  attempts: { key: string; value: Attempt };
  exposures: { key: string; value: Exposure };
  preferences: { key: string; value: Preferences };
  meta: { key: string; value: Meta };
}
export const STORE_NAMES = ['contents', 'packs', 'sets', 'cycles', 'tests', 'attempts', 'exposures', 'preferences', 'meta'] as const;
type StoreName = typeof STORE_NAMES[number];
type Transaction = IDBPTransaction<PatternDB, StoreName[], 'readwrite'>;

/** Hashes a canonical sequence of all immutable payload fields, not just the catalog ID. */
export async function contentId(puzzle: Puzzle): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([puzzle.id, puzzle.sourceVersion, puzzle.fen, puzzle.setupMove, puzzle.startFen, puzzle.moves, puzzle.rating, puzzle.ratingDeviation, puzzle.popularity, puzzle.plays, puzzle.themes, puzzle.phase, puzzle.solverMoves, puzzle.openingTags, puzzle.gameUrl, puzzle.positionKey, puzzle.primaryTheme]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Stable unique key for a single session/puzzle attempt. */
export function attemptId(kind: SessionKind, sessionId: string, puzzleId: string): string {
  return JSON.stringify([kind, sessionId, puzzleId]);
}

function requireUnique(ids: string[], label: string): void {
  if (!ids.length || ids.some(id => !id) || new Set(ids).size !== ids.length) throw new Error(`${label} must contain distinct puzzle references`);
}
function exposureFor(puzzle: Puzzle, reason: string, at: number, previous?: Exposure): Exposure {
  return { version: 1, positionKey: puzzle.positionKey, sourceIds: [...new Set([...(previous?.sourceIds ?? []), puzzle.id])], firstSeenAt: Math.min(previous?.firstSeenAt ?? at, at), reasons: [...new Set([...(previous?.reasons ?? []), reason])] };
}

async function assertUnreserved(tx: Transaction, puzzle: Puzzle, exceptTest?: string): Promise<void> {
  const tests = await tx.objectStore('tests').getAll();
  for (const test of tests) {
    if (test.status !== 'active' || test.id === exceptTest) continue;
    for (const ref of test.order) {
      const content = await tx.objectStore('contents').get(ref);
      if (!content) throw new Error('Missing reserved puzzle content');
      if (content.puzzle.id === puzzle.id || content.puzzle.positionKey === puzzle.positionKey) throw new ConflictError('Puzzle is reserved by an unfinished test');
    }
  }
}

export class ConflictError extends Error { constructor(message: string) { super(message); this.name = 'ConflictError'; } }
export class PatternStore {
  constructor(readonly db: IDBPDatabase<PatternDB>) {}
  close(): void { this.db.close(); }

  private async transaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
    const tx = this.db.transaction([...STORE_NAMES], 'readwrite');
    try { const result = await work(tx); await tx.done; return result; }
    catch (error) { try { tx.abort(); } catch { /* transaction may already be aborted */ } try { await tx.done; } catch { /* preserve the original error */ } throw error; }
  }

  /** A transactionally consistent snapshot; no write failure is swallowed. */
  async snapshot(): Promise<Snapshot> {
    const tx = this.db.transaction([...STORE_NAMES], 'readonly');
    const [contents, packs, sets, cycles, tests, attempts, exposures, preferences, meta] = await Promise.all(STORE_NAMES.map(name => tx.objectStore(name).getAll()));
    await tx.done;
    return { contents: contents as Content[], packs: packs as Pack[], sets: sets as TrainingSet[], cycles: cycles as Cycle[], tests: tests as TestBatch[], attempts: attempts as Attempt[], exposures: exposures as Exposure[], preferences: preferences as Preferences[], meta: meta as Meta[] };
  }

  /** Call only after download, hash verification and full pack validation. All records install together. */
  async installPack(pack: Pack, puzzles: Puzzle[]): Promise<void> {
    const contents = await Promise.all(puzzles.map(async puzzle => ({ version: RECORD_VERSION, id: await contentId(puzzle), puzzle })));
    requireUnique(contents.map(item => item.id), 'Pack');
    if (pack.version !== 1 || !pack.id || !pack.catalogVersion || !pack.hash || pack.puzzleIds.length !== contents.length || pack.puzzleIds.some((id, i) => id !== contents[i].id)) throw new Error('Pack references do not match verified contents');
    await this.transaction(async tx => {
      const existing = await tx.objectStore('packs').get(pack.id);
      if (existing && (existing.hash !== pack.hash || JSON.stringify(existing.puzzleIds) !== JSON.stringify(pack.puzzleIds))) throw new ConflictError('A different pack already has this identity');
      for (const content of contents) {
        const old = await tx.objectStore('contents').get(content.id);
        if (old && JSON.stringify(old.puzzle) !== JSON.stringify(content.puzzle)) throw new ConflictError('Content identity collision');
        if (!old) await tx.objectStore('contents').put(content);
      }
      await tx.objectStore('packs').put(pack);
    });
  }


  /** Install a whole verified candidate pool together, or leave it unchanged. */
  async installPackGroup(items: { pack: Pack; puzzles: Puzzle[] }[]): Promise<void> {
    const prepared = await Promise.all(items.map(async ({ pack, puzzles }) => {
      const contents = await Promise.all(puzzles.map(async puzzle => ({ version: RECORD_VERSION, id: await contentId(puzzle), puzzle })));
      requireUnique(contents.map(item => item.id), 'Pack');
      if (pack.version !== 1 || !pack.id || !pack.catalogVersion || !pack.hash || pack.puzzleIds.length !== contents.length || pack.puzzleIds.some((id, i) => id !== contents[i].id)) throw new Error('Pack references do not match verified contents');
      return { pack, contents };
    }));
    await this.transaction(async tx => {
      for (const { pack, contents } of prepared) {
        const existing = await tx.objectStore('packs').get(pack.id);
        if (existing && (existing.hash !== pack.hash || JSON.stringify(existing.puzzleIds) !== JSON.stringify(pack.puzzleIds))) throw new ConflictError('A different pack already has this identity');
        for (const content of contents) {
          const old = await tx.objectStore('contents').get(content.id);
          if (old && JSON.stringify(old.puzzle) !== JSON.stringify(content.puzzle)) throw new ConflictError('Content identity collision');
          if (!old) await tx.objectStore('contents').put(content);
        }
        if (!existing) await tx.objectStore('packs').put(pack);
      }
    });
  }

  /** Removes unreferenced pack contents only; saved set and test payloads remain pinned. */
  async removePack(id: string): Promise<void> {
    await this.transaction(async tx => {
      const pack = await tx.objectStore('packs').get(id);
      if (!pack) return;
      await tx.objectStore('packs').delete(id);
      const [packs, sets, tests] = await Promise.all([tx.objectStore('packs').getAll(), tx.objectStore('sets').getAll(), tx.objectStore('tests').getAll()]);
      const retained = new Set([...packs.flatMap(row => row.puzzleIds), ...sets.flatMap(row => row.puzzleIds), ...tests.flatMap(row => row.order)]);
      for (const ref of pack.puzzleIds) if (!retained.has(ref)) await tx.objectStore('contents').delete(ref);
    });
  }

  async saveSet(set: TrainingSet): Promise<void> {
    requireUnique(set.puzzleIds, 'Set');
    await this.transaction(async tx => {
      if (await tx.objectStore('sets').get(set.id)) throw new ConflictError('Set already exists');
      for (const id of set.puzzleIds) {
        const content = await tx.objectStore('contents').get(id);
        if (!content) throw new Error(`Missing puzzle content: ${id}`);
        await assertUnreserved(tx, content.puzzle);
      }
      await tx.objectStore('sets').add(set);
    });
  }

  /** Delete one set and its session history, retaining shared content and exposures. */
  async deleteSet(setId: string): Promise<void> {
    await this.transaction(async tx => {
      const sets = tx.objectStore('sets');
      if (!await sets.get(setId)) throw new Error('Set not found');
      const cycles = tx.objectStore('cycles');
      const tests = tx.objectStore('tests');
      const [cycleRows, testRows] = await Promise.all([cycles.getAll(), tests.getAll()]);
      const cycleIds = new Set(cycleRows.filter(row => row.setId === setId).map(row => row.id));
      const testIds = new Set(testRows.filter(row => row.setId === setId).map(row => row.id));
      const attempts = tx.objectStore('attempts');
      for (const attempt of await attempts.getAll()) {
        if ((attempt.sessionKind === 'cycles' && cycleIds.has(attempt.sessionId)) ||
            (attempt.sessionKind === 'tests' && testIds.has(attempt.sessionId))) await attempts.delete(attempt.id);
      }
      for (const id of cycleIds) await cycles.delete(id);
      for (const id of testIds) await tests.delete(id);
      await tx.objectStore('meta').delete(`reminder:${setId}`);
      await sets.delete(setId);
    });
  }

  /** Remove one set's training history without undoing puzzle exposure. */
  async resetSetProgress(setId: string): Promise<void> {
    await this.transaction(async tx => {
      const sets = tx.objectStore('sets');
      const set = await sets.get(setId);
      if (!set) throw new Error('Set not found');
      const cycles = tx.objectStore('cycles');
      const ids = new Set((await cycles.getAll()).filter(cycle => cycle.setId === setId).map(cycle => cycle.id));
      const attempts = tx.objectStore('attempts');
      for (const attempt of await attempts.getAll()) {
        if (attempt.sessionKind === 'cycles' && ids.has(attempt.sessionId)) await attempts.delete(attempt.id);
      }
      for (const id of ids) await cycles.delete(id);
      if (set.startedAt !== null) await sets.put({ ...set, startedAt: null });
    });
  }

  /** Persist a fixed order before play. Consecutive multi-puzzle cycles must differ. */
  async createCycle(cycle: Cycle): Promise<void> {
    requireUnique(cycle.order, 'Cycle');
    await this.transaction(async tx => {
      const set = await tx.objectStore('sets').get(cycle.setId);
      if (!set || set.puzzleIds.length !== cycle.order.length || cycle.order.some(id => !set.puzzleIds.includes(id))) throw new Error('Cycle membership does not match set');
      const cycles = (await tx.objectStore('cycles').getAll()).filter(row => row.setId === set.id);
      if (cycles.some(row => row.status === 'active')) throw new ConflictError('This set already has an active cycle');
      const prior = cycles.sort((a, b) => b.number - a.number)[0];
      if (cycle.number !== (prior?.number ?? 0) + 1 || cycle.status !== 'active' || cycle.cursor !== 0 || cycle.revision !== 0 || cycle.owner !== null || cycle.completedAt !== null) throw new Error('Invalid new cycle');
      if (prior && cycle.order.length > 1 && cycle.order.every((id, i) => id === prior.order[i])) throw new Error('Cycle order must differ from the previous cycle');
      if (!set.startedAt) await tx.objectStore('sets').put({ ...set, startedAt: cycle.createdAt });
      await tx.objectStore('cycles').add(cycle);
    });
  }

  /** Atomically rechecks exclusions and reserves every position before creating a batch. */
  async createTest(test: TestBatch): Promise<void> {
    requireUnique(test.order, 'Test');
    await this.transaction(async tx => {
      if (!await tx.objectStore('sets').get(test.setId)) throw new Error('Missing reference set');
      if (test.status !== 'active' || test.cursor !== 0 || test.revision !== 0 || test.owner !== null || test.completedAt !== null) throw new Error('Invalid new test');
      const [sets, tests, exposures] = await Promise.all([tx.objectStore('sets').getAll(), tx.objectStore('tests').getAll(), tx.objectStore('exposures').getAll()]);
      const excludedRefs = new Set([...sets.flatMap(set => set.puzzleIds), ...tests.filter(row => row.status === 'active').flatMap(row => row.order)]);
      const excludedIds = new Set(exposures.flatMap(row => row.sourceIds));
      const excludedPositions = new Set(exposures.map(row => row.positionKey));
      for (const ref of excludedRefs) {
        const content = await tx.objectStore('contents').get(ref);
        if (!content) throw new Error('Missing referenced content');
        excludedIds.add(content.puzzle.id); excludedPositions.add(content.puzzle.positionKey);
      }
      for (const ref of test.order) {
        const content = await tx.objectStore('contents').get(ref);
        if (!content) throw new Error(`Missing puzzle content: ${ref}`);
        if (excludedIds.has(content.puzzle.id) || excludedPositions.has(content.puzzle.positionKey)) throw new ConflictError('A test puzzle is already seen, saved or reserved');
        excludedIds.add(content.puzzle.id); excludedPositions.add(content.puzzle.positionKey);
      }
      await tx.objectStore('tests').add(test);
    });
  }

  /** Claim an unowned session. Explicit takeover invalidates all prior owners. */
  async claimSession(kind: SessionKind, id: string, owner: string, takeover = false): Promise<Cycle | TestBatch> {
    if (!owner) throw new Error('Owner token is required');
    return this.transaction(async tx => {
      const store = tx.objectStore(kind); const session = await store.get(id);
      if (!session || session.status === 'abandoned') throw new Error('Session not available for play or review');
      if (session.owner && session.owner !== owner && !takeover) throw new ConflictError('Session is controlled elsewhere');
      const updated = { ...session, owner, revision: session.revision + 1 };
      await store.put(updated as Cycle & TestBatch); return updated;
    });
  }
  async releaseSession(kind: SessionKind, id: string, owner: string, revision: number): Promise<Cycle | TestBatch> {
    return this.transaction(async tx => {
      const store = tx.objectStore(kind); const session = await store.get(id);
      if (!session || session.owner !== owner || session.revision !== revision) throw new ConflictError('Session ownership or revision changed');
      const updated = { ...session, owner: null, revision: revision + 1 };
      await store.put(updated as Cycle & TestBatch); return updated;
    });
  }

  /** Must resolve before exposing a board, including a preview. */
  async expose(puzzleId: string, reason: string, at = Date.now()): Promise<void> {
    if (!reason || !Number.isFinite(at) || at < 0) throw new Error('Invalid exposure');
    await this.transaction(async tx => {
      const content = await tx.objectStore('contents').get(puzzleId);
      if (!content) throw new Error('Missing puzzle content');
      await assertUnreserved(tx, content.puzzle);
      const previous = await tx.objectStore('exposures').get(content.puzzle.positionKey);
      await tx.objectStore('exposures').put(exposureFor(content.puzzle, reason, at, previous));
    });
  }

  /** Persist exposure and the initial attempt before returning content for display. */
  async presentPuzzle(kind: SessionKind, id: string, owner: string, revision: number, attempt: Attempt, at = Date.now()): Promise<{ session: Cycle | TestBatch; puzzle: Puzzle }> {
    return this.transaction(async tx => {
      const store = tx.objectStore(kind); const session = await store.get(id);
      if (!session || session.status !== 'active' || session.owner !== owner || session.revision !== revision) throw new ConflictError('Session ownership or revision changed');
      const ref = session.order[session.cursor];
      if (!ref || attempt.id !== attemptId(kind, id, ref) || attempt.sessionKind !== kind || attempt.sessionId !== id || attempt.puzzleId !== ref || attempt.outcome !== null || attempt.moves.length !== 0 || attempt.stage !== 'solver') throw new Error('Attempt does not match current puzzle');
      const content = await tx.objectStore('contents').get(ref);
      if (!content) throw new Error('Missing puzzle content');
      await assertUnreserved(tx, content.puzzle, kind === 'tests' ? id : undefined);
      const old = await tx.objectStore('attempts').get(attempt.id);
      if (old) throw new ConflictError('Attempt already exists; resume it instead');
      if (kind === 'tests') {
        const exposures = await tx.objectStore('exposures').getAll();
        if (exposures.some(row => row.positionKey === content.puzzle.positionKey || row.sourceIds.includes(content.puzzle.id))) throw new ConflictError('This reserved puzzle is already exposed; abandon the test and create a new batch');
      }
      const previous = await tx.objectStore('exposures').get(content.puzzle.positionKey);
      await tx.objectStore('exposures').put(exposureFor(content.puzzle, kind === 'tests' ? 'test' : 'training', at, previous));
      await tx.objectStore('attempts').add(attempt);
      const updated = { ...session, revision: revision + 1 };
      await store.put(updated as Cycle & TestBatch);
      return { session: updated, puzzle: content.puzzle };
    });
  }

  /** Atomic move/checkpoint/result and optional explicit Next; pass the last observed revision. */
  async commitAttempt(kind: SessionKind, id: string, owner: string, revision: number, attempt: Attempt, advance = false, at = Date.now()): Promise<Cycle | TestBatch> {
    return this.transaction(async tx => {
      const store = tx.objectStore(kind); const session = await store.get(id);
      if (!session || session.status !== 'active' || session.owner !== owner || session.revision !== revision) throw new ConflictError('Session ownership or revision changed');
      const ref = session.order[session.cursor];
      if (!ref || attempt.id !== attemptId(kind, id, ref) || attempt.sessionKind !== kind || attempt.sessionId !== id || attempt.puzzleId !== ref) throw new Error('Attempt does not match current puzzle');
      const old = await tx.objectStore('attempts').get(attempt.id);
      if (!old) throw new Error('Puzzle must be presented before scoring');
      if (old.outcome !== null && (attempt.outcome !== old.outcome || attempt.reason !== old.reason || attempt.failedPly !== old.failedPly || JSON.stringify(attempt.moves) !== JSON.stringify(old.moves) || attempt.solveTime !== old.solveTime || attempt.firstMoveTime !== old.firstMoveTime)) throw new ConflictError('A terminal result cannot be changed');
      if (old.moves.some((move, index) => attempt.moves[index] !== move) || attempt.solveTime < old.solveTime || attempt.reviewTime < old.reviewTime || (old.firstMoveTime !== null && attempt.firstMoveTime !== old.firstMoveTime)) throw new ConflictError('Attempt progress cannot be rolled back');
      if ((attempt.stage === 'success' && attempt.outcome !== 'success') || (attempt.stage === 'failure' && attempt.outcome !== 'failure') || ((attempt.stage === 'solver' || attempt.stage === 'opponent') && attempt.outcome !== null) || ((attempt.stage === 'review' || attempt.stage === 'advanced') && attempt.outcome === null)) throw new Error('Attempt stage contradicts outcome');
      if (advance && attempt.outcome === null) throw new Error('Cannot advance an unfinished attempt');
      const finalResult = session.cursor === session.order.length - 1 && attempt.outcome !== null;
      const cursor = session.cursor + (advance || finalResult ? 1 : 0);
      const complete = cursor === session.order.length;
      await tx.objectStore('attempts').put(attempt);
      const updated = { ...session, cursor, status: complete ? 'complete' as const : 'active' as const, completedAt: complete ? at : null, revision: revision + 1 };
      await store.put(updated as Cycle & TestBatch); return updated;
    });
  }

  /** Update only review time, under session ownership; test review requires a completed batch. */
  async updateReview(kind: SessionKind, id: string, owner: string, revision: number, puzzleId: string, reviewTime: number): Promise<Cycle | TestBatch> {
    if (!Number.isFinite(reviewTime) || reviewTime < 0) throw new Error('Invalid review time');
    return this.transaction(async tx => {
      const store = tx.objectStore(kind); const session = await store.get(id);
      if (!session || session.owner !== owner || session.revision !== revision || session.status === 'abandoned') throw new ConflictError('Session ownership or revision changed');
      if (kind === 'tests' && session.status !== 'complete') throw new Error('Test solutions remain locked until completion');
      const attempts = tx.objectStore('attempts');
      const attempt = await attempts.get(attemptId(kind, id, puzzleId));
      if (!attempt || attempt.outcome === null || reviewTime < attempt.reviewTime) throw new ConflictError('Review requires a terminal result and nondecreasing time');
      await attempts.put({ ...attempt, reviewTime });
      const updated = { ...session, revision: revision + 1 };
      await store.put(updated as Cycle & TestBatch);
      return updated;
    });
  }

  /** Preserve partial outcomes/exposure; only an abandoned test releases its reservations. */
  async abandonTest(id: string, owner: string, revision: number): Promise<TestBatch> {
    return this.transaction(async tx => {
      const store = tx.objectStore('tests'); const session = await store.get(id);
      if (!session || session.status !== 'active' || session.owner !== owner || session.revision !== revision) throw new ConflictError('Session ownership or revision changed');
      const updated: TestBatch = { ...session, status: 'abandoned', owner: null, revision: revision + 1 };
      await store.put(updated); return updated;
    });
  }
  async savePreferences(values: JsonObject): Promise<void> { await this.db.put('preferences', { version: 1, id: 'preferences', values }); }
  async saveMeta(id: string, values: JsonObject): Promise<void> { if (!id) throw new Error('Metadata ID required'); await this.db.put('meta', { version: 1, id, values }); }

  /** Internal restore primitive: validation is performed before this atomic replacement. */
  async replace(snapshot: Snapshot): Promise<void> {
    await this.transaction(async tx => {
      const existing = await tx.objectStore('exposures').getAll();
      const exposures = new Map(snapshot.exposures.map(row => [row.positionKey, row]));
      for (const row of existing) {
        const imported = exposures.get(row.positionKey);
        exposures.set(row.positionKey, imported ? { ...imported, sourceIds: [...new Set([...row.sourceIds, ...imported.sourceIds])], reasons: [...new Set([...row.reasons, ...imported.reasons])], firstSeenAt: Math.min(row.firstSeenAt, imported.firstSeenAt) } : row);
      }
      for (const name of STORE_NAMES) await tx.objectStore(name).clear();
      for (const row of snapshot.contents) await tx.objectStore('contents').put(row);
      for (const row of snapshot.packs) await tx.objectStore('packs').put(row);
      for (const row of snapshot.sets) await tx.objectStore('sets').put(row);
      for (const row of snapshot.cycles) await tx.objectStore('cycles').put({ ...row, owner: null, revision: row.revision + 1 });
      for (const row of snapshot.tests) await tx.objectStore('tests').put({ ...row, owner: null, revision: row.revision + 1 });
      for (const row of snapshot.attempts) await tx.objectStore('attempts').put(row);
      for (const row of exposures.values()) await tx.objectStore('exposures').put(row);
      for (const row of snapshot.preferences) await tx.objectStore('preferences').put(row);
      for (const row of snapshot.meta) await tx.objectStore('meta').put(row);
    });
  }
}

/** IndexedDB version errors are surfaced, never reset or silently deleted. */
export async function openStore(name = DATABASE_NAME): Promise<PatternStore> {
  const db = await openDB<PatternDB>(name, DATABASE_VERSION, {
    upgrade(database, oldVersion) {
      if (oldVersion < 1) for (const store of STORE_NAMES) database.createObjectStore(store, { keyPath: store === 'exposures' ? 'positionKey' : 'id' });
    },
  });
  return new PatternStore(db);
}
