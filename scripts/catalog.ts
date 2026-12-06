/*
 * Generate a catalog from an independently obtained Lichess CC0 snapshot.
 * Requires Node.js, tsx, and the zstd command-line decoder.
 *
 * npx tsx scripts/catalog.ts --input lichess_db_puzzle.csv.zst \
 *   --snapshot YYYY-MM-DD --sha256 <64-hex-sha256> [--out public/catalog]
 *
 * The checksum is mandatory: a changed input cannot silently reuse a version.
 * The output is a curated subset, not a manually reviewed or complete database.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { join } from 'node:path';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { TAXONOMY_VERSION, MOTIF_PRIORITY } from '../src/domain/puzzle';
import type { Puzzle } from '../src/domain/types';
import type { SourcePuzzleRow } from '../src/domain/puzzle';

const TARGET = 50_000;
const MAX_PACK_BYTES = 2 * 1024 * 1024;
const POLICY_VERSION = '1';
const usage = 'Usage: npx tsx scripts/catalog.ts --input <snapshot.csv.zst> --snapshot <YYYY-MM-DD> --sha256 <sha256> [--out <directory>]';

function argumentsFor(argv: string[]): { input: string; snapshot: string; sha256: string; out: string } {
  if (argv.includes('--help')) { console.log(usage); process.exit(0); }
  const values: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    if (!['--input', '--snapshot', '--sha256', '--out'].includes(key) || !argv[i + 1] || argv[i + 1].startsWith('--') || values[key]) throw new Error(usage);
    values[key] = argv[i + 1];
  }
  if (!values['--input'] || !/^\d{4}-\d{2}-\d{2}$/.test(values['--snapshot'] ?? '') || !/^[a-fA-F0-9]{64}$/.test(values['--sha256'] ?? '')) throw new Error(usage);
  return { input: values['--input'], snapshot: values['--snapshot'], sha256: values['--sha256'].toLowerCase(), out: values['--out'] ?? 'public/catalog' };
}

function csvFields(line: string): string[] {
  const fields: string[] = [];
  let value = '';
  let quoted = false;
  let closed = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { value += '"'; i++; }
      else if (ch === '"') { quoted = false; closed = true; }
      else value += ch;
    } else if (ch === ',') { fields.push(value); value = ''; closed = false; }
    else if (ch === '"' && value === '' && !closed) quoted = true;
    else if (closed || ch === '"') throw new Error('malformed CSV');
    else value += ch;
  }
  if (quoted) throw new Error('malformed CSV');
  fields.push(value);
  return fields;
}

function hash(value: string | Buffer): string { return createHash('sha256').update(value).digest('hex'); }
const ranks = new WeakMap<Puzzle, string>();
function ranking(puzzle: Puzzle): string {
  let rank = ranks.get(puzzle);
  if (!rank) { rank = hash(`${puzzle.id}\0${puzzle.positionKey}`); ranks.set(puzzle, rank); }
  return rank;
}
function comparePuzzles(a: Puzzle, b: Puzzle): number {
  const left = ranking(a), right = ranking(b);
  if (left !== right) return left < right ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  const aContent = JSON.stringify(a), bContent = JSON.stringify(b);
  return aContent < bContent ? -1 : aContent > bContent ? 1 : 0;
}
function band(rating: number): number { return Math.floor(rating / 200) * 200; }
function sortedCounts(counts: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}
function increment(counts: Record<string, number>, key: string): void { counts[key] = (counts[key] ?? 0) + 1; }
function coverage(puzzles: Puzzle[]) {
  const ratings: Record<string, number> = {}, primaryThemes: Record<string, number> = {}, themes: Record<string, number> = {};
  for (const puzzle of puzzles) {
    increment(ratings, `${band(puzzle.rating)}-${band(puzzle.rating) + 199}`);
    increment(primaryThemes, puzzle.primaryTheme);
    for (const theme of new Set(puzzle.themes)) increment(themes, theme);
  }
  return { ratings: sortedCounts(ratings), primaryThemes: sortedCounts(primaryThemes), themes: sortedCounts(themes) };
}

async function generate() {
  const options = argumentsFor(process.argv.slice(2));
  const sourceVersion = `${options.snapshot}-${options.sha256}`;
  const sourceHash = createHash('sha256');
  const decoder = spawn('zstd', ['-dc'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let decoderError = '';
  decoder.stderr.setEncoding('utf8');
  decoder.stderr.on('data', (chunk: string) => { decoderError += chunk; });
  // Keep compatibility with Node versions that predate Promise.withResolvers.
  const decoded = new Promise<void>((resolve, reject) => {
    decoder.on('error', reject);
    decoder.on('close', (code) => code === 0 ? resolve() : reject(new Error(`zstd failed (${code}): ${decoderError.trim()}`)));
  });
  // Attach handlers immediately, even if parsing fails before either promise settles.
  const decodedResult = decoded.then(() => null, (error: unknown) => error);
  const input = options.input === '-' ? process.stdin : createReadStream(options.input);
  const hashing = new Transform({ transform(chunk: Buffer, _encoding, callback) { sourceHash.update(chunk); callback(null, chunk); } });
  const inputResult = pipeline(input, hashing, decoder.stdin).then(() => null, (error: unknown) => error);
  const rows = createInterface({ input: decoder.stdout, crlfDelay: Infinity });
  const unique = new Map<string, Puzzle>();
  const rejected: Record<string, number> = {};
  let header: string[] | undefined;
  let total = 0, eligible = 0, duplicates = 0;
  const workers = Array.from({ length: Math.min(8, availableParallelism()) }, () =>
    new Worker(new URL('./catalog-worker.mjs', import.meta.url), { execArgv: [] }));
  const slots: Promise<void>[] = workers.map(() => Promise.resolve());
  let nextWorker = 0, failure: unknown;
  let batch: SourcePuzzleRow[] = [];
  async function submit(rows: SourcePuzzleRow[]) {
    const index = nextWorker++ % workers.length;
    await slots[index];
    if (failure) throw failure;
    const worker = workers[index];
    slots[index] = new Promise<void>((resolve, reject) => {
      const cleanup = () => { worker.off('message', onMessage); worker.off('error', onError); worker.off('exit', onExit); };
      const onError = (error: Error) => { cleanup(); reject(error); };
      const onExit = (code: number) => { cleanup(); reject(new Error(`Catalog worker exited (${code})`)); };
      const onMessage = (result: { puzzles: Puzzle[]; rejected: Record<string, number> }) => {
        cleanup();
        for (const [reason, count] of Object.entries(result.rejected)) rejected[reason] = (rejected[reason] ?? 0) + count;
        for (const puzzle of result.puzzles) {
          eligible++;
          const prior = unique.get(puzzle.positionKey);
          if (prior) {
            duplicates++;
            if (comparePuzzles(puzzle, prior) < 0) unique.set(puzzle.positionKey, puzzle);
          } else unique.set(puzzle.positionKey, puzzle);
        }
        resolve();
      };
      worker.once('message', onMessage);
      worker.once('error', onError);
      worker.once('exit', onExit);
      worker.postMessage({ rows, sourceVersion });
    }).catch((error: unknown) => { failure = error; });
  }
  try {
  for await (const line of rows) {
    if (!header) {
      header = csvFields(line.replace(/^\uFEFF/, ''));
      const required = ['PuzzleId', 'FEN', 'Moves', 'Rating', 'RatingDeviation', 'Popularity', 'NbPlays', 'Themes', 'GameUrl'];
      if (required.some((name) => !header!.includes(name)) || new Set(header).size !== header.length) throw new Error('Invalid Lichess CSV header');
      continue;
    }
    total++;
    if (total % 250_000 === 0) console.error(`Scanned ${total.toLocaleString()} rows; validated ${eligible.toLocaleString()} eligible puzzles`);
    let row: SourcePuzzleRow;
    try {
      const fields = csvFields(line);
      if (fields.length !== header.length) throw new Error('malformed CSV');
      row = Object.fromEntries(header.map((key, index) => [key, fields[index]])) as unknown as SourcePuzzleRow;
      // Cheap threshold rejection precedes the substantially more expensive legal replay.
      const numeric = [row.Rating, row.RatingDeviation, row.Popularity, row.NbPlays];
      if (numeric.some((value) => !/^-?\d+$/.test(value))) throw new Error('invalid rating metadata');
      const [rating, deviation, popularity, plays] = numeric.map(Number);
      if (rating < 600 || rating > 2600) { increment(rejected, 'rating'); continue; }
      if (popularity < 80) { increment(rejected, 'popularity'); continue; }
      if (plays < 100) { increment(rejected, 'plays'); continue; }
      if (deviation > 100) { increment(rejected, 'ratingDeviation'); continue; }
      batch.push(row);
      if (batch.length === 256) { const submitted = batch; batch = []; await submit(submitted); }
    } catch (error) {
      if (failure) throw failure;
      increment(rejected, error instanceof Error ? error.message : 'invalid row');
    }
  }
  if (batch.length) await submit(batch);
  await Promise.all(slots);
  if (failure) throw failure;
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
  const inputError = await inputResult;
  const decoderFailure = await decodedResult;
  if (inputError) throw inputError;
  if (decoderFailure) throw decoderFailure;
  if (!header) throw new Error('Empty source');
  const actualSha256 = sourceHash.digest('hex');
  if (actualSha256 !== options.sha256) throw new Error(`Snapshot checksum mismatch: got ${actualSha256}`);

  // Round-robin across rating bands, then themes within each band. Exhausted
  // buckets are skipped, so shortages redistribute without relaxing policy.
  const buckets = new Map<number, Map<string, Puzzle[]>>();
  for (const puzzle of unique.values()) {
    const rating = band(puzzle.rating);
    if (!buckets.has(rating)) buckets.set(rating, new Map());
    const byTheme = buckets.get(rating)!;
    if (!byTheme.has(puzzle.primaryTheme)) byTheme.set(puzzle.primaryTheme, []);
    byTheme.get(puzzle.primaryTheme)!.push(puzzle);
  }
  const bands = [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([, byTheme]) => ({
    themes: [...byTheme.entries()].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0).map(([, puzzles]) => ({ puzzles: puzzles.sort(comparePuzzles), index: 0 })), cursor: 0,
  }));
  const selected: Puzzle[] = [];
  while (selected.length < TARGET) {
    let added = false;
    for (const group of bands) {
      for (let i = 0; i < group.themes.length; i++) {
        const theme = group.themes[group.cursor++ % group.themes.length];
        if (theme.index < theme.puzzles.length) {
          selected.push(theme.puzzles[theme.index++]); added = true; break;
        }
      }
      if (selected.length === TARGET) break;
    }
    if (!added) break;
  }

  await mkdir(options.out, { recursive: true });
  const packs: { id: string; file: string; sha256: string; bytes: number; count: number; ratingMin: number; ratingMax: number; themes: Record<string, number> }[] = [];
  async function writePack(puzzles: Puzzle[]) {
    const bytes = Buffer.from(JSON.stringify(puzzles));
    if (bytes.length > MAX_PACK_BYTES) throw new Error('Pack exceeds 2 MiB');
    const sha256 = hash(bytes), id = sha256, file = `${sha256}.json`;
    await writeFile(join(options.out, file), bytes);
    packs.push({ id, file, sha256, bytes: bytes.length, count: puzzles.length,
      ratingMin: Math.min(...puzzles.map((puzzle) => puzzle.rating)), ratingMax: Math.max(...puzzles.map((puzzle) => puzzle.rating)), themes: coverage(puzzles).themes });
  }
  const ordered = selected.sort((a, b) => band(a.rating) - band(b.rating) || comparePuzzles(a, b));
  let pack: Puzzle[] = [], packBytes = 2, currentBand = -1;
  for (const puzzle of ordered) {
    const size = Buffer.byteLength(JSON.stringify(puzzle));
    if (size + 2 > MAX_PACK_BYTES) throw new Error(`Puzzle ${puzzle.id} exceeds pack size limit`);
    if (pack.length && (band(puzzle.rating) !== currentBand || packBytes + size + 1 > MAX_PACK_BYTES)) {
      await writePack(pack); pack = []; packBytes = 2;
    }
    currentBand = band(puzzle.rating);
    packBytes += size + (pack.length ? 1 : 0); pack.push(puzzle);
  }
  if (pack.length) await writePack(pack);
  const source = { name: 'Lichess puzzle database', url: 'https://database.lichess.org/#puzzles', license: 'CC0-1.0', snapshot: options.snapshot, sha256: actualSha256 };
  const policy = { version: POLICY_VERSION, taxonomyVersion: TAXONOMY_VERSION, ratingMin: 600, ratingMax: 2600, popularityMin: 80, playsMin: 100, ratingDeviationMax: 100, target: TARGET, motifPriority: MOTIF_PRIORITY, selection: 'deterministic round-robin rating bands and primary themes', deduplication: 'solver position: pieces, turn, castling and legal en-passant; counters ignored', manualReview: false };
  const report = { source, policy, sourceRows: total, eligible, duplicatePositions: duplicates, uniqueEligible: unique.size, selected: selected.length, exclusions: sortedCounts(rejected), coverage: coverage(selected), eligibleCoverage: coverage([...unique.values()]), subset: true };
  const manifest = { version: `${sourceVersion}-policy${POLICY_VERSION}`, source, policy, count: selected.length, coverage: report.coverage, packs };
  await writeFile(join(options.out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(join(options.out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(JSON.stringify({ sourceSha256: actualSha256, sourceRows: total, eligible, uniqueEligible: unique.size, selected: selected.length, packs: packs.length, exclusions: rejected, coverage: report.coverage }, null, 2));
}

generate().catch((error: unknown) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
