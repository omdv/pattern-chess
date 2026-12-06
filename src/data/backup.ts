import { Chess, type PieceSymbol, type Square } from 'chess.js';
import type { Puzzle } from '../domain/types';
import { giveUp, startAttempt, submitMove } from '../domain/scoring';
import { attemptId, contentId, type Attempt, type Cycle, type Exposure, type PatternStore, type Snapshot, type TestBatch, type TrainingSet } from './store';

export const BACKUP_VERSION = 1;
export interface Backup { format: 'pattern-chess'; version: 1; exportedAt: number; data: Snapshot }
export interface BackupSummary { sets: number; cycles: number; tests: number; attempts: number; positions: number; puzzles: number; packs: number }

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 10000;
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const duration = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 100000 && value.every(text) && new Set(value).size === value.length;
const json = (value: unknown, depth = 0): boolean => {
  if (depth > 30) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= 100000 && value.every(item => json(item, depth + 1));
  return object(value) && Object.keys(value).length <= 10000 && Object.values(value).every(item => json(item, depth + 1));
};
function fail(message: string): never { throw new Error(`Invalid backup: ${message}`); }
function metadata(value: unknown): boolean { return object(value) && json(value); }
function records(value: unknown, name: string): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length > 100000 || !value.every(object)) fail(`${name} must be a bounded record array`);
  return value;
}
function unique(rows: Record<string, unknown>[], key: string, name: string): void {
  const seen = new Set<string>();
  for (const row of rows) {
    const id = row[key];
    if (!text(id) || seen.has(id) || row.version !== 1) fail(`${name} has an invalid or duplicate ${key}`);
    seen.add(id);
  }
}

/** Full chess replay verifies both setup and stored solver continuation. */
function validatePuzzle(value: unknown): asserts value is Puzzle {
  if (!object(value) || !text(value.id) || !text(value.sourceVersion) || !text(value.fen) || !text(value.startFen) || !text(value.positionKey) || !text(value.phase) || !text(value.primaryTheme) || !text(value.gameUrl) || !/^https:\/\/lichess\.org\//.test(value.gameUrl) || !strings(value.themes) || !strings(value.openingTags) || !integer(value.rating) || !integer(value.ratingDeviation) || !integer(value.plays) || typeof value.popularity !== 'number' || !Number.isSafeInteger(value.popularity) || value.popularity < -100 || value.popularity > 100 || !integer(value.solverMoves) || !Array.isArray(value.moves) || !value.moves.length || value.moves.length > 1000) fail('malformed puzzle metadata');
  const moves = [value.setupMove, ...value.moves];
  if (moves.length % 2 !== 0 || !moves.every(move => typeof move === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move))) fail('invalid puzzle move');
  try {
    const chess = new Chess(value.fen);
    for (let i = 0; i < moves.length; i++) {
      const move = moves[i] as string;
      chess.move({ from: move.slice(0, 2), to: move.slice(2, 4), promotion: move[4] });
      if (i === 0 && (chess.fen() !== value.startFen || chess.fen().split(' ').slice(0, 4).join(' ') !== value.positionKey)) fail('puzzle start position does not match setup');
    }
  } catch { fail('illegal puzzle position or continuation'); }
  if (value.solverMoves !== Math.ceil(value.moves.length / 2)) fail('incorrect solver move count');
}

/** Parses and validates without modifying local data. Suitable for a replacement summary. */
export async function validateBackup(input: string | unknown): Promise<Backup> {
  let raw: unknown;
  try { raw = typeof input === 'string' ? JSON.parse(input) : structuredClone(input); }
  catch { fail('not valid JSON data'); }
  if (!object(raw) || raw.format !== 'pattern-chess' || raw.version !== BACKUP_VERSION || !integer(raw.exportedAt) || !object(raw.data)) fail('unsupported format or version');
  const data = raw.data;
  const contents = records(data.contents, 'contents'); const packs = records(data.packs, 'packs');
  const sets = records(data.sets, 'sets'); const cycles = records(data.cycles, 'cycles'); const tests = records(data.tests, 'tests');
  const attempts = records(data.attempts, 'attempts'); const exposures = records(data.exposures, 'exposures');
  const preferences = records(data.preferences, 'preferences'); const meta = records(data.meta, 'meta');
  for (const [rows, key, name] of [[contents, 'id', 'content'], [packs, 'id', 'pack'], [sets, 'id', 'set'], [cycles, 'id', 'cycle'], [tests, 'id', 'test'], [attempts, 'id', 'attempt'], [exposures, 'positionKey', 'exposure'], [preferences, 'id', 'preferences'], [meta, 'id', 'metadata']] as const) unique(rows, key, name);
  const puzzleMap = new Map<string, Puzzle>();
  for (const row of contents) {
    validatePuzzle(row.puzzle);
    if (await contentId(row.puzzle) !== row.id) fail('puzzle content hash mismatch');
    puzzleMap.set(row.id as string, row.puzzle);
  }
  const refs = (value: unknown): value is string[] => strings(value) && value.length > 0 && value.every(id => puzzleMap.has(id));
  for (const row of packs) if (!text(row.catalogVersion) || !text(row.hash) || !refs(row.puzzleIds) || !metadata(row.metadata)) fail('malformed pack or missing content');
  const setMap = new Map<string, TrainingSet>();
  for (const row of sets) {
    if (!text(row.name) || !refs(row.puzzleIds) || !metadata(row.recipe) || !metadata(row.allocation) || typeof row.seed !== 'string' || !text(row.catalogVersion) || !text(row.policyVersion) || !integer(row.createdAt) || !(row.startedAt === null || integer(row.startedAt))) fail('malformed set or missing content');
    if (new Set(row.puzzleIds.map(id => puzzleMap.get(id)!.positionKey)).size !== row.puzzleIds.length) fail('duplicate positions in a set');
    setMap.set(row.id as string, row as unknown as TrainingSet);
  }
  const sessionMap = new Map<string, Cycle | TestBatch>();
  const activeCycles = new Set<string>();
  const activeIds = new Set<string>(); const activePositions = new Set<string>();
  for (const [kind, rows] of [['cycles', cycles], ['tests', tests]] as const) for (const row of rows) {
    if (!text(row.setId) || !setMap.has(row.setId) || !refs(row.order) || !integer(row.cursor) || row.cursor > row.order.length || !['active', 'complete', 'abandoned'].includes(row.status as string) || !integer(row.createdAt) || !(row.completedAt === null || integer(row.completedAt)) || !metadata(row.settings) || !integer(row.revision) || !(row.owner === null || text(row.owner))) fail(`malformed ${kind} session`);
    if (new Set(row.order.map(id => puzzleMap.get(id)!.positionKey)).size !== row.order.length) fail('duplicate positions in a session');
    if ((row.status === 'complete') !== (row.cursor === row.order.length && row.completedAt !== null) || (row.status !== 'complete' && row.completedAt !== null)) fail('inconsistent session completion');
    if (row.status === 'active' && row.cursor >= row.order.length) fail('active session has no current puzzle');
    if (kind === 'cycles') {
      if (!integer(row.number) || row.number < 1 || row.status === 'abandoned') fail('invalid cycle');
      const members = setMap.get(row.setId)!.puzzleIds;
      if (members.length !== row.order.length || row.order.some(id => !members.includes(id))) fail('cycle membership mismatch');
      if (row.status === 'active') { if (activeCycles.has(row.setId)) fail('multiple active cycles'); activeCycles.add(row.setId); }
    } else {
      if (!text(row.matchingPolicy) || !metadata(row.composition)) fail('invalid test');
      if (row.status === 'active') for (const ref of row.order) {
        const puzzle = puzzleMap.get(ref)!;
        if (activeIds.has(puzzle.id) || activePositions.has(puzzle.positionKey)) fail('overlapping test reservations');
        activeIds.add(puzzle.id); activePositions.add(puzzle.positionKey);
      }
    }
    sessionMap.set(JSON.stringify([kind, row.id]), row as unknown as Cycle | TestBatch);
  }
  for (const row of exposures) if (!strings(row.sourceIds) || !row.sourceIds.length || !integer(row.firstSeenAt) || !strings(row.reasons) || !row.reasons.length) fail('malformed exposure');
  const exposureMap = new Map(exposures.map(row => [row.positionKey, row as unknown as Exposure]));
  const attemptMap = new Map<string, Attempt>();
  for (const row of attempts) {
    if ((row.sessionKind !== 'cycles' && row.sessionKind !== 'tests') || !text(row.sessionId) || !text(row.puzzleId) || row.id !== attemptId(row.sessionKind, row.sessionId, row.puzzleId) || !Array.isArray(row.moves) || row.moves.length > 1000 || !row.moves.every(move => typeof move === 'string' && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move)) || !['solver', 'opponent', 'success', 'failure', 'review', 'advanced'].includes(row.stage as string) || ![null, 'success', 'failure'].includes(row.outcome as null | string) || !(row.reason === null || text(row.reason)) || !(row.failedPly === null || integer(row.failedPly)) || !(row.firstMoveTime === null || duration(row.firstMoveTime)) || !duration(row.solveTime) || !duration(row.reviewTime) || !metadata(row.checkpoint)) fail('malformed attempt');
    const session = sessionMap.get(JSON.stringify([row.sessionKind, row.sessionId]));
    const puzzle = puzzleMap.get(row.puzzleId);
    if (!session || !puzzle || !session.order.includes(row.puzzleId)) fail('attempt references missing session or puzzle');
    const exposure = exposureMap.get(puzzle.positionKey);
    if (!exposure || !exposure.sourceIds.includes(puzzle.id)) fail('presented puzzle missing exposure');
    if ((row.stage === 'success' && row.outcome !== 'success') || (row.stage === 'failure' && row.outcome !== 'failure') || ((row.stage === 'solver' || row.stage === 'opponent') && row.outcome !== null) || ((row.stage === 'review' || row.stage === 'advanced') && row.outcome === null)) fail('attempt stage contradicts outcome');
    let state = startAttempt(puzzle);
    for (const move of row.moves as string[]) {
      const next = submitMove(puzzle, state, move.slice(0, 2) as Square, move.slice(2, 4) as Square, move[4] as PieceSymbol | undefined);
      if (next === state) fail('attempt contains an illegal or extra move');
      state = next;
    }
    if (row.reason === 'gave-up' && state.outcome === 'active') state = giveUp(state);
    if ((row.outcome ?? 'active') !== state.outcome || (state.reason ?? null) !== row.reason || (state.outcome === 'failure' ? state.ply : null) !== row.failedPly) fail('attempt outcome does not match its moves');
    attemptMap.set(row.id as string, row as unknown as Attempt);
  }
  for (const [kind, rows] of [['cycles', cycles], ['tests', tests]] as const) for (const rawSession of rows) {
    const session = rawSession as unknown as Cycle | TestBatch;
    for (let i = 0; i < session.order.length; i++) {
      const attempt = attemptMap.get(attemptId(kind, session.id, session.order[i]));
      if (i < session.cursor && (!attempt || attempt.outcome === null)) fail('missing completed attempt');
      if (i > session.cursor && attempt) fail('attempt beyond session cursor');
    }
  }
  if (preferences.length > 1 || preferences.some(row => row.id !== 'preferences' || !metadata(row.values)) || meta.some(row => !metadata(row.values))) fail('malformed preferences or metadata');
  return raw as unknown as Backup;
}

/** All records and pinned payloads are included; optional packs may also be included. */
export async function exportBackup(store: PatternStore): Promise<string> {
  const backup: Backup = { format: 'pattern-chess', version: BACKUP_VERSION, exportedAt: Date.now(), data: await store.snapshot() };
  return JSON.stringify(backup);
}
export function summarizeBackup(backup: Backup): BackupSummary {
  const data = backup.data;
  return { sets: data.sets.length, cycles: data.cycles.length, tests: data.tests.length, attempts: data.attempts.length, positions: data.exposures.length, puzzles: data.contents.length, packs: data.packs.length };
}
/** Explicit confirmation is mandatory; validation and integrity checking precede atomic replacement. */
export async function importBackup(store: PatternStore, input: string | unknown, confirmed: boolean): Promise<BackupSummary> {
  if (!confirmed) throw new Error('Confirm replacement of local progress before importing');
  const backup = await validateBackup(input);
  await store.replace(backup.data);
  return summarizeBackup(backup);
}
