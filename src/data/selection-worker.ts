import { selectTrainingSet, selectUnseenBatch, type TrainingSelectionOptions, type UnseenSelectionOptions } from '../domain/selection';
import type { Puzzle } from '../domain/types';

self.onmessage = (event: MessageEvent<{ puzzles: Puzzle[]; options: TrainingSelectionOptions; kind?: 'training' } | { puzzles: Puzzle[]; options: UnseenSelectionOptions; kind: 'unseen' }>) => {
  try {
    const result = event.data.kind === 'unseen'
      ? selectUnseenBatch(event.data.puzzles, event.data.options)
      : selectTrainingSet(event.data.puzzles, event.data.options);
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
