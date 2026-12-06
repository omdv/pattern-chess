import type { Puzzle } from './types'

/** All supplied bounds are inclusive; omitted filters impose no restriction. */
export interface PuzzleFilters {
  minRating?: number
  maxRating?: number
  includeThemes?: readonly string[]
  excludeThemes?: readonly string[]
  phases?: readonly string[]
  minSolverMoves?: number
  maxSolverMoves?: number
}

export interface Weight { id: string; weight: number }
export interface Quota { id: string; count: number }
export interface Allocation { puzzle: Puzzle; bucket: string }
export interface Shortage { bucket: string; requested: number; assigned: number; missing: number }
export interface SelectionResult {
  ok: boolean
  puzzles: Puzzle[]
  allocations: Allocation[]
  quotas: Quota[]
  shortages: Shortage[]
  eligibleCount: number
}

export interface TrainingSelectionOptions {
  size: number
  seed: string | number
  filters: PuzzleFilters
  /** Percentages, whose sum must equal 100. Omit for an unbalanced selection. */
  themeWeights?: readonly Weight[]
}

export interface FrozenTrainingMember { puzzle: Puzzle; theme?: string }
export interface UnseenSelectionOptions {
  size: number
  seed: string | number
  filters: PuzzleFilters
  training: readonly FrozenTrainingMember[]
  balanced: boolean
  /** Source IDs and canonical keys from all sets, exposures and active reservations. */
  excludedIds?: Iterable<string>
  excludedPositionKeys?: Iterable<string>
}

const compare = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0

function requireSize(size: number): void {
  if (!Number.isSafeInteger(size) || size <= 0) throw new RangeError('Size must be a positive integer')
}

export function matchesFilters(puzzle: Puzzle, filters: PuzzleFilters): boolean {
  const { minRating, maxRating, includeThemes, excludeThemes, phases, minSolverMoves, maxSolverMoves } = filters
  return (minRating === undefined || puzzle.rating >= minRating)
    && (maxRating === undefined || puzzle.rating <= maxRating)
    && (minSolverMoves === undefined || puzzle.solverMoves >= minSolverMoves)
    && (maxSolverMoves === undefined || puzzle.solverMoves <= maxSolverMoves)
    && (!phases?.length || phases.includes(puzzle.phase))
    && (!includeThemes?.length || includeThemes.some(theme => puzzle.themes.includes(theme)))
    && (!excludeThemes?.length || !excludeThemes.some(theme => puzzle.themes.includes(theme)))
}

export function filterPuzzles(puzzles: readonly Puzzle[], filters: PuzzleFilters): Puzzle[] {
  return puzzles.filter(puzzle => matchesFilters(puzzle, filters))
}

/** Stable tie-breaking by ID, independent of input order. Weights need not total 100. */
export function largestRemainder(weights: readonly Weight[], total: number): Quota[] {
  if (!Number.isSafeInteger(total) || total < 0) throw new RangeError('Total must be a nonnegative integer')
  const ids = new Set<string>()
  let sum = 0
  for (const { id, weight } of weights) {
    if (!id || ids.has(id) || !Number.isFinite(weight) || weight < 0) throw new RangeError('Weights require distinct nonempty IDs and nonnegative finite values')
    ids.add(id)
    sum += weight
  }
  if (!Number.isFinite(sum) || (total > 0 && sum <= 0)) throw new RangeError('Weights must have a positive finite sum')
  const rows = weights.map(({ id, weight }) => {
    const exact = sum === 0 ? 0 : total * (weight / sum)
    const count = Math.floor(exact)
    return { id, count, remainder: exact - count }
  })
  let left = total - rows.reduce((n, row) => n + row.count, 0)
  const order = [...rows].sort((a, b) => b.remainder - a.remainder || compare(a.id, b.id))
  for (let i = 0; left > 0; i++, left--) order[i % order.length].count++
  return rows.sort((a, b) => compare(a.id, b.id)).map(({ id, count }) => ({ id, count }))
}

/** Reproducible Fisher–Yates shuffle. Never mutates the input. */
export function seededShuffle<T>(items: readonly T[], seed: string | number): T[] {
  let state = 2166136261
  const text = String(seed)
  for (let i = 0; i < text.length; i++) state = Math.imul(state ^ text.charCodeAt(i), 16777619)
  const result = [...items]
  for (let i = result.length - 1; i > 0; i--) {
    state = (state + 0x6d2b79f5) | 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    const j = Math.floor(((t ^ (t >>> 14)) >>> 0) / 4294967296 * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

interface Group { variants: Puzzle[]; excluded: boolean }

/** Union identities conservatively, including aliases that occur in different catalog versions. */
function identityGroups(puzzles: readonly Puzzle[], excludedIds: Set<string>, excludedKeys: Set<string>): Group[] {
  const parents = puzzles.map((_, i) => i)
  const root = (i: number): number => {
    while (parents[i] !== i) { parents[i] = parents[parents[i]]; i = parents[i] }
    return i
  }
  const ids = new Map<string, number>()
  const positions = new Map<string, number>()
  puzzles.forEach((puzzle, i) => {
    for (const [map, key] of [[ids, puzzle.id], [positions, puzzle.positionKey]] as const) {
      const existing = map.get(key)
      if (existing !== undefined) parents[root(i)] = root(existing)
      else map.set(key, i)
    }
  })
  const groups = new Map<number, Group>()
  puzzles.forEach((puzzle, i) => {
    const key = root(i)
    let group = groups.get(key)
    if (!group) { group = { variants: [], excluded: false }; groups.set(key, group) }
    group.variants.push(puzzle)
    if (excludedIds.has(puzzle.id) || excludedKeys.has(puzzle.positionKey)) group.excluded = true
  })
  const puzzleOrder = (a: Puzzle, b: Puzzle) => compare(a.id, b.id) || compare(a.positionKey, b.positionKey) || compare(a.sourceVersion, b.sourceVersion)
  const result = [...groups.values()]
  for (const group of result) group.variants.sort(puzzleOrder)
  return result.sort((a, b) => puzzleOrder(a.variants[0], b.variants[0]))
}

interface Edge { to: number; reverse: number; capacity: number }

/** Integral maximum flow; each canonical identity has capacity one. */
function allocate(groups: Group[], quotas: readonly Quota[], seed: string | number, matches: (puzzle: Puzzle, bucket: string) => boolean): SelectionResult {
  const buckets = quotas.filter(quota => quota.count > 0)
  const shuffled = seededShuffle(groups, seed)
  const source = 0, bucketStart = 1, groupStart = bucketStart + buckets.length, sink = groupStart + shuffled.length
  const graph: Edge[][] = Array.from({ length: sink + 1 }, () => [])
  const add = (from: number, to: number, capacity: number): Edge => {
    const edge = { to, reverse: graph[to].length, capacity }
    graph[from].push(edge)
    graph[to].push({ to: from, reverse: graph[from].length - 1, capacity: 0 })
    return edge
  }
  const assignments: { bucket: string; puzzle: Puzzle; edge: Edge }[] = []
  buckets.forEach((bucket, i) => {
    add(source, bucketStart + i, bucket.count)
    shuffled.forEach((group, j) => {
      const puzzle = group.variants.find(variant => matches(variant, bucket.id))
      if (puzzle) assignments.push({ bucket: bucket.id, puzzle, edge: add(bucketStart + i, groupStart + j, 1) })
    })
  })
  shuffled.forEach((_, j) => add(groupStart + j, sink, 1))
  for (;;) {
    const level = new Int32Array(graph.length).fill(-1)
    level[source] = 0
    const queue = [source]
    for (let q = 0; q < queue.length; q++) {
      const node = queue[q]
      for (const edge of graph[node]) if (edge.capacity > 0 && level[edge.to] < 0) {
        level[edge.to] = level[node] + 1
        queue.push(edge.to)
      }
    }
    if (level[sink] < 0) break
    const next = new Int32Array(graph.length)
    const send = (node: number, amount: number): number => {
      if (node === sink) return amount
      for (; next[node] < graph[node].length; next[node]++) {
        const edge = graph[node][next[node]]
        if (edge.capacity <= 0 || level[edge.to] !== level[node] + 1) continue
        const sent = send(edge.to, Math.min(amount, edge.capacity))
        if (sent) { edge.capacity -= sent; graph[edge.to][edge.reverse].capacity += sent; return sent }
      }
      return 0
    }
    while (send(source, Number.MAX_SAFE_INTEGER)) { /* drain the level graph */ }
  }
  const allocated = assignments.filter(item => item.edge.capacity === 0).map(({ bucket, puzzle }) => ({ bucket, puzzle }))
  const counts = new Map<string, number>()
  for (const item of allocated) counts.set(item.bucket, (counts.get(item.bucket) ?? 0) + 1)
  const shortages = quotas.flatMap(({ id, count }) => {
    const assigned = counts.get(id) ?? 0
    return assigned < count ? [{ bucket: id, requested: count, assigned, missing: count - assigned }] : []
  })
  const ok = shortages.length === 0
  const allocations = ok ? seededShuffle(allocated, `${seed}:order`) : []
  return { ok, puzzles: allocations.map(item => item.puzzle), allocations, quotas: [...quotas], shortages, eligibleCount: groups.length }
}

function eligibleGroups(puzzles: readonly Puzzle[], filters: PuzzleFilters, ids: Set<string>, keys: Set<string>): Group[] {
  return identityGroups(puzzles, ids, keys).filter(group => !group.excluded).map(group => ({
    ...group, variants: group.variants.filter(puzzle => matchesFilters(puzzle, filters)),
  })).filter(group => group.variants.length > 0)
}

export function selectTrainingSet(puzzles: readonly Puzzle[], options: TrainingSelectionOptions): SelectionResult {
  const { size, seed, filters, themeWeights } = options
  requireSize(size)
  const groups = eligibleGroups(puzzles, filters, new Set(), new Set())
  if (themeWeights !== undefined) {
    const sum = themeWeights.reduce((n, item) => n + item.weight, 0)
    if (Math.abs(sum - 100) > 1e-9) throw new RangeError('Theme percentages must total 100')
    const quotas = largestRemainder(themeWeights, size)
    return allocate(groups, quotas, seed, (puzzle, bucket) => puzzle.themes.includes(bucket))
  }
  return allocate(groups, [{ id: 'all', count: size }], seed, () => true)
}

export type LengthGroup = '1' | '2-3' | '4+'
export interface JointBucket { ratingBand: number; theme: string; length: LengthGroup }
export function ratingBand(rating: number): number { return Math.floor(rating / 200) * 200 }
export function lengthGroup(solverMoves: number): LengthGroup { return solverMoves <= 1 ? '1' : solverMoves <= 3 ? '2-3' : '4+' }
/** JSON tuple IDs are unambiguous even when a theme contains punctuation. */
export function jointBucketId(bucket: JointBucket): string { return JSON.stringify([bucket.ratingBand, bucket.theme, bucket.length]) }

export function selectUnseenBatch(puzzles: readonly Puzzle[], options: UnseenSelectionOptions): SelectionResult {
  const { size, seed, filters, training, balanced } = options
  requireSize(size)
  if (!training.length) throw new RangeError('A frozen training set is required')
  const ids = new Set(options.excludedIds)
  const keys = new Set(options.excludedPositionKeys)
  const counts = new Map<string, number>()
  const buckets = new Map<string, JointBucket>()
  for (const member of training) {
    ids.add(member.puzzle.id)
    keys.add(member.puzzle.positionKey)
    if (balanced && (!member.theme || !member.puzzle.themes.includes(member.theme))) throw new RangeError('Balanced training members require their allocated theme')
    const bucket: JointBucket = {
      ratingBand: ratingBand(member.puzzle.rating),
      theme: balanced ? member.theme! : member.puzzle.primaryTheme,
      length: lengthGroup(member.puzzle.solverMoves),
    }
    const id = jointBucketId(bucket)
    buckets.set(id, bucket)
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  const quotas = largestRemainder([...counts].map(([id, weight]) => ({ id, weight })), size)
  const groups = eligibleGroups(puzzles, filters, ids, keys)
  return allocate(groups, quotas, seed, (puzzle, id) => {
    const bucket = buckets.get(id)!
    return ratingBand(puzzle.rating) === bucket.ratingBand && lengthGroup(puzzle.solverMoves) === bucket.length
      && (balanced ? puzzle.themes.includes(bucket.theme) : puzzle.primaryTheme === bucket.theme)
  })
}
