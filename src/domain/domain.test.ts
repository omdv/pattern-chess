import test from 'node:test';
import assert from 'node:assert/strict';
import { Chess, type Square, type PieceSymbol } from 'chess.js';
import { normalizePuzzle, canonicalPosition } from './puzzle';
import { startAttempt, submitMove, giveUp, solutionPositions, cycleOrder } from './scoring';
import { selectTrainingSet, selectUnseenBatch } from './selection';
import { summarizeAttempts, summarizeThemes, wilson95 } from './metrics';
import { AttemptTimer } from './timing';
import { reminderDue } from './reminders';
import type { Puzzle } from './types';
import { replayCatalogLine } from '../../scripts/fast-replay';

const source = { PuzzleId: '00sHx', FEN: 'q3k1nr/1pp1nQpp/3p4/1P2p3/4P3/B1PP1b2/B5PP/5K2 b k - 0 17', Moves: 'e8d7 a2e6 d7d8 f7f8', Rating: '1760', RatingDeviation: '80', Popularity: '83', NbPlays: '72', Themes: 'mate mateIn2 middlegame short', GameUrl: 'https://lichess.org/yyznGmXs/black#34' };
const puzzle = normalizePuzzle(source, 'snapshot');
function make(id: string, tags: string[], rating = 1500): Puzzle {
  return { ...puzzle, id, positionKey: `position-${id}`, rating, themes: tags, primaryTheme: tags[0] || 'other' };
}

test('Lichess setup is applied before solver move and malformed lines are rejected', () => {
  const chess = new Chess(source.FEN); chess.move('Kd7');
  assert.equal(puzzle.startFen, chess.fen());
  assert.deepEqual(puzzle.moves, ['a2e6', 'd7d8', 'f7f8']);
  assert.equal(puzzle.solverMoves, 2);
  assert.deepEqual(normalizePuzzle(source, 'snapshot', replayCatalogLine), puzzle);
  assert.throws(() => normalizePuzzle({ ...source, Moves: 'e8d7 a2a8' }, 'snapshot'));
  assert.throws(() => normalizePuzzle({ ...source, Moves: 'e8d7 a2a8' }, 'snapshot', replayCatalogLine));
  assert.throws(() => normalizePuzzle({ ...source, Moves: 'e8d7 a2e6 d7d8' }, 'snapshot'));
  assert.equal(canonicalPosition(puzzle.startFen), canonicalPosition(puzzle.startFen.replace(/\d+ \d+$/, '42 99')));
});

test('canonical positions distinguish legal en passant but ignore impossible rights', () => {
  const legal = '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2';
  const pinned = 'k3r3/8/8/3pP3/8/8/8/4K3 w - d6 0 2';
  assert.notEqual(canonicalPosition(legal), canonicalPosition(legal.replace(' d6 ', ' - ')));
  assert.equal(canonicalPosition(pinned), canonicalPosition(pinned.replace(' d6 ', ' - ')));
});

test('scoring locks an incorrect legal move and produces a replayable solution', () => {
  const initial = startAttempt(puzzle);
  const invalid = submitMove(puzzle, initial, 'a2', 'a8');
  assert.equal(invalid, initial);
  const wrong = submitMove(puzzle, initial, 'a2', 'b1');
  assert.equal(wrong.outcome, 'failure');
  assert.equal(submitMove(puzzle, wrong, 'a2', 'e6'), wrong);
  assert.equal(solutionPositions(puzzle, wrong).length, 4);
  assert.equal(giveUp(initial).reason, 'gave-up');
  const first = submitMove(puzzle, initial, 'a2', 'e6');
  assert.equal(first.outcome, 'active');
  assert.equal(submitMove(puzzle, first, 'f7', 'e8').outcome, 'failure');
  assert.equal(submitMove(puzzle, first, 'f7', 'f8').outcome, 'success');
});

test('castling, en passant, and underpromotion are scored as legal moves', () => {
  const cases = [
    { fen: 'r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1', setup: 'e8d7', solution: 'e1g1' },
    { fen: '4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1', setup: 'd7d5', solution: 'e5d6' },
    { fen: '4k3/P7/8/8/8/8/8/4K3 b - - 0 1', setup: 'e8d7', solution: 'a7a8n' },
  ];
  for (const item of cases) {
    const row = { ...source, FEN: item.fen, Moves: `${item.setup} ${item.solution}` };
    const current = normalizePuzzle(row, 'fixture');
    assert.deepEqual(normalizePuzzle(row, 'fixture', replayCatalogLine), current);
    const state = startAttempt(current);
    const move = item.solution;
    const result = submitMove(current, state, move.slice(0, 2) as Square, move.slice(2, 4) as Square, move[4] as PieceSymbol | undefined);
    assert.equal(result.outcome, 'success', move);
  }
});

test('any alternate immediate checkmate succeeds', () => {
  const alternate = normalizePuzzle({ ...source, FEN: 'k1K5/p1Q5/8/8/8/8/8/8 b - - 0 1', Moves: 'a7a6 c7b8' }, 'fixture');
  assert.equal(submitMove(alternate, startAttempt(alternate), 'c7', 'b7').outcome, 'success');
});

test('combined filters preserve inclusive rating and move boundaries with exclusion precedence', () => {
  const low = { ...make('low', ['fork'], 1400), phase: 'endgame', solverMoves: 1 };
  const high = { ...make('high', ['fork'], 1600), phase: 'endgame', solverMoves: 3 };
  const excluded = { ...make('excluded', ['fork', 'pin'], 1500), phase: 'endgame', solverMoves: 2 };
  const outside = { ...make('outside', ['fork'], 1601), phase: 'endgame', solverMoves: 2 };
  const wrongPhase = { ...make('phase', ['fork'], 1500), phase: 'opening', solverMoves: 2 };
  const filters = { minRating: 1400, maxRating: 1600, includeThemes: ['fork'], excludeThemes: ['pin'], phases: ['endgame'], minSolverMoves: 1, maxSolverMoves: 3 };
  const result = selectTrainingSet([low, high, excluded, outside, wrongPhase], { size: 2, seed: 1, filters });
  assert.equal(result.eligibleCount, 2);
  assert.deepEqual(new Set(result.puzzles.map(item => item.id)), new Set(['low', 'high']));
});

test('balanced selection uses unique puzzles and detects overlapping quota shortages', () => {
  const a = make('a', ['fork', 'pin']); const b = make('b', ['fork']);
  const selection = selectTrainingSet([a, b], { size: 2, seed: 42, filters: {}, themeWeights: [{ id: 'fork', weight: 50 }, { id: 'pin', weight: 50 }] });
  assert.equal(selection.ok, true);
  assert.equal(selection.allocations.find(x => x.bucket === 'pin')?.puzzle.id, 'a');
  assert.equal(new Set(selection.puzzles.map(x => x.id)).size, 2);
  const alias = { ...a, id: 'alias' };
  const duplicate = selectTrainingSet([a, alias], { size: 2, seed: 42, filters: {} });
  assert.equal(duplicate.eligibleCount, 1);
  assert.equal(duplicate.ok, false);
  const shortage = selectTrainingSet([a], { size: 2, seed: 42, filters: {}, themeWeights: [{ id: 'fork', weight: 50 }, { id: 'pin', weight: 50 }] });
  assert.equal(shortage.ok, false);
  assert.equal(shortage.puzzles.length, 0);
  const again = selectTrainingSet([a, b], { size: 2, seed: 42, filters: {}, themeWeights: [{ id: 'fork', weight: 50 }, { id: 'pin', weight: 50 }] });
  assert.deepEqual(again.allocations.map(item => [item.puzzle.id, item.bucket]), selection.allocations.map(item => [item.puzzle.id, item.bucket]));
  const conflicting = selectTrainingSet([a, b], { size: 1, seed: 1, filters: { includeThemes: ['fork'], excludeThemes: ['fork'] } });
  assert.equal(conflicting.ok, false);
  assert.equal(conflicting.eligibleCount, 0);
});

test('unseen selection excludes exposed positions and respects joint matching', () => {
  const trained = make('train', ['fork']);
  const fresh = make('fresh', ['fork']);
  const seen = make('seen', ['fork']);
  const result = selectUnseenBatch([trained, fresh, seen], { size: 1, seed: 1, filters: { minRating: 1400, maxRating: 1600 }, training: [{ puzzle: trained }], balanced: false, excludedPositionKeys: [seen.positionKey] });
  assert.equal(result.ok, true);
  assert.deepEqual(result.puzzles.map(p => p.id), ['fresh']);
});

test('unseen joint buckets never widen rating, length, or exposure rules', () => {
  const trainedFork = { ...make('trained-fork', ['fork'], 1500), solverMoves: 1 };
  const trainedPin = { ...make('trained-pin', ['pin'], 1700), solverMoves: 2 };
  const fork = { ...make('fresh-fork', ['fork'], 1500), solverMoves: 1 };
  const pin = { ...make('fresh-pin', ['pin'], 1700), solverMoves: 2 };
  const alias = { ...fork, id: 'new-alias' };
  const wrongLength = { ...make('wrong-length', ['pin'], 1700), solverMoves: 4 };
  const options = { size: 2, seed: 17, filters: { minRating: 1400, maxRating: 1800 }, training: [{ puzzle: trainedFork }, { puzzle: trainedPin }], balanced: false };
  const result = selectUnseenBatch([fork, pin, alias, wrongLength], options);
  assert.equal(result.ok, true);
  assert.equal(result.puzzles.length, 2);
  assert.equal(new Set(result.puzzles.map(p => p.positionKey)).size, 2);
  assert.equal(result.quotas.reduce((sum, quota) => sum + quota.count, 0), 2);
  const shortage = selectUnseenBatch([fork, alias, wrongLength], options);
  assert.equal(shortage.ok, false);
  assert.equal(shortage.puzzles.length, 0);
  assert.ok(shortage.shortages.length > 0);
});

test('accuracy, overlapping themes and percentiles preserve denominators', () => {
  const p = make('both', ['fork', 'pin']);
  const records = [{ puzzle: p, outcome: 'success' as const, solveTime: 2000, firstMoveTime: 800, reviewTime: 0 }, { puzzle: p, outcome: 'failure' as const, solveTime: 1000, firstMoveTime: null, reviewTime: 3000 }, { puzzle: p, outcome: null, solveTime: 50, firstMoveTime: null, reviewTime: 0 }];
  const summary = summarizeAttempts(records);
  assert.equal(summary.accuracy, 0.5);
  assert.equal(summary.active, 1);
  assert.equal(summary.solveTime.median, 1500);
  assert.equal(summary.solveTime.p90, 2000);
  assert.equal(summary.firstMoveTime.count, 1);
  assert.deepEqual(summarizeThemes(records).map(x => [x.theme, x.attempts, x.uniquePuzzles]), [['fork', 2, 1], ['pin', 2, 1]]);
  assert.equal(wilson95(0, 0), null);
  assert.ok(wilson95(1, 2)!.lower < 0.5);
  assert.equal(summarizeAttempts([]).accuracy, null);
  assert.ok(wilson95(0, 10)!.upper > 0);
  assert.ok(wilson95(10, 10)!.lower < 1);
});

test('timing excludes paused and review intervals from solving', () => {
  let time = 0; const clock = new AttemptTimer(undefined, () => time);
  clock.start('solve'); time = 1000; clock.firstMove(); time = 1500; clock.pause();
  time = 9000; clock.start('review'); time = 11000; const result = clock.pause();
  assert.deepEqual(result, { solveMs: 1500, firstMoveMs: 1000, reviewMs: 2000 });
  assert.notDeepEqual(cycleOrder(['a', 'b'], ['a', 'b']), ['a', 'b']);
  assert.deepEqual(cycleOrder(['a'], ['a']), ['a']);
});

test('active time excludes simulated persistence, animation, background and review intervals', () => {
  let time = 0; const clock = new AttemptTimer(undefined, () => time);
  clock.start('solve'); time = 100; clock.firstMove(); clock.pause();
  time = 1100; clock.start('solve'); time = 1200; clock.pause();
  time = 1500; clock.start('solve'); time = 1600; clock.pause();
  time = 2600; clock.start('review'); time = 3100;
  assert.deepEqual(clock.pause(), { solveMs: 300, firstMoveMs: 100, reviewMs: 500 });
});

test('cycle reminders are optional and anchored to configuration time', () => {
  assert.equal(reminderDue(5, 3, 0, 0), null);
  assert.equal(reminderDue(4, 3, 0, 2), null);
  assert.equal(reminderDue(5, 3, 0, 2), 1);
  assert.equal(reminderDue(5, 3, 1, 2), null);
  assert.equal(reminderDue(7, 3, 1, 2), 2);
});
