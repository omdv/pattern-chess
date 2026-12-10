import { useMemo, useRef, useState } from 'react';
import type { Puzzle } from '../domain/types';
import type { InsightCycle, InsightsProps } from './Insights';
import './insight-heatmaps.css';

export function PuzzleHeatmap({ cycles, onReviewPuzzle }: { cycles: InsightCycle[]; onReviewPuzzle?: InsightsProps['onReviewPuzzle'] }) {
  const [selected, setSelected] = useState<{ cycleId: string; puzzleId: string; left: number; top: number } | null>(null);
  const { ordered, puzzleIds, members, attempts } = useMemo(() => {
    const ordered = [...cycles].sort((a, b) => a.number - b.number);
    const puzzleIds = new Set<string>();
    const members = new Map<string, Set<string>>();
    const attempts = new Map<string, Map<string, InsightCycle['attempts'][number]>>();
    for (const cycle of ordered) {
      const cycleMembers = new Set(cycle.puzzles.map(puzzle => puzzle.id));
      const cycleAttempts = new Map(cycle.attempts.map(attempt => [attempt.puzzle.id, attempt]));
      for (const id of cycleMembers) puzzleIds.add(id);
      for (const id of cycleAttempts.keys()) puzzleIds.add(id);
      members.set(cycle.id, cycleMembers);
      attempts.set(cycle.id, cycleAttempts);
    }
    return { ordered, puzzleIds: [...puzzleIds], members, attempts };
  }, [cycles]);

  return <section className="insight-heatmap">
    <h4>Puzzle outcomes by cycle</h4>
    {puzzleIds.length === 0 ? <p>No puzzle history yet.</p> : ordered.map(cycle => <div key={cycle.id}
      onKeyDown={event => { if (event.key === 'Escape') setSelected(null); }}
      onMouseLeave={event => { if (!event.currentTarget.contains(document.activeElement)) setSelected(current => current?.cycleId === cycle.id ? null : current); }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setSelected(current => current?.cycleId === cycle.id ? null : current); }}>
      <h5>Cycle {cycle.number}{cycle.complete ? '' : ' (incomplete)'}</h5>
      <div className="insight-heatmap-scroll" role="region" aria-label={`Puzzle outcomes for cycle ${cycle.number}`} tabIndex={0} onScroll={() => setSelected(null)}>
        <div className="puzzle-outcome-grid">
          {puzzleIds.map(id => {
            const attempt = attempts.get(cycle.id)?.get(id);
            const state = attempt ? attempt.outcome === null ? 'In progress' : attempt.outcome === 'success' ? 'Success' : 'Failure' : members.get(cycle.id)?.has(id) ? 'Not attempted' : 'Not in cycle';
            const terminal = attempt && attempt.outcome !== null;
            const label = `Puzzle ${id}, cycle ${cycle.number}, ${terminal ? `${state}, active solve time ${(attempt.solveTime / 1000).toFixed(1)} seconds` : state}`;
            const stateClass = terminal ? attempt.outcome : attempt ? 'active' : members.get(cycle.id)?.has(id) ? 'unattempted' : 'absent';
            const showDetails = (element: HTMLElement) => {
              const rect = element.getBoundingClientRect();
              setSelected({ cycleId: cycle.id, puzzleId: id, left: Math.max(8, Math.min(rect.left, window.innerWidth - 248)), top: Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - 80)) });
            };
            return <button type="button" key={id} className={`puzzle-outcome puzzle-outcome-${stateClass}`} aria-label={label}
              aria-describedby={selected?.cycleId === cycle.id && selected.puzzleId === id ? 'puzzle-outcome-tooltip' : undefined}
              onMouseEnter={event => showDetails(event.currentTarget)}
              onFocus={event => showDetails(event.currentTarget)}
              onClick={event => { if (terminal && onReviewPuzzle) onReviewPuzzle(attempt.puzzle, cycle.id); else showDetails(event.currentTarget); }} />;
          })}
        </div>
      </div>
      {selected?.cycleId === cycle.id && (() => {
        const attempt = attempts.get(cycle.id)?.get(selected.puzzleId);
        const state = attempt ? attempt.outcome === null ? 'In progress' : attempt.outcome === 'success' ? 'Success' : 'Failure' : members.get(cycle.id)?.has(selected.puzzleId) ? 'Not attempted' : 'Not in cycle';
        return <div id="puzzle-outcome-tooltip" role="tooltip" className="puzzle-outcome-detail" style={{ left: selected.left, top: selected.top }}>
          Puzzle {selected.puzzleId}, cycle {cycle.number}: {state}{attempt && attempt.outcome !== null ? `; active solve time ${(attempt.solveTime / 1000).toFixed(1)} s` : ''}
        </div>;
      })()}
    </div>)}
  </section>;
}

type PuzzleHistory = {
  puzzle: Puzzle;
  cycles: { id: string; number: number; state: string; outcome: 'success' | 'failure' | null }[];
  successes: number;
  terminal: number;
  best: 'solved' | 'failed' | 'unattempted';
  latestCycleId: string | null;
};

function puzzleHistories(cycles: InsightCycle[]): PuzzleHistory[] {
  const ordered = [...cycles].sort((a, b) => a.number - b.number);
  const puzzles = new Map<string, Puzzle>();
  for (const cycle of ordered) {
    for (const puzzle of cycle.puzzles) puzzles.set(puzzle.id, puzzle);
    for (const attempt of cycle.attempts) puzzles.set(attempt.puzzle.id, attempt.puzzle);
  }
  const histories = new Map([...puzzles].map(([id, puzzle]) => [id, {
    puzzle, cycles: [], successes: 0, terminal: 0, best: 'unattempted', latestCycleId: null,
  } as PuzzleHistory]));
  for (const cycle of ordered) {
    const members = new Set(cycle.puzzles.map(puzzle => puzzle.id));
    const attempts = new Map(cycle.attempts.map(attempt => [attempt.puzzle.id, attempt]));
    for (const [id, history] of histories) {
      const attempt = attempts.get(id);
      if (!attempt && !members.has(id)) continue;
      const outcome = attempt?.outcome ?? null;
      const state = attempt ? outcome === null ? 'In progress' : outcome === 'success' ? 'Success' : 'Failure' : 'Not attempted';
      history.cycles.push({ id: cycle.id, number: cycle.number, state, outcome });
      if (outcome !== null) {
        history.terminal++;
        history.successes += Number(outcome === 'success');
        history.latestCycleId = cycle.id;
      }
    }
  }
  for (const history of histories.values()) history.best = history.successes ? 'solved' : history.terminal ? 'failed' : 'unattempted';
  return [...histories.values()];
}

export function ThemeRatingHeatmap({ cycles, onReviewPuzzle }: { cycles: InsightCycle[]; onReviewPuzzle?: InsightsProps['onReviewPuzzle'] }) {
  const [selected, setSelected] = useState<{ history: PuzzleHistory; theme: string; touch: boolean } | null>(null);
  const touch = useRef(false);
  const plot = useMemo(() => {
    const histories = puzzleHistories(cycles).filter(item => item.puzzle.themes.length > 0);
    const themes = [...new Set(histories.flatMap(item => item.puzzle.themes))].sort((a, b) => a.localeCompare(b));
    const ratings = histories.map(item => item.puzzle.rating);
    const min = Math.min(...ratings);
    const max = Math.max(...ratings);
    const x = (rating: number) => min === max ? 300 : 20 + (rating - min) / (max - min) * 560;
    const rows = themes.map(theme => {
      const laneEnds: number[] = [];
      const points = histories.filter(item => item.puzzle.themes.includes(theme))
        .sort((a, b) => a.puzzle.rating - b.puzzle.rating || a.puzzle.id.localeCompare(b.puzzle.id))
        .map(history => {
          const position = x(history.puzzle.rating);
          let lane = laneEnds.findIndex(end => position - end >= 18);
          if (lane < 0) lane = laneEnds.length;
          laneEnds[lane] = position;
          return { history, position, lane };
        });
      return { theme, points, height: Math.max(36, laneEnds.length * 18 + 8) };
    });
    return { rows, min, max };
  }, [cycles]);
  return <section className="insight-heatmap" onKeyDown={event => { if (event.key === 'Escape') setSelected(null); }}
    onMouseLeave={event => { if (!event.currentTarget.contains(document.activeElement)) setSelected(current => current?.touch ? current : null); }}>
    <h4>Puzzles by theme and rating</h4>
    {plot.rows.length === 0 ? <p>No tagged puzzle data available.</p> : <>
      <div className="theme-plot-legend"><span><i className="theme-point-solved" />Solved</span><span><i className="theme-point-failed" />Failed</span><span><i className="theme-point-unattempted" />Unattempted</span></div>
      <p className="theme-plot-scroll-hint">Scroll horizontally to see all ratings.</p>
      <div className="insight-heatmap-scroll" role="region" aria-label="Puzzles by theme and rating" tabIndex={0}>
        <div className="theme-plot">
          {plot.rows.map(row => <div className="theme-plot-row" key={row.theme}>
            <div className="theme-plot-label">{row.theme}</div>
            <div className="theme-plot-track" style={{ height: row.height }}>
              {row.points.map(({ history, position, lane }) => <button type="button" key={history.puzzle.id}
                className={`theme-point theme-point-${history.best}`} style={{ left: position, top: lane * 18 + 4 }}
                aria-label={`Puzzle ${history.puzzle.id}, ${row.theme}, rating ${history.puzzle.rating}, ${history.best}, ${history.successes} of ${history.terminal} solved`}
                aria-describedby={selected?.history.puzzle.id === history.puzzle.id && selected.theme === row.theme && !selected.touch ? 'theme-point-details' : undefined}
                onPointerDown={event => { touch.current = event.pointerType === 'touch'; }}
                onMouseEnter={() => { if (!touch.current) setSelected({ history, theme: row.theme, touch: false }); }}
                onFocus={() => { if (!touch.current) setSelected({ history, theme: row.theme, touch: false }); }}
                onBlur={() => setSelected(current => current?.touch ? current : null)}
                onClick={() => {
                  if (touch.current) { touch.current = false; setSelected({ history, theme: row.theme, touch: true }); }
                  else if (history.latestCycleId && onReviewPuzzle) onReviewPuzzle(history.puzzle, history.latestCycleId);
                  else setSelected({ history, theme: row.theme, touch: false });
                }} />)}
            </div>
          </div>)}
          <div className={`theme-plot-axis${plot.min === plot.max ? ' is-single' : ''}`}>{(plot.min === plot.max ? [plot.min] : Array.from({ length: 5 }, (_, index) => Math.round(plot.min + (plot.max - plot.min) * index / 4))).map((value, index) => <span key={index}>{value}</span>)}</div>
          <p className="theme-plot-axis-title">Puzzle rating</p>
        </div>
      </div>
      {selected && <div id="theme-point-details" className={`theme-point-details${selected.touch ? ' is-touch' : ''}`} role={selected.touch ? 'region' : 'tooltip'} aria-label={selected.touch ? 'Puzzle details' : undefined}>
        <strong>Puzzle {selected.history.puzzle.id}</strong>
        <span>{selected.theme} · Rating {selected.history.puzzle.rating} · {selected.history.best}</span>
        <span>Solved {selected.history.successes} / {selected.history.terminal}</span>
        {selected.history.cycles.map(cycle => <span key={cycle.id}>Cycle {cycle.number}: {cycle.state}</span>)}
        {selected.touch && <div>{selected.history.latestCycleId && onReviewPuzzle && <button type="button" onClick={() => onReviewPuzzle(selected.history.puzzle, selected.history.latestCycleId!)}>Review</button>} <button type="button" onClick={() => setSelected(null)}>Dismiss</button></div>}
      </div>}
    </>}
  </section>;
}
