import { useState } from 'react';
import { summarizeAttempts, wilson95 } from '../domain/metrics';
import type { InsightCycle, InsightTest } from './Insights';
import './insight-charts.css';

const percentage = (value: number | null) => value === null ? 'Unavailable' : `${(value * 100).toFixed(1)}%`;
const seconds = (value: number | null) => value === null ? 'Unavailable' : `${(value / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 })} s`;
const top = 16;
const bottom = 156;
const left = 56;
const step = 90;
const chartWidth = (count: number) => Math.max(400, left + Math.max(count - 1, 0) * step + 60);
const xAt = (index: number) => left + index * step;
const percentY = (value: number) => bottom - value * (bottom - top);

function PercentGrid({ width }: { width: number }) {
  return <>{[0, 0.5, 1].map(value => <g key={value}>
    <line className="insight-chart-grid" x1={left - 10} x2={width - 15} y1={percentY(value)} y2={percentY(value)} />
    <text className="insight-chart-axis" x={left - 16} y={percentY(value) + 4} textAnchor="end">{value * 100}%</text>
  </g>)}</>;
}

export function CycleCharts({ cycles }: { cycles: InsightCycle[] }) {
  const [selectedCycle, setSelectedCycle] = useState<string | null>(null);
  const rows = cycles.filter(cycle => cycle.complete).sort((a, b) => a.number - b.number).map(cycle => ({
    cycle,
    metrics: summarizeAttempts(cycle.attempts),
  }));
  if (rows.length === 0) return <section className="insight-charts"><p>No completed cycles yet.</p></section>;

  const width = Math.max(400, left + rows.length * step + 70);
  const right = width - 60;
  const selected = rows.find(row => row.cycle.id === selectedCycle);
  const selectedIndex = rows.findIndex(row => row.cycle.id === selectedCycle);
  const maxTime = Math.max(0, ...rows.map(row => row.metrics.solveTime.count ? row.metrics.solveTime.total : 0));
  return <section className="insight-charts">
    <div className="insight-chart-legend"><span><i className="insight-legend-accuracy" aria-hidden="true" />Accuracy (%)</span><span><i className="insight-legend-time" aria-hidden="true" />Active solve time (s)</span></div>
    <div className="insight-chart-scroll" role="region" tabIndex={0} aria-label="Cycle accuracy and active solve time chart, scroll horizontally">
      <div className="insight-chart-canvas" style={{ width: `${width}px` }}>
        <svg viewBox={`0 0 ${width} 185`} aria-label="Completed cycle accuracy and active solve time">
          {[0, 0.5, 1].map(value => <g key={value}>
            <line className="insight-chart-grid" x1={left} x2={right} y1={percentY(value)} y2={percentY(value)} />
            <text className="insight-chart-axis" x={left - 8} y={percentY(value) + 4} textAnchor="end">{value * 100}%</text>
            <text className="insight-chart-axis" x={right + 8} y={percentY(value) + 4} textAnchor="start">{Number((maxTime * value / 1000).toPrecision(3))} s</text>
          </g>)}
          {rows.map(({ cycle, metrics }, index) => {
            const x = left + 35 + index * step;
            const accuracyHeight = (metrics.accuracy ?? 0) * (bottom - top);
            const timeHeight = maxTime ? metrics.solveTime.total / maxTime * (bottom - top) : 0;
            const label = `Cycle ${cycle.number}: ${metrics.successes} of ${metrics.attempts} solved, accuracy ${percentage(metrics.accuracy)}, active solve time ${seconds(metrics.solveTime.count ? metrics.solveTime.total : null)}`;
            return <g key={cycle.id} className="insight-cycle-target" role="button" tabIndex={0} aria-label={label} aria-pressed={selectedCycle === cycle.id}
              onMouseEnter={() => setSelectedCycle(cycle.id)} onMouseLeave={() => setSelectedCycle(null)}
              onFocus={() => setSelectedCycle(cycle.id)} onBlur={() => setSelectedCycle(null)}
              onClick={() => setSelectedCycle(cycle.id)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelectedCycle(cycle.id); } }}>
              <rect x={x - 32} y={top} width="64" height={bottom - top + 24} fill="transparent" />
              {metrics.accuracy !== null && <rect className="insight-chart-accuracy" x={x - 24} y={bottom - accuracyHeight} width="22" height={accuracyHeight} />}
              {metrics.solveTime.count > 0 && <rect className="insight-chart-time" x={x + 2} y={bottom - timeHeight} width="22" height={timeHeight} />}
              <text className="insight-chart-axis" x={x} y="176" textAnchor="middle">{cycle.number}</text>
            </g>;
          })}
        </svg>
        {selected && <div className="insight-cycle-tooltip" role="tooltip" style={{ left: `${Math.max(0, Math.min(width - 190, left + 35 + selectedIndex * step - 95))}px` }}>
          <strong>Cycle {selected.cycle.number}</strong>
          <span>Solved: {selected.metrics.successes} / {selected.metrics.attempts}</span>
          <span>Accuracy: {percentage(selected.metrics.accuracy)}</span>
          <span>Time: {seconds(selected.metrics.solveTime.count ? selected.metrics.solveTime.total : null)}</span>
        </div>}
        <p className="insight-chart-axis-label">Cycle</p>
      </div>
    </div>
  </section>;
}

export function TestChart({ tests }: { tests: InsightTest[] }) {
  const rows = tests.filter(test => test.complete).sort((a, b) => a.number - b.number).map(test => {
    const metrics = summarizeAttempts(test.attempts);
    return { test, metrics, interval: wilson95(metrics.successes, metrics.attempts) };
  });
  if (rows.length === 0) return <section className="insight-charts"><h4>Completed unseen-test accuracy</h4><p>No completed tests in this group yet. Incomplete batches are excluded.</p></section>;
  const width = chartWidth(rows.length);
  return <section className="insight-charts">
    <h4>Completed unseen-test accuracy</h4>
    <p>95% Wilson intervals; small samples are uncertain.</p>
    <div className="insight-chart-scroll" role="region" tabIndex={0} aria-label="Completed unseen-test accuracy chart, scroll horizontally">
      <div className="insight-chart-canvas" style={{ width: `${width}px` }}>
        <svg viewBox={`0 0 ${width} 185`} aria-hidden="true" focusable="false">
          <PercentGrid width={width} />
          {rows.map((row, index) => {
            const value = row.metrics.accuracy;
            const previous = index > 0 ? rows[index - 1].metrics.accuracy : null;
            return <g key={row.test.id}>
              {value !== null && previous !== null && <line className="insight-chart-line" x1={xAt(index - 1)} y1={percentY(previous)} x2={xAt(index)} y2={percentY(value)} />}
              {row.interval && <g className="insight-chart-interval"><line x1={xAt(index)} x2={xAt(index)} y1={percentY(row.interval.upper)} y2={percentY(row.interval.lower)} /><line x1={xAt(index) - 5} x2={xAt(index) + 5} y1={percentY(row.interval.upper)} y2={percentY(row.interval.upper)} /><line x1={xAt(index) - 5} x2={xAt(index) + 5} y1={percentY(row.interval.lower)} y2={percentY(row.interval.lower)} /></g>}
              {value !== null && <circle className="insight-chart-point" cx={xAt(index)} cy={percentY(value)} r="5" />}
              <text className="insight-chart-axis" x={xAt(index)} y="176" textAnchor="middle">{row.test.number}</text>
            </g>;
          })}
        </svg>
        <p className="insight-chart-axis-label">Test number</p>
      </div>
    </div>
    <div className="insight-chart-scroll" role="region" tabIndex={0} aria-label="Completed unseen-test accuracy data">
      <table><caption>Completed unseen-test accuracy and 95% Wilson intervals</caption><thead><tr><th scope="col">Test</th><th scope="col">Clean successes / terminal n</th><th scope="col">Accuracy</th><th scope="col">95% Wilson interval</th></tr></thead><tbody>
        {rows.map(({ test, metrics, interval }) => <tr key={test.id}><th scope="row">{test.number}</th><td>{metrics.successes} / {metrics.attempts}</td><td>{percentage(metrics.accuracy)}</td><td>{interval ? `${percentage(interval.lower)}–${percentage(interval.upper)}` : 'Unavailable'}</td></tr>)}
      </tbody></table>
    </div>
  </section>;
}
