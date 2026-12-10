import { useState } from 'react';
import type { Puzzle } from '../domain/types';
import { summarizeAttempts, summarizeThemes, wilson95 } from '../domain/metrics';
import type { AttemptMetrics, Distribution, MetricAttempt } from '../domain/metrics';
import { CycleCharts, TestChart } from './InsightCharts';
import { PuzzleHeatmap, ThemeRatingHeatmap } from './InsightHeatmaps';
import './insights.css';

export interface InsightAttempt extends MetricAttempt {
  failureReason?: string | null;
}

export interface InsightCycle {
  id: string;
  setId: string;
  number: number;
  createdAt?: number;
  complete: boolean;
  attempts: InsightAttempt[];
  /** Frozen set members, including puzzles not yet attempted. */
  puzzles: Puzzle[];
}

export interface InsightTest {
  id: string;
  setId: string;
  number: number;
  complete: boolean;
  policy: string;
  /** Human-readable saved matching recipe, when available. */
  recipe?: string;
  attempts: InsightAttempt[];
  /** Frozen batch members; never displayed for an incomplete test. */
  puzzles: Puzzle[];
}

export interface InsightsProps {
  cycles: InsightCycle[];
  tests: InsightTest[];
  setNames?: { id: string; name: string }[];
  selectedSetId?: string | null;
  onSelectSet?: (id: string) => void;
  selectionError?: string;
  onRetrySelection?: () => void;
  onReviewPuzzle?: (puzzle: Puzzle, cycleId: string) => void;
}

const time = (value: number | null) => value === null ? 'Unavailable' : `${(value / 1000).toFixed(1)} s`;
const percent = (value: number | null) => value === null ? 'Unavailable' : `${(value * 100).toFixed(1)}%`;
const stats = (value: Distribution) => `n=${value.count}; median ${time(value.median)}; p90 ${time(value.p90)}`;
const outcome = (attempt: InsightAttempt | undefined) => !attempt ? 'Not attempted' : attempt.outcome === null ? 'In progress' : attempt.outcome === 'success' ? 'Success' : 'Failure';

function MetricDetails({ metrics }: { metrics: AttemptMetrics }) {
  return <dl className="insights-metrics">
    <div><dt>Terminal attempts</dt><dd>{metrics.attempts} ({metrics.active} in progress)</dd></div>
    <div><dt>Clean successes / accuracy</dt><dd>{metrics.successes} / {metrics.attempts} · {percent(metrics.accuracy)}</dd></div>
    <div><dt>Active solve time, all terminal</dt><dd>Total {time(metrics.solveTime.count ? metrics.solveTime.total : null)}; {stats(metrics.solveTime)}</dd></div>
    <div><dt>Active solve time, clean successes</dt><dd>Total {time(metrics.cleanSolveTime.count ? metrics.cleanSolveTime.total : null)}; {stats(metrics.cleanSolveTime)}</dd></div>
    <div><dt>First move, all terminal</dt><dd>{stats(metrics.firstMoveTime)}</dd></div>
    <div><dt>First move, clean successes</dt><dd>{stats(metrics.cleanFirstMoveTime)}</dd></div>
    <div><dt>Review time</dt><dd>Total {time(metrics.reviewTime.count ? metrics.reviewTime.total : null)}; {stats(metrics.reviewTime)}</dd></div>
  </dl>;
}

function Breakdowns({ attempts }: { attempts: InsightAttempt[] }) {
  const themes = summarizeThemes(attempts);
  const bands = new Map<number, InsightAttempt[]>();
  for (const attempt of attempts) {
    const band = Math.floor(attempt.puzzle.rating / 200) * 200;
    const group = bands.get(band) ?? [];
    group.push(attempt);
    bands.set(band, group);
  }
  const rows = [...bands].sort(([a], [b]) => a - b).map(([band, group]) => ({
    label: `${band}–${band + 199}`,
    unique: new Set(group.filter(a => a.outcome !== null).map(a => a.puzzle.id)).size,
    metrics: summarizeAttempts(group),
  }));
  return <div className="insights-breakdowns">
    <h4>Theme breakdown</h4>
    <p>Theme tags overlap.</p>
    {themes.length === 0 ? <p>No theme attempts yet.</p> : <div className="insights-scroll" tabIndex={0} role="region" aria-label="Attempts by theme"><table><caption>Attempts by theme</caption><thead><tr><th scope="col">Theme</th><th scope="col">Terminal attempts</th><th scope="col">Unique puzzles</th><th scope="col">Accuracy</th><th scope="col">Solve time</th><th scope="col">Clean solve time</th></tr></thead><tbody>
      {themes.map(item => <tr key={item.theme}><th scope="row">{item.theme}</th><td>{item.attempts}</td><td>{item.uniquePuzzles}</td><td>{percent(item.accuracy)}</td><td>{stats(item.solveTime)}</td><td>{stats(item.cleanSolveTime)}</td></tr>)}
    </tbody></table></div>}
    <h4>Rating bands</h4>
    {rows.length === 0 ? <p>No rated attempts yet.</p> : <div className="insights-scroll" tabIndex={0} role="region" aria-label="Attempts by frozen puzzle rating"><table><caption>Attempts by frozen puzzle rating</caption><thead><tr><th scope="col">Rating band</th><th scope="col">Terminal attempts</th><th scope="col">Unique puzzles</th><th scope="col">Accuracy</th><th scope="col">Solve time</th><th scope="col">Clean solve time</th></tr></thead><tbody>
      {rows.map(row => <tr key={row.label}><th scope="row">{row.label}</th><td>{row.metrics.attempts}</td><td>{row.unique}</td><td>{percent(row.metrics.accuracy)}</td><td>{stats(row.metrics.solveTime)}</td><td>{stats(row.metrics.cleanSolveTime)}</td></tr>)}
    </tbody></table></div>}
  </div>;
}

function CycleSet({ setName, cycles, onReviewPuzzle }: { setName: string; cycles: InsightCycle[]; onReviewPuzzle?: InsightsProps['onReviewPuzzle'] }) {
  const ordered = [...cycles].sort((a, b) => a.number - b.number);
  const puzzles = new Map<string, Puzzle>();
  for (const cycle of ordered) {
    for (const puzzle of cycle.puzzles) puzzles.set(puzzle.id, puzzle);
    for (const attempt of cycle.attempts) puzzles.set(attempt.puzzle.id, attempt.puzzle);
  }
  return <section className="insights-panel">
    <h3>{setName}</h3>
    <CycleCharts cycles={ordered} />
    <PuzzleHeatmap cycles={ordered} onReviewPuzzle={onReviewPuzzle} />
    <ThemeRatingHeatmap cycles={ordered} onReviewPuzzle={onReviewPuzzle} />
    {ordered.map(cycle => <details key={cycle.id}><summary>Cycle {cycle.number} timing and samples{cycle.complete ? '' : ' (incomplete)'}</summary><MetricDetails metrics={summarizeAttempts(cycle.attempts)} /></details>)}
    <details className="insights-evidence"><summary>Puzzle-by-cycle matrix and histories</summary>
    {puzzles.size === 0 ? <p>No puzzle history yet.</p> : <><div className="insights-scroll" tabIndex={0} role="region" aria-label="Outcome and solution time by puzzle and cycle"><table><caption>Outcome and solution time by puzzle and cycle</caption><thead><tr><th scope="col">Puzzle</th>{ordered.map(c => <th scope="col" key={c.id}>Cycle {c.number}{c.complete ? '' : ' (incomplete)'}</th>)}</tr></thead><tbody>
      {[...puzzles.values()].map(puzzle => <tr key={puzzle.id}><th scope="row">{puzzle.id}</th>{ordered.map(cycle => { const attempt = cycle.attempts.find(a => a.puzzle.id === puzzle.id); return <td key={cycle.id}>{outcome(attempt)}{attempt?.outcome ? `; ${time(attempt.solveTime)}` : ''}</td>; })}</tr>)}
    </tbody></table></div>
    {[...puzzles.values()].map(puzzle => <details key={puzzle.id}><summary>Puzzle {puzzle.id} history</summary><p>Frozen rating {puzzle.rating}. <a href={puzzle.gameUrl} target="_blank" rel="noreferrer">Source game</a></p><div className="insights-scroll" tabIndex={0} role="region" aria-label={`History for puzzle ${puzzle.id}`}><table><caption>History for puzzle {puzzle.id}</caption><thead><tr><th scope="col">Cycle</th><th scope="col">Outcome</th><th scope="col">Failure reason</th><th scope="col">Solution time</th><th scope="col">First move</th><th scope="col">Review</th>{onReviewPuzzle && <th scope="col">Review access</th>}</tr></thead><tbody>
      {ordered.map(cycle => { const attempt = cycle.attempts.find(a => a.puzzle.id === puzzle.id); return <tr key={cycle.id}><th scope="row">{cycle.number}</th><td>{outcome(attempt)}</td><td>{attempt?.outcome === 'failure' ? attempt.failureReason || 'Not recorded' : '—'}</td><td>{attempt?.outcome ? time(attempt.solveTime) : '—'}</td><td>{attempt?.outcome ? time(attempt.firstMoveTime) : '—'}</td><td>{attempt?.outcome ? time(attempt.reviewTime) : '—'}</td>{onReviewPuzzle && <td>{attempt?.outcome && <button type="button" onClick={() => onReviewPuzzle(puzzle, cycle.id)}>Review</button>}</td>}</tr>; })}
    </tbody></table></div></details>)}</>}
    </details>
    <details className="insights-evidence"><summary>Theme and rating breakdowns</summary><Breakdowns attempts={ordered.flatMap(c => c.attempts)} /></details>
  </section>;
}

function TestGroup({ setName, policy, tests }: { setName: string; policy: string; tests: InsightTest[] }) {
  const ordered = [...tests].sort((a, b) => a.number - b.number);
  return <section className="insights-panel"><h3>{setName}</h3><p>Matching policy: {policy}</p>
    <TestChart tests={ordered} />
    {ordered.map(test => { const m = summarizeAttempts(test.attempts); const interval = wilson95(m.successes, m.attempts); return <article className="insights-test" key={test.id}>
      <h4>Test {test.number} — {test.complete ? 'Complete' : 'Incomplete'}</h4>
      <p>Matching policy: {test.policy}. {test.complete ? (test.recipe ? `Recipe: ${test.recipe}` : 'Matching recipe not recorded.') : 'Batch details remain hidden until completion.'}</p>
      {!test.complete && <p>Batch details and solutions remain hidden until completion.</p>}
      <dl className="insights-summary">
        <div><dt>Accuracy</dt><dd>{percent(m.accuracy)} ({m.successes} / {m.attempts})</dd></div>
        <div><dt>95% Wilson interval</dt><dd>{interval ? `${percent(interval.lower)}–${percent(interval.upper)}` : 'Unavailable'}</dd></div>
        <div><dt>Active solve time</dt><dd>{time(m.solveTime.count ? m.solveTime.total : null)}</dd></div>
      </dl>
      <details><summary>Timing and samples</summary><MetricDetails metrics={m} /></details>
      {test.complete && <details className="insights-evidence"><summary>Batch composition, themes and ratings</summary><h5>Actual batch composition</h5><p>{test.puzzles.length} frozen puzzles; themes may overlap.</p><Composition puzzles={test.puzzles} /><Breakdowns attempts={test.attempts} /></details>}
    </article>; })}
  </section>;
}

function Composition({ puzzles }: { puzzles: Puzzle[] }) {
  const groups = new Map<string, number>();
  for (const puzzle of puzzles) {
    const band = Math.floor(puzzle.rating / 200) * 200;
    const length = puzzle.solverMoves === 1 ? '1 move' : puzzle.solverMoves <= 3 ? '2–3 moves' : '4+ moves';
    const key = `${band}–${band + 199} · ${puzzle.primaryTheme} · ${length}`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return groups.size ? <div className="insights-scroll" tabIndex={0} role="region" aria-label="Frozen batch composition by rating, primary theme and length"><table><caption>Frozen batch composition by rating, primary theme and length</caption><thead><tr><th scope="col">Bucket</th><th scope="col">Puzzles</th></tr></thead><tbody>{[...groups].sort(([a], [b]) => a.localeCompare(b)).map(([key, count]) => <tr key={key}><th scope="row">{key}</th><td>{count}</td></tr>)}</tbody></table></div> : <p>No frozen batch composition available.</p>;
}

export default function Insights({ cycles, tests, setNames = [], selectedSetId = null, onSelectSet, selectionError, onRetrySelection, onReviewPuzzle }: InsightsProps) {
  const [query, setQuery] = useState('');
  const selected = setNames.find(set => set.id === selectedSetId);
  const matches = setNames.filter(set => `${set.name} ${set.id}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const options = selected && !matches.some(set => set.id === selected.id) ? [selected, ...matches] : matches;
  const selectedCycles = cycles.filter(cycle => cycle.setId === selectedSetId);
  const groups = new Map<string, InsightTest[]>();
  for (const test of tests) {
    if (test.setId !== selectedSetId) continue;
    groups.set(test.policy, [...(groups.get(test.policy) ?? []), test]);
  }
  return <main className="insights"><header className="insights-heading"><h1>Insights</h1>
    <p>Explore your training cycles and unseen test results.</p></header>
    {!selected ? <p>No saved sets yet. <a href="#sets">Create a set</a> to view its insights.</p> : <>
    <div className="insights-selector">
      <div><label htmlFor="insights-set">Training set</label><select id="insights-set" value={selected.id} onChange={event => onSelectSet?.(event.target.value)}>{options.map(set => <option key={set.id} value={set.id}>{set.name}</option>)}</select></div>
      <div><label htmlFor="insights-search">Find a set</label><input id="insights-search" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search by name or ID" /></div>
      {query && matches.length === 0 && <p role="status">No matching sets. Your current set remains selected.</p>}
      {selectionError && <p role="alert">{selectionError} <button className="button" type="button" onClick={onRetrySelection}>Retry</button></p>}
    </div>
    <details className="insights-definitions"><summary>How these results are measured</summary><p>Accuracy is clean successes divided by terminal attempts; failures and give-ups count once. In-progress attempts and replay are excluded. Solve time includes failures and excludes review. First-move samples exclude missing latencies; p90 uses the nearest rank. Themes overlap and repeated attempts are not independent. Wilson intervals are descriptive; small samples are uncertain. The first unseen test is not a pre-training baseline.</p></details>
    <section className="insights-section" aria-labelledby="training-insights"><h2 id="training-insights">Training cycles</h2>{selectedCycles.length === 0 ? <p>No training history yet. Start a cycle and complete puzzles to see accuracy and timing.</p> : <CycleSet setName={selected.name} cycles={selectedCycles} onReviewPuzzle={onReviewPuzzle} />}</section>
    <section className="insights-section" aria-labelledby="unseen-insights"><h2 id="unseen-insights">Unseen tests</h2>{groups.size === 0 ? <p>No unseen tests yet.</p> : [...groups.entries()].map(([policy, items]) => <TestGroup key={policy} setName={selected.name} policy={policy} tests={items} />)}</section>
    </>}
  </main>;
}
