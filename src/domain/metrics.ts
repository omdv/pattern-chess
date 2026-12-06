import type { Puzzle } from './types';

/** One scored puzzle attempt. Non-terminal attempts are excluded from metrics. */
export interface MetricAttempt {
  puzzle: Puzzle;
  outcome: 'success' | 'failure' | null;
  solveTime: number;
  firstMoveTime: number | null;
  reviewTime: number;
}

export interface Distribution {
  count: number;
  total: number;
  median: number | null;
  p90: number | null;
}

export interface AttemptMetrics {
  attempts: number;
  active: number;
  successes: number;
  accuracy: number | null;
  solveTime: Distribution;
  cleanSolveTime: Distribution;
  firstMoveTime: Distribution;
  cleanFirstMoveTime: Distribution;
  reviewTime: Distribution;
}

export interface ThemeMetrics extends AttemptMetrics {
  theme: string;
  uniquePuzzles: number;
}

/** Median of a numeric sample; null denotes an empty sample. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Nearest-rank 90th percentile; null denotes an empty sample. */
export function p90(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(0.9 * sorted.length) - 1];
}

export function distribution(values: readonly number[]): Distribution {
  return {
    count: values.length,
    total: values.reduce((sum, value) => sum + value, 0),
    median: median(values),
    p90: p90(values),
  };
}

/** Accuracy is a fraction in [0, 1], or null when no attempts are terminal. */
export function accuracy(successes: number, attempts: number): number | null {
  return attempts === 0 ? null : successes / attempts;
}

/** Descriptive two-sided 95% Wilson score interval, expressed as fractions. */
export function wilson95(successes: number, attempts: number): { lower: number; upper: number } | null {
  if (attempts === 0) return null;
  const z = 1.959963984540054;
  const proportion = successes / attempts;
  const z2 = z * z;
  const denominator = 1 + z2 / attempts;
  const center = (proportion + z2 / (2 * attempts)) / denominator;
  const margin = z * Math.sqrt(proportion * (1 - proportion) / attempts + z2 / (4 * attempts * attempts)) / denominator;
  return { lower: Math.max(0, center - margin), upper: Math.min(1, center + margin) };
}

export function summarizeAttempts(attempts: readonly MetricAttempt[]): AttemptMetrics {
  const terminal = attempts.filter(attempt => attempt.outcome !== null);
  const clean = terminal.filter(attempt => attempt.outcome === 'success');
  const firstMoves = (items: readonly MetricAttempt[]) => items.flatMap(attempt =>
    attempt.firstMoveTime === null ? [] : [attempt.firstMoveTime],
  );
  return {
    attempts: terminal.length,
    active: attempts.length - terminal.length,
    successes: clean.length,
    accuracy: accuracy(clean.length, terminal.length),
    solveTime: distribution(terminal.map(attempt => attempt.solveTime)),
    cleanSolveTime: distribution(clean.map(attempt => attempt.solveTime)),
    firstMoveTime: distribution(firstMoves(terminal)),
    cleanFirstMoveTime: distribution(firstMoves(clean)),
    reviewTime: distribution(terminal.map(attempt => attempt.reviewTime)),
  };
}

/** Each tagged terminal attempt contributes to every distinct applicable theme. */
export function summarizeThemes(attempts: readonly MetricAttempt[]): ThemeMetrics[] {
  const groups = new Map<string, MetricAttempt[]>();
  for (const attempt of attempts) {
    for (const theme of new Set(attempt.puzzle.themes)) {
      const group = groups.get(theme);
      if (group) group.push(attempt);
      else groups.set(theme, [attempt]);
    }
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([theme, group]) => ({
      theme,
      uniquePuzzles: new Set(group.filter(attempt => attempt.outcome !== null).map(attempt => attempt.puzzle.id)).size,
      ...summarizeAttempts(group),
    }));
}
