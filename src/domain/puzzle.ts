import { Chess } from 'chess.js';
import type { Puzzle } from './types';

/** Motifs are ordered deliberately; length, phase and outcome tags are not motifs. */
export const MOTIF_PRIORITY = [
  'fork', 'pin', 'skewer', 'discoveredAttack', 'doubleCheck', 'deflection',
  'attraction', 'interference', 'clearance', 'sacrifice', 'trappedPiece',
  'hangingPiece', 'exposedKing', 'backRankMate', 'smotheredMate', 'arabianMate',
  'anastasiaMate', 'bodenMate', 'doubleBishopMate', 'dovetailMate', 'hookMate',
  'vukovicMate', 'attackingF2F7', 'capturingDefender', 'defensiveMove',
  'intermezzo', 'quietMove', 'xRayAttack', 'zugzwang', 'advancedPawn',
  'promotion', 'underPromotion', 'enPassant', 'castling', 'kingsideAttack',
  'queensideAttack',
] as const;
export const TAXONOMY_VERSION = '1';

export function primaryTheme(themes: readonly string[]): string {
  return MOTIF_PRIORITY.find((theme) => themes.includes(theme)) ?? 'other';
}

/** Rule state only. chess.js emits an en-passant square only when a legal capture exists. */
export function canonicalPosition(fen: string): string {
  const chess = new Chess(fen);
  return chess.fen().split(' ').slice(0, 4).join(' ');
}

export interface SourcePuzzleRow {
  PuzzleId: string; FEN: string; Moves: string; Rating: string;
  RatingDeviation: string; Popularity: string; NbPlays: string;
  Themes: string; GameUrl: string; OpeningTags?: string;
}

function numberField(value: string, name: string): number {
  if (!/^-?\d+$/.test(value)) throw new Error(`invalid ${name}`);
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new Error(`invalid ${name}`);
  return result;
}

type PuzzleReplay = (fen: string, moves: readonly string[]) => string;

function replayWithChessJs(fen: string, moves: readonly string[]): string {
  const chess = new Chess(fen);
  let startFen = '';
  for (let index = 0; index < moves.length; index++) {
    const uci = moves[index];
    try {
      if (!chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })) throw new Error('illegal move');
    } catch {
      throw new Error(`illegal move at ply ${index + 1}`);
    }
    if (index === 0) startFen = chess.fen();
  }
  return startFen;
}

/** Normalize and validate every source move, including the opponent setup move. */
export function normalizePuzzle(row: SourcePuzzleRow, sourceVersion: string, replay: PuzzleReplay = replayWithChessJs): Puzzle {
  if (!row.PuzzleId || !/^[A-Za-z0-9]+$/.test(row.PuzzleId)) throw new Error('invalid puzzle id');
  if (!sourceVersion || !row.FEN || !row.GameUrl || !/^https:\/\/lichess\.org\//.test(row.GameUrl)) throw new Error('invalid source metadata');
  const rating = numberField(row.Rating, 'rating');
  const ratingDeviation = numberField(row.RatingDeviation, 'rating deviation');
  const popularity = numberField(row.Popularity, 'popularity');
  const plays = numberField(row.NbPlays, 'plays');
  if (rating < 0 || ratingDeviation < 0 || popularity < -100 || popularity > 100 || plays < 0) throw new Error('invalid rating metadata');
  const moves = row.Moves.trim().split(/\s+/);
  if (moves.length < 2 || moves.length % 2 !== 0 || moves.some((move) => !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move))) throw new Error('invalid move sequence');
  const startFen = replay(row.FEN, moves);
  const themes = row.Themes.trim() ? row.Themes.trim().split(/\s+/) : [];
  const openingTags = row.OpeningTags?.trim() ? row.OpeningTags.trim().split(/\s+/) : [];
  const phase = ['opening', 'middlegame', 'endgame'].find((tag) => themes.includes(tag)) ?? 'unknown';
  return {
    id: row.PuzzleId, sourceVersion, fen: row.FEN, setupMove: moves[0], startFen,
    moves: moves.slice(1), rating, ratingDeviation, popularity, plays, themes, phase,
    solverMoves: Math.ceil((moves.length - 1) / 2), openingTags, gameUrl: row.GameUrl,
    positionKey: startFen.split(' ').slice(0, 4).join(' '), primaryTheme: primaryTheme(themes),
  };
}
