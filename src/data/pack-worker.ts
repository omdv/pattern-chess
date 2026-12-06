import { normalizePuzzle } from '../domain/puzzle';
import type { Puzzle } from '../domain/types';

const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 10000;
const stringList = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 1000 && value.every(text) && new Set(value).size === value.length;
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function validatePuzzle(value: unknown): asserts value is Puzzle {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid puzzle record');
  const p = value as Record<string, unknown>;
  if (!text(p.id) || !text(p.sourceVersion) || !text(p.fen) || !text(p.setupMove) || !text(p.startFen) || !text(p.positionKey) || !text(p.phase) || !text(p.primaryTheme) || !text(p.gameUrl) || !stringList(p.themes) || !stringList(p.openingTags) || !Array.isArray(p.moves) || !p.moves.length || p.moves.length > 1000 || !p.moves.every(text) || !integer(p.rating) || !integer(p.ratingDeviation) || !integer(p.plays) || !integer(p.solverMoves) || typeof p.popularity !== 'number' || !Number.isSafeInteger(p.popularity) || p.popularity < -100 || p.popularity > 100) throw new Error('Invalid puzzle metadata');
  const normalized = normalizePuzzle({ PuzzleId: p.id, FEN: p.fen, Moves: [p.setupMove, ...p.moves].join(' '), Rating: String(p.rating), RatingDeviation: String(p.ratingDeviation), Popularity: String(p.popularity), NbPlays: String(p.plays), Themes: p.themes.join(' '), OpeningTags: p.openingTags.join(' '), GameUrl: p.gameUrl }, p.sourceVersion);
  if (normalized.startFen !== p.startFen || normalized.positionKey !== p.positionKey || normalized.solverMoves !== p.solverMoves || normalized.phase !== p.phase || normalized.primaryTheme !== p.primaryTheme || JSON.stringify(normalized.themes) !== JSON.stringify(p.themes) || JSON.stringify(normalized.openingTags) !== JSON.stringify(p.openingTags)) throw new Error('Inconsistent puzzle metadata');
}

self.onmessage = async (event: MessageEvent<{ url: string; sha256: string }>) => {
  try {
    const { url, sha256 } = event.data;
    if (!text(url) || !/^[a-fA-F0-9]{64}$/.test(sha256)) throw new Error('Invalid pack request');
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Pack download failed (HTTP ${response.status})`);
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > 2 * 1024 * 1024) throw new Error('Pack exceeds the 2 MiB limit');
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
    if (hash !== sha256.toLowerCase()) throw new Error('Pack checksum mismatch');
    const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!Array.isArray(data) || !data.length) throw new Error('Pack must contain puzzles');
    const ids = new Set<string>();
    const positions = new Set<string>();
    for (const puzzle of data) {
      validatePuzzle(puzzle);
      if (ids.has(puzzle.id) || positions.has(puzzle.positionKey)) throw new Error('Duplicate puzzle identity or position in pack');
      ids.add(puzzle.id);
      positions.add(puzzle.positionKey);
    }
    self.postMessage({ data });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
