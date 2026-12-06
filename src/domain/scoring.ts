import { Chess, type Square, type PieceSymbol } from 'chess.js';
import type { Puzzle } from './types';

export type Outcome = 'active' | 'success' | 'failure';
export interface AttemptState {
  fen: string;
  /** Number of solution plies already played, excluding the setup move. */
  ply: number;
  outcome: Outcome;
  reason?: 'wrong-move' | 'gave-up';
  failedMove?: string;
  reviewFen?: string;
}

export function startAttempt(puzzle: Puzzle): AttemptState {
  const chess = new Chess(puzzle.fen);
  playUci(chess, puzzle.setupMove);
  if (chess.fen() !== puzzle.startFen) throw new Error(`Puzzle ${puzzle.id} has inconsistent setup`);
  return { fen: chess.fen(), ply: 0, outcome: 'active' };
}

function playUci(chess: Chess, uci: string) {
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw new Error(`Invalid move ${uci}`);
  return chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
}

export function submitMove(puzzle: Puzzle, state: AttemptState, from: Square, to: Square, promotion?: PieceSymbol): AttemptState {
  if (state.outcome !== 'active') return state;
  const chess = new Chess(state.fen);
  let move;
  try { move = chess.move({ from, to, promotion }); } catch { return state; }
  if (!move) return state;
  const uci = `${move.from}${move.to}${move.promotion ?? ''}`;
  if (uci !== puzzle.moves[state.ply] && !chess.isCheckmate()) {
    return { ...state, outcome: 'failure', reason: 'wrong-move', failedMove: uci, reviewFen: state.fen };
  }
  let ply = state.ply + 1;
  if (chess.isCheckmate() || ply >= puzzle.moves.length) return { fen: chess.fen(), ply, outcome: 'success' };
  playUci(chess, puzzle.moves[ply]);
  ply += 1;
  return { fen: chess.fen(), ply, outcome: ply >= puzzle.moves.length ? 'success' : 'active' };
}

export function giveUp(state: AttemptState): AttemptState {
  if (state.outcome !== 'active') return state;
  return { ...state, outcome: 'failure', reason: 'gave-up', reviewFen: state.fen };
}

/** Return the correct continuation positions beginning immediately before the mistake. */
export function solutionPositions(puzzle: Puzzle, state: AttemptState): string[] {
  const chess = new Chess(state.reviewFen ?? state.fen);
  const result = [chess.fen()];
  for (const move of puzzle.moves.slice(state.ply)) {
    playUci(chess, move);
    result.push(chess.fen());
  }
  return result;
}

export function cycleOrder(ids: readonly string[], previous: readonly string[] = []): string[] {
  const order = [...ids];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  if (order.length > 1 && order.every((id, i) => id === previous[i])) [order[0], order[1]] = [order[1], order[0]];
  return order;
}
