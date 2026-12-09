import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { JSDOM } from 'jsdom';

const source = { PuzzleId: 'p1', FEN: 'q3k1nr/1pp1nQpp/3p4/1P2p3/4P3/B1PP1b2/B5PP/5K2 b k - 0 17', Moves: 'e8d7 a2e6 d7d8 f7f8', Rating: '1760', RatingDeviation: '80', Popularity: '83', NbPlays: '172', Themes: 'fork pin', GameUrl: 'https://lichess.org/yyznGmXs/black#34' };

test('insights visualize terminal outcomes, sample boundaries and separate test groups', async () => {
  const dir = await mkdtemp(resolve('node_modules/.insights-test-'));
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(document.getElementById('root')!);
  try {
    const out = resolve(dir, 'insights.mjs');
    await build({ stdin: { contents: "export { default as Insights } from './src/features/Insights.tsx'; export { normalizePuzzle } from './src/domain/puzzle.ts';", resolveDir: process.cwd(), loader: 'ts' }, outfile: out, bundle: true, platform: 'node', format: 'esm', packages: 'external', plugins: [{ name: 'ignore-css', setup(plugin) { plugin.onResolve({ filter: /\.css$/ }, args => ({ path: args.path, namespace: 'empty-css' })); plugin.onLoad({ filter: /.*/, namespace: 'empty-css' }, () => ({ contents: '', loader: 'js' })); } }], logLevel: 'silent' });
    const { Insights, normalizePuzzle } = await import(pathToFileURL(out).href);
    const first = normalizePuzzle(source, 'fixture');
    const second = { ...first, id: 'p2', rating: 1950, themes: ['fork', 'fork'] };
    const success = { puzzle: first, outcome: 'success', solveTime: 5000, firstMoveTime: 500, reviewTime: 0 };
    const failure = { puzzle: first, outcome: 'failure', solveTime: 2000, firstMoveTime: null, reviewTime: 1000 };
    const active = { puzzle: second, outcome: null, solveTime: 100, firstMoveTime: null, reviewTime: 0 };
    const cycles = [
      { id: 'c1', setId: 's1', number: 1, complete: true, puzzles: [first, second], attempts: [success, { ...success, puzzle: second }] },
      { id: 'c2', setId: 's1', number: 2, complete: true, puzzles: [first, second], attempts: [failure] },
      { id: 'c3', setId: 's1', number: 3, complete: false, puzzles: [first, second], attempts: [active] },
    ];
    const tests = [
      { id: 't1', setId: 's1', number: 1, complete: true, policy: 'A', recipe: 'saved recipe', puzzles: [first], attempts: [success] },
      { id: 't2', setId: 's1', number: 2, complete: false, policy: 'A', recipe: 'SECRET-RECIPE', puzzles: [], attempts: [active] },
      { id: 't3', setId: 's1', number: 3, complete: true, policy: 'B', puzzles: [second], attempts: [{ ...failure, puzzle: second }] },
    ];
    let reviewed = '';
    await act(async () => { root.render(React.createElement(Insights, { cycles, tests, selectedSetId: 's1', setNames: [{ id: 's1', name: 'Training set' }], onReviewPuzzle: (p: { id: string }, cycle: string) => { reviewed = `${p.id}/${cycle}`; } })); });
    const text = document.body.textContent!;
    assert.match(text, /Training set/);
    assert.doesNotMatch(text, /SECRET-RECIPE/);
    assert.match(text, /Matching policy: A/);
    assert.match(text, /Matching policy: B/);
    assert.match(text, /Incomplete/);
    assert.deepEqual([...document.querySelectorAll('.insights-selector label')].map(label => label.textContent), ['Training set', 'Find a set']);
    const chart = document.querySelector('[aria-label="Cycle accuracy and active solve time chart, scroll horizontally"]')!;
    assert.equal(chart.querySelectorAll('svg').length, 1);
    assert.equal(chart.querySelectorAll('rect.insight-chart-accuracy').length, 2);
    assert.equal(chart.querySelectorAll('rect.insight-chart-time').length, 2);
    const cycleButtons = [...chart.querySelectorAll<SVGGElement>('[role="button"]')];
    assert.equal(cycleButtons.length, 2);
    assert.match(cycleButtons[0].getAttribute('aria-label')!, /2 of 2 solved, accuracy 100\.0%, active solve time 10 s/);
    assert.match(cycleButtons[1].getAttribute('aria-label')!, /0 of 1 solved, accuracy 0\.0%, active solve time 2 s/);
    await act(async () => { cycleButtons[0].dispatchEvent(new dom.window.FocusEvent('focusin', { bubbles: true })); });
    assert.match(document.querySelector('[role="tooltip"]')!.textContent!, /Cycle 1.*2 \/ 2.*100\.0%.*10 s/);
    const outcomes = document.querySelector('[aria-label="Puzzle outcomes by cycle"]')!;
    assert.match(outcomes.textContent!, /Cycle 3 \(incomplete\)/);
    assert.match(outcomes.textContent!, /In progress/);
    const timing = [...document.querySelectorAll('details')].find(el => el.querySelector('summary')?.textContent === 'Cycle 2 timing and samples')!;
    assert.match(timing.textContent!, /Review time/);
    const heat = document.querySelector('[aria-label="Accuracy by theme and frozen rating band"]')!;
    const fork = [...heat.querySelectorAll('tbody tr')].find(row => row.querySelector('th')?.textContent === 'fork')!;
    assert.match(fork.textContent!, /50\.0%.*1\/2 successes.*n=2; 1 unique puzzles/);
    assert.match(fork.textContent!, /100\.0%.*1\/1 successes.*n=1; 1 unique puzzles/);
    assert.match(heat.textContent!, /1600–1799/);
    assert.match(heat.textContent!, /1800–1999/);
    const testData = [...document.querySelectorAll('[aria-label="Completed unseen-test accuracy data"]')];
    assert.equal(testData.length, 2);
    assert.match(testData[0].textContent!, /100\.0%/);
    assert.match(testData[0].textContent!, /20\.7%–100\.0%/);
    assert.doesNotMatch(testData[0].textContent!, /SECRET-RECIPE/);
    assert.match(document.body.textContent!, /In progress/);
    assert.match(document.body.textContent!, /Not attempted/);
    const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(el => /p1/i.test(el.getAttribute('aria-label') ?? '') && /cycle 1/i.test(el.getAttribute('aria-label') ?? ''));
    assert.ok(button, 'terminal heatmap cell is reviewable with its identity');
    await act(async () => { button.click(); });
    assert.equal(reviewed, 'p1/c1');
    await act(async () => { root.render(React.createElement(Insights, { cycles: [cycles[2]], tests: [tests[1]], selectedSetId: 's1', setNames: [{ id: 's1', name: 'Training set' }] })); });
    assert.match(document.body.textContent!, /No completed cycles yet/);
    assert.match(document.body.textContent!, /No completed tests in this group yet/);
    assert.match(document.body.textContent!, /Unavailable/);
    assert.equal(document.querySelectorAll('.insight-charts svg').length, 0);
    assert.doesNotMatch(document.body.textContent!, /SECRET-RECIPE/);
    await act(async () => { root.render(React.createElement(Insights, { cycles: [cycles[0]], tests: [tests[0]], selectedSetId: 's1', setNames: [{ id: 's1', name: 'Training set' }] })); });
    assert.equal(document.querySelectorAll('[aria-label="Cycle accuracy and active solve time chart, scroll horizontally"] .insight-cycle-target').length, 1);
    const emptyCycle = { ...cycles[0], id: 'empty', number: 4, attempts: [] };
    const zeroCycle = { ...cycles[0], id: 'zero', number: 5, attempts: [{ ...failure, solveTime: 0 }] };
    await act(async () => { root.render(React.createElement(Insights, { cycles: [emptyCycle, zeroCycle], tests: [], selectedSetId: 's1', setNames: [{ id: 's1', name: 'Training set' }] })); });
    const targets = [...document.querySelectorAll('[aria-label="Cycle accuracy and active solve time chart, scroll horizontally"] [role="button"]')];
    assert.match(targets[0].getAttribute('aria-label')!, /accuracy Unavailable, active solve time Unavailable/);
    assert.match(targets[1].getAttribute('aria-label')!, /accuracy 0\.0%, active solve time 0 s/);
    const names = [{ id: 's1', name: 'Duplicate (set 1)' }, { id: 's2', name: 'Duplicate (set 2)' }, { id: 's3', name: 'Empty' }];
    const foreignCycle = { ...cycles[0], id: 'foreign', setId: 's2', number: 99 };
    const foreignTest = { ...tests[0], id: 'foreign-test', setId: 's2', policy: 'FOREIGN' };
    let selected = '';
    await act(async () => { root.render(React.createElement(Insights, { cycles: [...cycles, foreignCycle], tests: [...tests, foreignTest], selectedSetId: 's1', setNames: names, onSelectSet: (id: string) => { selected = id; } })); });
    assert.doesNotMatch(document.body.textContent!, /FOREIGN|Cycle 99/);
    assert.match(document.body.textContent!, /Matching policy: A/);
    assert.match(document.body.textContent!, /Matching policy: B/);
    const input = document.querySelector<HTMLInputElement>('#insights-search')!;
    await act(async () => { Simulate.change(input, { target: { value: 's2' } } as never); });
    const select = document.querySelector<HTMLSelectElement>('#insights-set')!;
    assert.deepEqual([...select.options].map(option => option.value), ['s1', 's2']);
    await act(async () => { select.value = 's2'; select.dispatchEvent(new dom.window.Event('change', { bubbles: true })); });
    assert.equal(selected, 's2');
    await act(async () => { root.render(React.createElement(Insights, { cycles: [...cycles, foreignCycle], tests: [...tests, foreignTest], selectedSetId: 's3', setNames: names })); });
    assert.match(document.body.textContent!, /No training history yet/);
    assert.match(document.body.textContent!, /No unseen tests yet/);
    assert.doesNotMatch(document.body.textContent!, /FOREIGN|Matching policy: A/);
  } finally {
    await act(async () => { root.unmount(); });
    dom.window.close();
    await rm(dir, { recursive: true, force: true });
  }
});
