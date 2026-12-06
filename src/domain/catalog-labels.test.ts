import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogPackLabels } from './catalog-labels';

test('catalog labels distinguish colliding hash prefixes and retain full identity mapping', () => {
  const ids = [
    '0123456789ab' + '1'.repeat(44) + 'deadbeef',
    '0123456789ab' + '2'.repeat(44) + 'deadbeef',
    '0123456789ac' + '3'.repeat(44) + 'cafebabe',
    'fedcba98' + '4'.repeat(56),
  ];
  const labels = catalogPackLabels(ids);
  assert.equal(new Set(ids.map(id => labels.get(id))).size, ids.length);
  assert.deepEqual([...labels], [...catalogPackLabels([...ids].reverse())]);
  for (const id of ids) {
    assert.ok(labels.get(id)!.length < id.length);
    assert.ok(labels.get(id)!.startsWith(id.slice(0, 8)));
  }
});
