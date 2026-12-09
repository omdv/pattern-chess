import { useMemo } from 'react';
import { summarizeThemes } from '../domain/metrics';
import type { ThemeMetrics } from '../domain/metrics';
import type { InsightCycle, InsightsProps } from './Insights';
import './insight-heatmaps.css';

export function PuzzleHeatmap({ cycles, onReviewPuzzle }: { cycles: InsightCycle[]; onReviewPuzzle?: InsightsProps['onReviewPuzzle'] }) {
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
    {puzzleIds.length === 0 ? <p>No puzzle history yet.</p> : <div className="insight-heatmap-scroll" role="region" aria-label="Puzzle outcomes by cycle" tabIndex={0}>
      <table className="insight-heatmap-table">
        <caption>Puzzle outcomes and active solve time by cycle</caption>
        <thead><tr><th scope="col">Puzzle</th>{ordered.map(cycle => <th scope="col" key={cycle.id}>Cycle {cycle.number}{cycle.complete ? '' : ' (incomplete)'}</th>)}</tr></thead>
        <tbody>{puzzleIds.map(id => <tr key={id}><th scope="row">{id}</th>{ordered.map(cycle => {
          const attempt = attempts.get(cycle.id)?.get(id);
          const state = attempt ? attempt.outcome === null ? 'In progress' : attempt.outcome === 'success' ? 'Success' : 'Failure' : members.get(cycle.id)?.has(id) ? 'Not attempted' : 'Not in cycle';
          const terminal = attempt && attempt.outcome !== null;
          const detail = terminal ? `${state}; ${(attempt.solveTime / 1000).toFixed(1)} s` : state;
          const label = `Puzzle ${id}, cycle ${cycle.number}, ${terminal ? `${state}, active solve time ${(attempt.solveTime / 1000).toFixed(1)} seconds` : state}`;
          const stateClass = terminal ? attempt.outcome : attempt ? 'active' : 'absent';
          return <td key={cycle.id} className={`insight-heatmap-cell insight-heatmap-${stateClass}`}>{terminal && onReviewPuzzle
            ? <button type="button" aria-label={`Review ${label}`} onClick={() => onReviewPuzzle(attempt.puzzle, cycle.id)}>{detail}<span className="insight-heatmap-action">Review</span></button>
            : <span>{detail}</span>}</td>;
        })}</tr>)}</tbody>
      </table>
    </div>}
  </section>;
}

export function ThemeRatingHeatmap({ cycles }: { cycles: InsightCycle[] }) {
  const { themes, bands, cells } = useMemo(() => {
    const themes = new Set<string>();
    const bands = new Set<number>();
    const attemptsByBand = new Map<number, InsightCycle['attempts']>();
    for (const cycle of cycles) {
      for (const puzzle of cycle.puzzles) {
        bands.add(Math.floor(puzzle.rating / 200) * 200);
        for (const theme of puzzle.themes) themes.add(theme);
      }
      for (const attempt of cycle.attempts) {
        const band = Math.floor(attempt.puzzle.rating / 200) * 200;
        bands.add(band);
        for (const theme of attempt.puzzle.themes) themes.add(theme);
        const group = attemptsByBand.get(band) ?? [];
        group.push(attempt);
        attemptsByBand.set(band, group);
      }
    }
    const cells = new Map<number, Map<string, ThemeMetrics>>();
    for (const [band, attempts] of attemptsByBand) {
      cells.set(band, new Map(summarizeThemes(attempts).map(item => [item.theme, item])));
    }
    return { themes: [...themes].sort((a, b) => a.localeCompare(b)), bands: [...bands].sort((a, b) => a - b), cells };
  }, [cycles]);

  return <section className="insight-heatmap">
    {themes.length === 0 || bands.length === 0 ? <p>No tagged puzzle data available.</p> : <div className="insight-heatmap-scroll" role="region" aria-label="Accuracy by theme and frozen rating band" tabIndex={0}>
      <table className="insight-heatmap-table">
        <caption>Terminal accuracy by theme and frozen rating band</caption>
        <thead><tr><th scope="col">Theme</th>{bands.map(band => <th scope="col" key={band}>{band}–{band + 199}</th>)}</tr></thead>
        <tbody>{themes.map(theme => <tr key={theme}><th scope="row">{theme}</th>{bands.map(band => {
          const cell = cells.get(band)?.get(theme);
          const available = cell && cell.accuracy !== null;
          const level = available ? Math.min(4, Math.floor(cell.accuracy! * 5)) : 'unavailable';
          return <td className={`insight-heatmap-cell insight-heatmap-level-${level}`} key={band}>{available
            ? <span><strong>{(cell.accuracy! * 100).toFixed(1)}%</strong><br />{cell.successes}/{cell.attempts} successes<br />n={cell.attempts}; {cell.uniquePuzzles} unique puzzles</span>
            : <span>Unavailable<br />n=0; 0 unique puzzles</span>}</td>;
        })}</tr>)}</tbody>
      </table>
    </div>}
  </section>;
}
