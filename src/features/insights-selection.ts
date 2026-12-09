export const INSIGHTS_SELECTION_META = 'insights-selected-set';

type SetRecord = { id: string; createdAt: number };
type CycleRecord = { setId: string; createdAt: number };

/** Resolve only against saved sets; old metadata may refer to a deleted set. */
export function selectInsightSet(sets: SetRecord[], cycles: CycleRecord[], remembered: unknown): string | null {
  if (typeof remembered === 'string' && sets.some(set => set.id === remembered)) return remembered;
  const ids = new Set(sets.map(set => set.id));
  const eligible = cycles.filter(cycle => ids.has(cycle.setId));
  eligible.sort((a, b) => b.createdAt - a.createdAt || a.setId.localeCompare(b.setId));
  if (eligible.length) return eligible[0].setId;
  return [...sets].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0]?.id ?? null;
}
