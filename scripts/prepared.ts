/* Generate the published prepared sets from the pinned curated catalog. */
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { normalizePuzzle } from '../src/domain/puzzle';
import { ratingBand, selectTrainingSet, selectUnseenBatch } from '../src/domain/selection';
import type { Puzzle } from '../src/domain/types';
import type { Manifest, Pack } from '../src/features/Catalog';

const catalog = 'public/catalog';
const output = 'public/prepared';
const maxBytes = 2 * 1024 * 1024;
const ranges = [[600, 999], [1000, 1399], [1400, 1799], [1800, 2199], [2200, 2600]] as const;
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const sorted = (counts: Record<string, number>) => Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
function composition(puzzles: readonly Puzzle[]) {
  const ratings: Record<string, number> = {}, themes: Record<string, number> = {}, primaryThemes: Record<string, number> = {};
  const add = (counts: Record<string, number>, key: string) => { counts[key] = (counts[key] ?? 0) + 1; };
  for (const puzzle of puzzles) {
    const band = ratingBand(puzzle.rating);
    add(ratings, `${band}-${band + 199}`);
    add(primaryThemes, puzzle.primaryTheme);
    for (const theme of new Set(puzzle.themes)) add(themes, theme);
  }
  return { ratings: sorted(ratings), themes: sorted(themes), primaryThemes: sorted(primaryThemes) };
}
function validatePuzzle(puzzle: Puzzle, sourceVersion: string): void {
  const normalized = normalizePuzzle({
    PuzzleId: puzzle.id, FEN: puzzle.fen, Moves: [puzzle.setupMove, ...puzzle.moves].join(' '),
    Rating: String(puzzle.rating), RatingDeviation: String(puzzle.ratingDeviation), Popularity: String(puzzle.popularity),
    NbPlays: String(puzzle.plays), Themes: puzzle.themes.join(' '), GameUrl: puzzle.gameUrl,
    OpeningTags: puzzle.openingTags.join(' '),
  }, sourceVersion);
  for (const key of Object.keys(normalized) as (keyof Puzzle)[]) {
    if (JSON.stringify(puzzle[key]) !== JSON.stringify(normalized[key])) throw new Error(`Invalid ${key} for puzzle ${puzzle.id}`);
  }
}
async function generate() {
  const manifestBytes = await readFile(join(catalog, 'manifest.json'));
  const manifest = JSON.parse(manifestBytes.toString()) as Manifest;
  if (!manifest.version || !manifest.source || manifest.source.name !== 'Lichess puzzle database' || manifest.source.url !== 'https://database.lichess.org/#puzzles' || manifest.source.license !== 'CC0-1.0' || !/^\d{4}-\d{2}-\d{2}$/.test(manifest.source.snapshot) || !/^[a-f0-9]{64}$/.test(manifest.source.sha256) || !Array.isArray(manifest.packs) || !manifest.packs.length) throw new Error('Invalid catalog provenance or packs');
  const sourceVersion = `${manifest.source.snapshot}-${manifest.source.sha256}`;
  const version = `1-${hash(manifestBytes)}`;
  const puzzles: Puzzle[] = [];
  const ids = new Set<string>(), positions = new Set<string>(), packIds = new Set<string>();
  for (const pack of manifest.packs) {
    if (!/^[a-f0-9]{64}$/.test(pack.sha256) || pack.id !== pack.sha256 || pack.file !== `${pack.sha256}.json` || basename(pack.file) !== pack.file || packIds.has(pack.id)) throw new Error(`Invalid catalog pack reference: ${pack.file}`);
    packIds.add(pack.id);
    const bytes = await readFile(join(catalog, pack.file));
    if (bytes.length !== pack.bytes || hash(bytes) !== pack.sha256 || bytes.length > maxBytes) throw new Error(`Catalog pack checksum or size mismatch: ${pack.file}`);
    const entries: Puzzle[] = JSON.parse(bytes.toString());
    if (!Array.isArray(entries) || entries.length !== pack.count || !entries.length) throw new Error(`Catalog pack count mismatch: ${pack.file}`);
    for (const puzzle of entries) {
      validatePuzzle(puzzle, sourceVersion);
      if (ids.has(puzzle.id) || positions.has(puzzle.positionKey)) throw new Error(`Duplicate catalog identity: ${puzzle.id}`);
      ids.add(puzzle.id); positions.add(puzzle.positionKey); puzzles.push(puzzle);
    }
    if (Math.min(...entries.map(p => p.rating)) !== pack.ratingMin || Math.max(...entries.map(p => p.rating)) !== pack.ratingMax || JSON.stringify(composition(entries).themes) !== JSON.stringify(sorted(pack.themes))) throw new Error(`Catalog pack metadata mismatch: ${pack.file}`);
  }
  if (puzzles.length !== manifest.count) throw new Error('Catalog count mismatch');
  const selections = ranges.map(([minRating, maxRating]) => {
    const seed = `prepared:${version}:${minRating}-${maxRating}`;
    const filters = { minRating, maxRating };
    const result = selectTrainingSet(puzzles, { size: 100, seed, filters });
    if (!result.ok) throw new Error(`Training ${minRating}-${maxRating} shortage: ${JSON.stringify(result.shortages)}`);
    return { minRating, maxRating, seed, filters, training: result.puzzles, allocation: Object.fromEntries(result.allocations.map(item => [item.puzzle.id, item.bucket])) };
  });
  const trainingIds = new Set(selections.flatMap(set => set.training.map(p => p.id)));
  const trainingPositions = new Set(selections.flatMap(set => set.training.map(p => p.positionKey)));
  const prepared = selections.map(set => {
    const candidates = puzzles.filter(p => p.rating >= set.minRating && p.rating <= set.maxRating && !trainingIds.has(p.id) && !trainingPositions.has(p.positionKey));
    const result = selectUnseenBatch(candidates, { size: 20, seed: `${set.seed}:validation`, filters: set.filters, training: set.training.map(puzzle => ({ puzzle })), balanced: false });
    if (!result.ok) throw new Error(`Test ${set.minRating}-${set.maxRating} shortage: ${JSON.stringify(result.shortages)}`);
    return { ...set, candidates };
  });
  await mkdir(output, { recursive: true });
  async function writePack(entries: Puzzle[]): Promise<Pack> {
    const bytes = Buffer.from(JSON.stringify(entries));
    if (!entries.length || bytes.length > maxBytes) throw new Error('Invalid prepared pack size');
    const sha256 = hash(bytes), file = `${sha256}.json`;
    await writeFile(join(output, file), bytes);
    return { id: sha256, file, sha256, bytes: bytes.length, count: entries.length, ratingMin: Math.min(...entries.map(p => p.rating)), ratingMax: Math.max(...entries.map(p => p.rating)), themes: composition(entries).themes };
  }
  async function writePacks(entries: Puzzle[]): Promise<Pack[]> {
    const packs: Pack[] = [];
    let batch: Puzzle[] = [], bytes = 2;
    for (const puzzle of entries) {
      const length = Buffer.byteLength(JSON.stringify(puzzle));
      if (length + 2 > maxBytes) throw new Error(`Puzzle ${puzzle.id} exceeds pack limit`);
      if (batch.length && bytes + length + 1 > maxBytes) { packs.push(await writePack(batch)); batch = []; bytes = 2; }
      bytes += length + (batch.length ? 1 : 0); batch.push(puzzle);
    }
    if (batch.length) packs.push(await writePack(batch));
    return packs;
  }
  const sets = [];
  for (const set of prepared) {
    sets.push({ id: hash(`${version}:${set.minRating}-${set.maxRating}`), name: `${set.minRating}–${set.maxRating}`, minRating: set.minRating, maxRating: set.maxRating, seed: set.seed, allocation: set.allocation, training: await writePack(set.training), testPacks: await writePacks(set.candidates), composition: composition(set.training) });
  }
  await writeFile(join(output, 'index.json'), `${JSON.stringify({ version, catalogVersion: manifest.version, source: manifest.source, sets }, null, 2)}\n`);
  console.log(JSON.stringify({ version, sets: sets.map(set => ({ name: set.name, training: set.training.count, candidates: set.testPacks.reduce((n, pack) => n + pack.count, 0), testPacks: set.testPacks.length })) }, null, 2));
}
generate().catch((error: unknown) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
