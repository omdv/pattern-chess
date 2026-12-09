import { useEffect, useRef, useState } from 'react';
import { Chess, type PieceSymbol, type Square } from 'chess.js';
import { attemptId, ConflictError, type Attempt, type Cycle, type PatternStore, type SessionKind, type TestBatch } from '../data/store';
import { giveUp, startAttempt, submitMove, type AttemptState } from '../domain/scoring';
import { AttemptTimer } from '../domain/timing';
import type { Puzzle } from '../domain/types';
import { Board } from '../ui/Board';
import './session.css';

export interface SessionProps {
  store: PatternStore;
  kind: SessionKind;
  sessionId: string;
  setLabels?: ReadonlyMap<string, string>;
  initialReviewPuzzleId?: string;
  onExit: () => void;
  onChange: () => Promise<void>;
  settings?: {
    palette?: 'brown' | 'blue';
    pieceSet?: 'cburnett' | 'merida';
    coordinates?: boolean;
    animationMs?: number;
    showTimer?: boolean;
  };
}

type SessionRecord = Cycle | TestBatch;
type ReviewItem = { puzzle: Puzzle; attempt: Attempt; state: AttemptState };
type Runtime = {
  session: SessionRecord | null;
  attempt: Attempt | null;
  puzzle: Puzzle | null;
  state: AttemptState | null;
  timer: AttemptTimer | null;
  busy: boolean;
  animating: boolean;
  error: string | null;
  controlled: boolean;
  retry: (() => Promise<void>) | null;
  report: ReviewItem[] | null;
  reportReview: number | null;
  reviewIndex: number;
  playing: boolean;
  confirmAbandon: boolean;
  disposed: boolean;
  checkpoint: Promise<void> | null;
  checkpointRetry: (() => Promise<void>) | null;
  outcomes: Map<string, 'success' | 'failure'>;
};

function replay(puzzle: Puzzle, attempt: Attempt): AttemptState {
  let state = startAttempt(puzzle);
  for (const move of attempt.moves) {
    const next = submitMove(puzzle, state, move.slice(0, 2) as Square, move.slice(2, 4) as Square, move[4] as PieceSymbol | undefined);
    if (next === state) throw new Error('The saved attempt contains an invalid move.');
    state = next;
  }
  if (attempt.reason === 'gave-up' && state.outcome === 'active') state = giveUp(state);
  if ((attempt.outcome ?? 'active') !== state.outcome) throw new Error('The saved attempt does not match its outcome.');
  return state;
}

function newAttempt(kind: SessionKind, sessionId: string, puzzleId: string): Attempt {
  return { version: 1, id: attemptId(kind, sessionId, puzzleId), sessionKind: kind, sessionId, puzzleId, moves: [], stage: 'solver', outcome: null, reason: null, failedPly: null, firstMoveTime: null, solveTime: 0, reviewTime: 0, checkpoint: {} };
}

function duration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
function savedLine(puzzle: Puzzle) {
  const chess = new Chess(puzzle.startFen);
  const positions = [chess.fen()];
  const moves = puzzle.moves.map(uci => {
    const number = Number(chess.fen().split(' ')[5]);
    const side = chess.turn();
    const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    positions.push(chess.fen());
    return `${number}${side === 'w' ? '.' : '...'} ${move.san}`;
  });
  return { positions, moves };
}

function playedLine(puzzle: Puzzle, attempt: Attempt, state: AttemptState): string[] {
  const chess = new Chess(puzzle.startFen);
  const moves: string[] = [];
  const add = (uci: string) => {
    const number = Number(chess.fen().split(' ')[5]);
    const side = chess.turn();
    const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    moves.push(`${number}${side === 'w' ? '.' : '...'} ${move.san}`);
  };
  for (const uci of attempt.moves) {
    if (moves.length >= state.ply) break;
    add(uci);
    if (moves.length < state.ply) add(puzzle.moves[moves.length]);
  }
  return moves;
}

function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }

export function Session({ store, kind, sessionId, setLabels, initialReviewPuzzleId, onExit, onChange, settings }: SessionProps) {
  const [, render] = useState(0);
  const owner = useRef(crypto.randomUUID()).current;
  const runtime = useRef<Runtime>({ session: null, attempt: null, puzzle: null, state: null, timer: null, busy: true, animating: false, error: null, controlled: false, retry: null, report: null, reportReview: null, reviewIndex: 0, playing: false, confirmAbandon: false, disposed: false, checkpoint: null, checkpointRetry: null, outcomes: new Map() }).current;
  const refresh = () => { if (!runtime.disposed) render(value => value + 1); };
  const visible = () => document.visibilityState === 'visible';
  const resumeClock = () => {
    if (!runtime.timer || runtime.busy || runtime.checkpoint || runtime.animating || runtime.confirmAbandon || runtime.error || runtime.disposed || !visible()) return;
    if (runtime.report) {
      if (runtime.reportReview !== null) runtime.timer.start('review');
    } else if (runtime.attempt?.outcome === null) runtime.timer.start('solve');
    else if (kind === 'cycles' && runtime.attempt?.outcome === 'failure') runtime.timer.start('review');
  };
  const timedAttempt = (attempt: Attempt): Attempt => {
    const time = runtime.timer?.pause();
    return time ? { ...attempt, solveTime: time.solveMs, firstMoveTime: time.firstMoveMs, reviewTime: time.reviewMs } : attempt;
  };
  const run = async (work: () => Promise<void>) => {
    if (runtime.busy || runtime.error) return;
    runtime.timer?.pause();
    runtime.busy = true; refresh();
    try {
      if (runtime.checkpoint) await runtime.checkpoint;
      const checkpointRetry = runtime.checkpointRetry;
      if (checkpointRetry) {
        await checkpointRetry();
        runtime.checkpointRetry = null;
      }
      if (work !== checkpointRetry) await work();
      runtime.retry = null;
    } catch (error) {
      runtime.error = message(error);
      runtime.controlled = error instanceof ConflictError;
      runtime.retry = error instanceof ConflictError ? null : work;
    } finally {
      const session = runtime.session;
      if (runtime.disposed && !runtime.error && session && session.owner === owner && session.status !== 'abandoned') {
        try { runtime.session = await store.releaseSession(kind, sessionId, owner, session.revision); }
        catch { /* A later owner or storage failure prevents a safe release. */ }
      }
      runtime.busy = false;
      resumeClock(); refresh();
    }
  };
  const saveReview = async (puzzleId: string, reviewTime: number) => {
    const session = runtime.session;
    if (!session) throw new Error('Session is not loaded.');
    runtime.session = await store.updateReview(kind, sessionId, owner, session.revision, puzzleId, reviewTime);
  };
  const save = async (attempt: Attempt, advance = false) => {
    const session = runtime.session;
    if (!session) throw new Error('Session is not loaded.');
    if (session.status === 'complete') {
      await saveReview(attempt.puzzleId, attempt.reviewTime);
    } else {
      runtime.session = await store.commitAttempt(kind, sessionId, owner, session.revision, attempt, advance);
    }
    runtime.attempt = attempt;
    if (kind === 'cycles' && attempt.outcome) runtime.outcomes.set(attempt.id, attempt.outcome);
  };
  const loadCurrent = async () => {
    const session = runtime.session;
    if (!session || session.status !== 'active') throw new Error('No active puzzle is available.');
    const ref = session.order[session.cursor];
    const snapshot = await store.snapshot();
    if (kind === 'cycles') runtime.outcomes = new Map(snapshot.attempts.filter(item => item.sessionKind === 'cycles' && item.sessionId === sessionId && item.outcome !== null).map(item => [item.id, item.outcome!]));
    const existing = snapshot.attempts.find(item => item.id === attemptId(kind, sessionId, ref));
    let puzzle: Puzzle;
    let attempt: Attempt;
    if (existing) {
      const content = snapshot.contents.find(item => item.id === ref);
      if (!content) throw new Error('The saved puzzle is unavailable.');
      puzzle = content.puzzle; attempt = existing;
    } else {
      attempt = newAttempt(kind, sessionId, ref);
      const presented = await store.presentPuzzle(kind, sessionId, owner, session.revision, attempt);
      runtime.session = presented.session; puzzle = presented.puzzle;
    }
    runtime.puzzle = puzzle; runtime.attempt = attempt; runtime.state = replay(puzzle, attempt);
    runtime.timer = new AttemptTimer({ solveMs: attempt.solveTime, firstMoveMs: attempt.firstMoveTime, reviewMs: attempt.reviewTime });
    runtime.reviewIndex = attempt.outcome === 'failure' ? runtime.state.ply : 0;
    runtime.playing = kind === 'cycles' && attempt.outcome === 'failure';
  };
  const loadReport = async () => {
    const session = runtime.session;
    if (!session || session.status !== 'complete') throw new Error('The session is not complete.');
    const snapshot = await store.snapshot();
    if (kind === 'cycles') runtime.outcomes = new Map(snapshot.attempts.filter(item => item.sessionKind === 'cycles' && item.sessionId === sessionId && item.outcome !== null).map(item => [item.id, item.outcome!]));
    runtime.report = session.order.map(ref => {
      const puzzle = snapshot.contents.find(item => item.id === ref)?.puzzle;
      const attempt = snapshot.attempts.find(item => item.id === attemptId(kind, sessionId, ref));
      if (!puzzle || !attempt || !attempt.outcome) throw new Error('A completed result is missing.');
      return { puzzle, attempt, state: replay(puzzle, attempt) };
    });
    runtime.reportReview = null; runtime.playing = false; runtime.timer = null;
    await onChange();
  };
  const loadHistoryReview = async () => {
    const session = runtime.session;
    if (!session || kind !== 'cycles') throw new Error('Cycle review is unavailable.');
    const snapshot = await store.snapshot();
    runtime.outcomes = new Map(snapshot.attempts.filter(item => item.sessionKind === 'cycles' && item.sessionId === sessionId && item.outcome !== null).map(item => [item.id, item.outcome!]));
    runtime.report = session.order.flatMap(ref => {
      const puzzle = snapshot.contents.find(item => item.id === ref)?.puzzle;
      const attempt = snapshot.attempts.find(item => item.id === attemptId(kind, sessionId, ref));
      return puzzle && attempt?.outcome ? [{ puzzle, attempt, state: replay(puzzle, attempt) }] : [];
    });
    const index = runtime.report.findIndex(item => item.puzzle.id === initialReviewPuzzleId);
    if (index < 0) throw new Error('The requested completed attempt is unavailable.');
    const attempt = runtime.report[index].attempt;
    runtime.reportReview = index;
    runtime.reviewIndex = runtime.report[index].state.outcome === 'failure' ? runtime.report[index].state.ply : 0;
    runtime.playing = false;
    runtime.timer = new AttemptTimer({ solveMs: attempt.solveTime, firstMoveMs: attempt.firstMoveTime, reviewMs: attempt.reviewTime });
  };
  const checkpoint = (force = false) => {
    if ((!force && !visible()) || runtime.busy || runtime.error || !runtime.timer || runtime.checkpoint) return;
    let work: () => Promise<void>;
    if (runtime.report) {
      const index = runtime.reportReview;
      if (index === null) return;
      const item = runtime.report[index];
      const time = runtime.timer.pause();
      work = async () => { await saveReview(item.attempt.puzzleId, time.reviewMs); item.attempt = { ...item.attempt, reviewTime: time.reviewMs }; };
    } else {
      if (!runtime.attempt) return;
      if (runtime.attempt.outcome !== null && !(kind === 'cycles' && runtime.attempt.outcome === 'failure')) return;
      const attempt = timedAttempt(runtime.attempt);
      work = () => save(attempt);
    }
    const pending = (async () => {
      try {
        await work();
        runtime.checkpointRetry = null;
      } catch (error) {
        runtime.checkpointRetry = work;
        runtime.error = message(error);
        runtime.controlled = error instanceof ConflictError;
        runtime.retry = runtime.controlled ? null : work;
        throw error;
      } finally {
        runtime.checkpoint = null;
        resumeClock();
        refresh();
      }
    })();
    runtime.checkpoint = pending;
    void pending.catch(() => {});
  };
  const checkpointRef = useRef(checkpoint); checkpointRef.current = checkpoint;

  useEffect(() => {
    runtime.disposed = false;
    let cancelled = false;
    const start = async (takeover = false) => {
      let acquired = false;
      runtime.busy = true; runtime.error = null; runtime.controlled = false; refresh();
      try {
        const session = await store.claimSession(kind, sessionId, owner, takeover);
        if (cancelled) { await store.releaseSession(kind, sessionId, owner, session.revision); return; }
        runtime.session = session;
        acquired = true;
        if (initialReviewPuzzleId && kind === 'cycles') await loadHistoryReview();
        else if (session.status === 'complete') await loadReport();
        else await loadCurrent();
      } catch (error) {
        if (!cancelled) {
          runtime.error = message(error); runtime.controlled = error instanceof ConflictError;
          if (!runtime.controlled && runtime.session?.owner === owner) {
            runtime.retry = async () => {
              if (runtime.session?.status === 'complete') await loadReport();
              else await loadCurrent();
            };
          }
        }
      } finally {
        if (cancelled && acquired && runtime.session?.owner === owner) {
          try { await store.releaseSession(kind, sessionId, owner, runtime.session.revision); }
          catch { /* A later owner or storage failure prevents a safe release. */ }
        }
        if (!cancelled) { runtime.busy = false; resumeClock(); refresh(); }
      }
    };
    startRef.current = start;
    void Promise.resolve().then(() => { if (!cancelled) void start(); });
    return () => {
      cancelled = true; runtime.disposed = true;
      runtime.timer?.pause();
      if (!runtime.busy) void (async () => {
        try {
          if (runtime.checkpoint) await runtime.checkpoint;
          const session = runtime.session;
          if (!session || session.status === 'abandoned' || session.owner !== owner || runtime.error) return;
          const attempt = runtime.attempt && !runtime.report ? timedAttempt(runtime.attempt) : null;
          let current = session;
          if (runtime.report && runtime.reportReview !== null && runtime.timer) {
            const item = runtime.report[runtime.reportReview];
            current = await store.updateReview(kind, sessionId, owner, current.revision, item.attempt.puzzleId, runtime.timer.pause().reviewMs);
          } else if (attempt && current.status === 'complete') {
            current = await store.updateReview(kind, sessionId, owner, current.revision, attempt.puzzleId, attempt.reviewTime);
          } else if (attempt) current = await store.commitAttempt(kind, sessionId, owner, current.revision, attempt);
          await store.releaseSession(kind, sessionId, owner, current.revision);
        } catch { /* A concurrent owner or failed storage write cannot be safely overridden. */ }
      })();
    };
  }, [store, kind, sessionId, owner, initialReviewPuzzleId]);
  const startRef = useRef<(takeover?: boolean) => Promise<void>>(async () => {});

  useEffect(() => {
    const interval = window.setInterval(() => checkpointRef.current(), 1000);
    const visibility = () => {
      if (!visible()) { runtime.timer?.pause(); checkpointRef.current(true); }
      else { resumeClock(); refresh(); }
    };
    const pagehide = () => { runtime.timer?.pause(); checkpointRef.current(true); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', pagehide);
    return () => { window.clearInterval(interval); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('pagehide', pagehide); };
  }, [runtime]);

  useEffect(() => {
    if (!runtime.playing || runtime.busy || runtime.error || !visible()) return;
    const item = runtime.reportReview !== null ? runtime.report?.[runtime.reportReview] : null;
    const puzzle = item?.puzzle ?? runtime.puzzle;
    const state = item?.state ?? runtime.state;
    if (!puzzle || !state) return;
    const positions = savedLine(puzzle).positions;
    if (runtime.reviewIndex >= positions.length - 1) { runtime.playing = false; return; }
    const id = window.setTimeout(() => { runtime.reviewIndex++; refresh(); }, 650);
    return () => window.clearTimeout(id);
  });

  const move = (uci: string) => {
    if (runtime.busy || runtime.animating || runtime.confirmAbandon || runtime.error || !runtime.puzzle || !runtime.state || !runtime.attempt || runtime.attempt.outcome !== null) return;
    const next = submitMove(runtime.puzzle, runtime.state, uci.slice(0, 2) as Square, uci.slice(2, 4) as Square, uci[4] as PieceSymbol | undefined);
    if (next === runtime.state) return;
    runtime.timer?.firstMove();
    const current = timedAttempt(runtime.attempt);
    const attempt: Attempt = { ...current, moves: [...current.moves, uci], stage: next.outcome === 'active' ? 'solver' : next.outcome, outcome: next.outcome === 'active' ? null : next.outcome, reason: next.reason ?? null, failedPly: next.outcome === 'failure' ? next.ply : null };
    void run(async () => {
      await save(attempt);
      runtime.state = next; runtime.reviewIndex = next.outcome === 'failure' ? next.ply : 0;
      runtime.playing = kind === 'cycles' && next.outcome === 'failure';
      const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const animationMs = reducedMotion ? 0 : Math.max(0, settings?.animationMs ?? 200);
      if (next.outcome === 'active' && animationMs > 0) {
        runtime.animating = true;
        window.setTimeout(() => { runtime.animating = false; resumeClock(); refresh(); }, animationMs);
      }
    });
  };
  const surrender = () => {
    if (!runtime.state || !runtime.attempt || runtime.attempt.outcome !== null) return;
    const next = giveUp(runtime.state);
    const attempt: Attempt = { ...timedAttempt(runtime.attempt), stage: 'failure', outcome: 'failure', reason: 'gave-up', failedPly: next.ply };
    void run(async () => { await save(attempt); runtime.state = next; runtime.reviewIndex = next.ply; runtime.playing = kind === 'cycles'; });
  };
  const nextPuzzle = () => {
    if (!runtime.attempt || !runtime.session || !runtime.attempt.outcome) return;
    const attempt = timedAttempt(runtime.attempt);
    let saved = false;
    void run(async () => {
      if (!saved) { await save(attempt, true); saved = true; }
      if (runtime.session?.status === 'complete') await loadReport();
      else await loadCurrent();
    });
  };
  const leave = () => {
    if (runtime.busy) return;
    if (runtime.error) { if (runtime.controlled) onExit(); return; }
    const attempt = runtime.attempt && !runtime.report ? timedAttempt(runtime.attempt) : null;
    let saved = false;
    let released = false;
    void run(async () => {
      if (!saved) {
        if (runtime.report && runtime.reportReview !== null && runtime.timer) {
          const item = runtime.report[runtime.reportReview];
          await saveReview(item.attempt.puzzleId, runtime.timer.pause().reviewMs);
        } else if (attempt) await save(attempt);
        saved = true;
      }
      if (!released && runtime.session && runtime.session.status !== 'abandoned') {
        runtime.session = await store.releaseSession(kind, sessionId, owner, runtime.session.revision);
        released = true;
      }
      await onChange(); onExit();
    });
  };
  const abandon = () => {
    if (!runtime.session || kind !== 'tests') return;
    const attempt = runtime.attempt ? timedAttempt(runtime.attempt) : null;
    let saved = false;
    let abandoned = false;
    void run(async () => {
      if (!saved) { if (attempt) await save(attempt); saved = true; }
      if (!abandoned) {
        if (!runtime.session || runtime.session.status !== 'active') throw new Error('The test is no longer active.');
        runtime.session = await store.abandonTest(sessionId, owner, runtime.session.revision);
        abandoned = true;
      }
      await onChange(); onExit();
    });
  };
  const selectReview = (index: number | null) => {
    if (!runtime.report || runtime.busy || runtime.error) return;
    const report = runtime.report;
    const previous = runtime.reportReview;
    const time = runtime.timer?.pause();
    void run(async () => {
      if (previous !== null && time) {
        const item = report[previous];
        await saveReview(item.attempt.puzzleId, time.reviewMs);
        item.attempt = { ...item.attempt, reviewTime: time.reviewMs };
      }
      runtime.reportReview = index; runtime.reviewIndex = index !== null && report[index].state.outcome === 'failure' ? report[index].state.ply : 0; runtime.playing = false;
      runtime.timer = index === null ? null : new AttemptTimer({ solveMs: report[index].attempt.solveTime, firstMoveMs: report[index].attempt.firstMoveTime, reviewMs: report[index].attempt.reviewTime });
    });
  };
  const retry = () => {
    const work = runtime.retry;
    if (!work) return;
    runtime.error = null; runtime.retry = null;
    void run(work);
  };
  const leaveUnavailable = async () => {
    if (runtime.session && runtime.session.owner === owner) {
      try { runtime.session = await store.releaseSession(kind, sessionId, owner, runtime.session.revision); }
      catch (error) { runtime.error = message(error); refresh(); return; }
    }
    onExit();
  };

  if (runtime.error && !runtime.puzzle && !runtime.report) return <main className="session-message"><h1>Session unavailable</h1><p role="alert">{runtime.error}</p>{runtime.controlled ? <button type="button" onClick={() => void startRef.current(true)}>Take over this session</button> : <button type="button" onClick={() => void startRef.current()}>Retry</button>}<button type="button" onClick={() => void leaveUnavailable()}>Back</button></main>;
  if (!runtime.session || (!runtime.puzzle && !runtime.report)) return <main className="session-message" role="status">Preparing session and saving exposure…</main>;

  const session = runtime.session;
  const setLabel = setLabels?.get(session.setId) ?? 'Set unavailable';
  const reportItem = runtime.report && runtime.reportReview !== null ? runtime.report[runtime.reportReview] : null;
  if (runtime.report && !reportItem) {
    const successes = runtime.report.filter(item => item.attempt.outcome === 'success').length;
    const solve = runtime.report.reduce((sum, item) => sum + item.attempt.solveTime, 0);
    if (kind === 'cycles' && session.status === 'complete') return <main className="session-report cycle-report">
      <h1>{setLabel} is complete</h1>
      <p className="cycle-report-rate">Success rate: <strong>{Math.round(100 * successes / runtime.report.length)}%</strong></p>
      <section aria-labelledby="cycle-results-heading">
        <h2 id="cycle-results-heading">Review results</h2>
        <p className="cycle-results-key"><span className="is-solved">Solved</span><span className="is-failed">Failed</span></p>
        <div className="cycle-results-grid">{runtime.report.map((item, index) => {
          const solved = item.attempt.outcome === 'success';
          return <button key={item.attempt.id} type="button" className={`cycle-result ${solved ? 'is-solved' : 'is-failed'}`} aria-label={`Puzzle ${index + 1}: ${solved ? 'solved' : 'failed'}`} disabled={runtime.busy || !!runtime.error} onClick={() => selectReview(index)}>{index + 1}</button>;
        })}</div>
      </section>
      {runtime.error && <div role="alert">Save failed: {runtime.error} {runtime.retry && <button type="button" onClick={retry}>Retry save</button>}</div>}
      <button className="cycle-report-done" type="button" disabled={runtime.busy || (!!runtime.error && !runtime.controlled)} onClick={leave}>Done</button>
    </main>;
    return <main className="session-report"><h1>{kind === 'tests' ? 'Unseen test complete' : 'Cycle review'}</h1><p>{setLabel}</p><p>{successes} of {runtime.report.length} solved cleanly ({Math.round(100 * successes / runtime.report.length)}%); {runtime.report.length - successes} failed.</p><p>Total active solve time: {duration(solve)}. Review time is recorded separately.</p>{kind === 'tests' && <p>This is performance on matched unfamiliar puzzles, not an Elo estimate or a pre-training baseline.</p>}<h2>Review solutions</h2><ol>{runtime.report.map((item, index) => <li key={item.attempt.id}><button type="button" disabled={runtime.busy || !!runtime.error} onClick={() => selectReview(index)}>Puzzle {index + 1}: {item.attempt.outcome === 'success' ? 'solved' : 'failed'}</button></li>)}</ol>{runtime.error && <div role="alert">Save failed: {runtime.error} {runtime.retry && <button type="button" onClick={retry}>Retry save</button>}</div>}<button type="button" disabled={runtime.busy || (!!runtime.error && !runtime.controlled)} onClick={leave}>Done</button></main>;
  }
  const puzzle = reportItem?.puzzle ?? runtime.puzzle!;
  const attempt = reportItem?.attempt ?? runtime.attempt!;
  const state = reportItem?.state ?? runtime.state!;
  const reviewing = !!reportItem || (kind === 'cycles' && attempt.outcome === 'failure');
  const line = reviewing ? savedLine(puzzle) : null;
  const played = !reviewing && attempt.outcome !== 'failure' ? playedLine(puzzle, attempt, state) : null;
  const positions = line?.positions ?? [];
  const fen = reviewing ? positions[Math.min(runtime.reviewIndex, positions.length - 1)] : state.fen;
  const orientation = puzzle.startFen.split(' ')[1] === 'w' ? 'white' : 'black';
  const clock = runtime.timer?.read();
  const successes = [...runtime.outcomes.values()].filter(outcome => outcome === 'success').length;
  const total = runtime.outcomes.size;
  const status = reportItem ? 'Solution review' : attempt.outcome === 'success' ? 'Solved' : attempt.outcome === 'failure' ? (attempt.reason === 'gave-up' ? 'Gave up — recorded as a failure' : `Incorrect move ${state.failedMove ?? ''} — recorded as a failure`) : `${orientation === 'white' ? 'White' : 'Black'} to move`;
  return <main className="session-view">
    <div className="session-board"><Board fen={fen} onMove={move} orientation={orientation} disabled={runtime.busy || runtime.animating || runtime.confirmAbandon || !!runtime.error || !!attempt.outcome || !!reportItem} review={reviewing} wrongMove={!reportItem && attempt.outcome === 'failure' ? state.failedMove : undefined} lastMove={reviewing ? undefined : !attempt.moves.length ? puzzle.setupMove : state.outcome === 'active' ? puzzle.moves[state.ply - 1] : attempt.moves.at(-1)} palette={settings?.palette} pieceSet={settings?.pieceSet} coordinates={settings?.coordinates} animationMs={settings?.animationMs} /></div>
    <aside className="session-panel" aria-label="Session controls">
    <header className="session-header"><div><strong>{setLabel}</strong><span>{kind === 'tests' ? 'Unseen test' : 'Training cycle'}: {reportItem ? `Review ${runtime.reportReview! + 1} / ${session.order.length}` : `Puzzle ${Math.min(session.cursor + 1, session.order.length)} / ${session.order.length}`}</span></div><button type="button" disabled={runtime.busy || (!!runtime.error && !runtime.controlled)} onClick={reportItem && !runtime.error && !initialReviewPuzzleId ? () => selectReview(null) : leave}>{reportItem && !runtime.error ? 'Results' : 'Pause & exit'}</button></header>
    {kind === 'cycles' && <div className="session-metrics"><span>Puzzle rating: {puzzle.rating}</span><span>Cycle accuracy: {total ? `${Math.round(100 * successes / total)}%` : '-'}</span></div>}
    <div className="session-status"><span role="status" aria-live="polite">{status}</span>{settings?.showTimer !== false && clock && <span role="timer" aria-label="Solve time">{duration(clock.solveMs)}</span>}</div>
    {runtime.error && <div className="session-error" role="alert">Saving stopped: {runtime.error}. Scored play is frozen. {runtime.retry && <button type="button" onClick={retry}>Retry save</button>}</div>}
    {played && <section className="session-review" aria-label="Played moves">
      <div className="session-review-heading"><strong>Moves</strong></div>
      <div className="session-move-list session-played-moves">
        <table><thead><tr><th scope="col">Your move</th><th scope="col">Opponent</th></tr></thead><tbody>{played.filter((_, index) => index % 2 === 0).map((_, row) => <tr key={row}><td>{played[row * 2]}</td><td>{played[row * 2 + 1] ?? ''}</td></tr>)}</tbody></table>
        {played.length === 0 && <p>No moves yet.</p>}
      </div>
    </section>}
    {line && <section className="session-review" aria-label="Solution review">
      <div className="session-review-heading"><strong>Solution</strong><span>Board locked</span></div>
      <div className="session-move-list" role="group" aria-label="Saved solution">
        <button type="button" aria-pressed={runtime.reviewIndex === 0} disabled={runtime.busy || !!runtime.error} onClick={() => { runtime.playing = false; runtime.reviewIndex = 0; refresh(); }}>Start position</button>
        <table><thead><tr><th scope="col">Your move</th><th scope="col">Opponent</th></tr></thead><tbody>{line.moves.filter((_, index) => index % 2 === 0).map((_, row) => <tr key={row}>{[row * 2, row * 2 + 1].map(index => <td key={index}>{index < line.moves.length && <button type="button" aria-pressed={runtime.reviewIndex === index + 1} disabled={runtime.busy || !!runtime.error} onClick={() => { runtime.playing = false; runtime.reviewIndex = index + 1; refresh(); }}>{line.moves[index]}</button>}</td>)}</tr>)}</tbody></table>
      </div>
      <div className="session-review-controls" aria-label="Solution review controls"><button type="button" disabled={runtime.busy || !!runtime.error || runtime.reviewIndex === 0} onClick={() => { runtime.playing = false; runtime.reviewIndex--; refresh(); }}>Previous move</button><span>{runtime.reviewIndex} / {positions.length - 1}</span><button type="button" disabled={runtime.busy || !!runtime.error || runtime.reviewIndex >= positions.length - 1} onClick={() => { runtime.playing = false; runtime.reviewIndex++; refresh(); }}>Next move</button><button type="button" disabled={runtime.busy || !!runtime.error} onClick={() => { runtime.reviewIndex = 0; runtime.playing = true; refresh(); }}>Replay</button></div>
    </section>}
    {!reportItem && <div className="session-actions">{attempt.outcome ? <button className="session-primary" type="button" disabled={runtime.busy || !!runtime.error} onClick={nextPuzzle}>Next puzzle</button> : <button type="button" disabled={runtime.busy || runtime.animating || !!runtime.error} onClick={surrender}>Give up</button>}{kind === 'tests' && session.status === 'active' && <button type="button" disabled={runtime.busy || !!runtime.error} onClick={() => { runtime.timer?.pause(); runtime.confirmAbandon = true; refresh(); }}>Abandon test</button>}</div>}
    </aside>
    {runtime.confirmAbandon && <div className="session-confirm" role="dialog" aria-modal="true" aria-labelledby="abandon-title"><div><h2 id="abandon-title">Abandon this test?</h2><p>Partial results and exposed positions remain saved. Unshown reservations are released; solutions remain locked.</p><button type="button" disabled={runtime.busy} onClick={abandon}>Abandon test</button><button type="button" disabled={runtime.busy} onClick={() => { runtime.confirmAbandon = false; resumeClock(); refresh(); }}>Keep test</button></div></div>}
  </main>;
}
