import { parentPort } from 'node:worker_threads';
import { register } from 'tsx/esm/api';

register();
const { normalizePuzzle } = await import('../src/domain/puzzle.ts');
const { replayCatalogLine } = await import('./fast-replay.ts');

parentPort.on('message', ({ rows, sourceVersion }) => {
  const puzzles = [];
  const rejected = {};
  for (const row of rows) {
    try {
      puzzles.push(normalizePuzzle(row, sourceVersion, replayCatalogLine));
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'invalid row';
      rejected[reason] = (rejected[reason] ?? 0) + 1;
    }
  }
  parentPort.postMessage({ puzzles, rejected });
});
