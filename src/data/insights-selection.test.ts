import test from 'node:test';
import assert from 'node:assert/strict';
import { selectInsightSet } from '../features/insights-selection';

test('selection restores a valid choice or deterministically falls back to the newest saved cycle', () => {
  const sets = [{ id: 'b', createdAt: 1 }, { id: 'a', createdAt: 1 }, { id: 'c', createdAt: 5 }];
  const cycles = [{ setId: 'a', createdAt: 5 }, { setId: 'b', createdAt: 8 }, { setId: 'c', createdAt: 8 }, { setId: 'deleted', createdAt: 99 }];
  assert.equal(selectInsightSet(sets, cycles, 'a'), 'a');
  assert.equal(selectInsightSet(sets, cycles, 'deleted'), 'b');
  assert.equal(selectInsightSet(sets, cycles, null), 'b');
  assert.equal(selectInsightSet(sets, [], null), 'a');
  assert.equal(selectInsightSet([], cycles, 'a'), null);
  assert.equal(selectInsightSet(sets.filter(set => set.id !== 'a'), cycles, 'a'), 'b');
});
