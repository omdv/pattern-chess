import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { selectTrainingSet, selectUnseenBatch } from './selection';
import type { Puzzle } from './types';
import type { PreparedIndex, Pack } from '../features/Catalog';

const readPack = async (pack: Pack): Promise<Puzzle[]> => JSON.parse(await readFile(`public/prepared/${pack.file}`, 'utf8'));

test('published sets remain deterministic, range-bounded, and separate from feasible fresh tests', async () => {
  const index: PreparedIndex = JSON.parse(await readFile('public/prepared/index.json', 'utf8'));
  const ranges = [[600, 999], [1000, 1399], [1400, 1799], [1800, 2199], [2200, 2600]];
  assert.equal(index.sets.length, ranges.length);
  const training = await Promise.all(index.sets.map(set => readPack(set.training)));
  const ids = new Set(training.flat().map(p => p.id));
  const positions = new Set(training.flat().map(p => p.positionKey));
  assert.equal(ids.size, 500);
  assert.equal(positions.size, 500);
  for (let i = 0; i < index.sets.length; i++) {
    const set = index.sets[i];
    assert.deepEqual([set.minRating, set.maxRating], ranges[i]);
    assert.equal(training[i].length, 100);
    const candidates = (await Promise.all(set.testPacks.map(readPack))).flat();
    for (const puzzle of [...training[i], ...candidates]) assert.ok(puzzle.rating >= set.minRating && puzzle.rating <= set.maxRating);
    for (const puzzle of candidates) {
      assert.equal(ids.has(puzzle.id), false);
      assert.equal(positions.has(puzzle.positionKey), false);
    }
    const options = { size: 100, seed: set.seed, filters: { minRating: set.minRating, maxRating: set.maxRating } };
    const reconstructed = selectTrainingSet([...candidates, ...training[i]].reverse(), options);
    assert.equal(reconstructed.ok, true);
    assert.deepEqual(reconstructed.puzzles.map(p => p.id), training[i].map(p => p.id));
    const testOptions = { size: 20, seed: 'regression', filters: options.filters, training: training[i].map(puzzle => ({ puzzle })), balanced: false };
    assert.equal(selectUnseenBatch(candidates, testOptions).ok, true);
    const exhausted = selectUnseenBatch([], testOptions);
    assert.equal(exhausted.ok, false);
    assert.ok(exhausted.shortages.length > 0);
  }
});
