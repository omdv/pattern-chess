import { useEffect, useMemo, useState } from 'react'
import type { Puzzle } from '../domain/types'
import type { PuzzleFilters, SelectionResult, Weight } from '../domain/selection'
import { catalogPackLabels } from '../domain/catalog-labels'
import './catalog.css'
import './catalog-browser.css'

export interface Pack {
  id: string
  file: string
  sha256: string
  bytes: number
  count: number
  ratingMin: number
  ratingMax: number
  themes: Record<string, number>
}

export interface Manifest {
  version: string
  source: { name: string; url: string; license: string; snapshot: string; sha256: string }
  policy: { version: string; taxonomyVersion: string; ratingMin: number; ratingMax: number; popularityMin: number; playsMin: number; ratingDeviationMax: number; target: number; selection: string; deduplication: string; manualReview: boolean; motifPriority: readonly string[] }
  count: number
  coverage: { ratings: Record<string, number>; primaryThemes: Record<string, number>; themes: Record<string, number> }
  packs: Pack[]
}

export interface PreparedSet {
  id: string
  name: string
  minRating: number
  maxRating: number
  seed: string
  allocation: Record<string, string>
  training: Pack
  testPacks: Pack[]
  composition: { ratings: Record<string, number>; themes: Record<string, number>; primaryThemes: Record<string, number> }
}

export interface PreparedIndex {
  version: string
  catalogVersion: string
  source: Manifest['source']
  sets: PreparedSet[]
}


const entries = (counts: Record<string, number>) => Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))
const bytesLabel = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)

function Counts({ counts, total }: { counts: Record<string, number>; total?: number }) {
  const rows = entries(counts)
  return rows.length ? <ul className="catalog-counts">{rows.map(([name, count]) => <li key={name}><span>{name}</span><span>{count}{total ? ` (${(count / total * 100).toFixed(1)}%)` : ''}</span></li>)}</ul> : <p>None available.</p>
}

export function Catalog({ manifest, installedIds, onDownload }: { manifest: Manifest | null; installedIds: readonly string[]; onDownload: (pack: Pack) => Promise<void> }) {
  const [pending, setPending] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  async function download(pack: Pack) {
    setPending(pack.id)
    setErrors(previous => { const next = { ...previous }; delete next[pack.id]; return next })
    try { await onDownload(pack) } catch (error) { setErrors(previous => ({ ...previous, [pack.id]: errorMessage(error) })) } finally { setPending(null) }
  }
  if (!manifest) return <section className="catalog-browser"><h1>Catalog</h1><p>Catalog unavailable. Downloaded puzzles remain usable offline.</p></section>
  const labels = catalogPackLabels(manifest.packs.map(pack => pack.id))
  return <section className="catalog-browser">
    <header className="catalog-browser-heading"><h1>Catalog</h1><p>A curated selection from the Lichess puzzle database.</p></header>
    <div className="catalog-overview"><div><h2>Downloadable packs</h2><p>{manifest.count.toLocaleString()} puzzles <span>Snapshot {manifest.source.snapshot}</span></p></div>
      <details className="catalog-information"><summary>About this catalog</summary>
        <p>A curated subset, not the full Lichess database. Pack coverage is not an exact count for combined filters.</p>
        <p><a href={manifest.source.url} target="_blank" rel="noreferrer">{manifest.source.name}</a>, {manifest.source.license}, snapshot {manifest.source.snapshot}.</p>
        <p>Release <code className="catalog-hash">{manifest.version}</code><br />Policy {manifest.policy.version}, taxonomy {manifest.policy.taxonomyVersion}</p>
        <p>Source SHA-256: <code className="catalog-hash">{manifest.source.sha256}</code></p>
        <p>Puzzle ratings {manifest.policy.ratingMin}–{manifest.policy.ratingMax}; popularity at least {manifest.policy.popularityMin}, plays at least {manifest.policy.playsMin}, rating deviation at most {manifest.policy.ratingDeviationMax}. Target: {manifest.policy.target.toLocaleString()}. {manifest.policy.manualReview ? 'Manually reviewed.' : 'Not manually reviewed.'}</p>
        <p>Selection: {manifest.policy.selection}. Deduplication: {manifest.policy.deduplication}.</p>
        <h3>Rating coverage</h3><Counts counts={manifest.coverage.ratings} />
        <h3>Theme coverage (overlapping tags)</h3><Counts counts={manifest.coverage.themes} />
      </details>
    </div>
    {manifest.packs.length === 0 && <p>No packs are available in this release.</p>}
    <div className="catalog-pack-list">{manifest.packs.map(pack => {
      const installed = installedIds.includes(pack.id)
      return <article className="catalog-pack" key={pack.id}>
        <div className="catalog-pack-top"><div><h3>{pack.ratingMin}–{pack.ratingMax}</h3><p>{pack.count.toLocaleString()} puzzles <span>{bytesLabel(pack.bytes)}</span></p></div>
          <button className="button" type="button" disabled={installed || pending !== null} onClick={() => void download(pack)}>{installed ? 'Downloaded' : pending === pack.id ? 'Downloading…' : 'Download pack'}</button></div>
        <p className="catalog-pack-status">{installed ? 'Ready offline' : pending === pack.id ? 'Downloading and validating…' : 'Not downloaded'} <span>Pack {labels.get(pack.id)}</span></p>
        {errors[pack.id] && <p role="alert">Download failed: {errors[pack.id]}. This pack is not ready; try again.</p>}
        <details className="catalog-information"><summary>Pack theme coverage and checksum</summary><Counts counts={pack.themes} /><p>SHA-256: <code className="catalog-hash">{pack.sha256}</code></p></details>
      </article>
    })}</div>
  </section>
}

function ToggleList({ label, options, selected, onChange }: { label: string; options: string[]; selected: string[]; onChange: (value: string[]) => void }) {
  return <fieldset><legend>{label}</legend><div className="catalog-options">{options.map(option => <label key={option}><input type="checkbox" checked={selected.includes(option)} onChange={event => onChange(event.target.checked ? [...selected, option] : selected.filter(item => item !== option))} /> {option}</label>)}</div>{options.length === 0 && <p>No options in downloaded puzzles.</p>}</fieldset>
}

export function Builder({ puzzles, onSave, onInspect }: { puzzles: Puzzle[]; onSave: (name: string, selection: SelectionResult, filters: PuzzleFilters, themeWeights: Weight[] | undefined, seed: string) => Promise<void>; onInspect: (puzzle: Puzzle) => Promise<void> }) {
  const [name, setName] = useState('')
  const [size, setSize] = useState('100')
  const [minRating, setMinRating] = useState('600')
  const [maxRating, setMaxRating] = useState('2600')
  const [minMoves, setMinMoves] = useState('')
  const [maxMoves, setMaxMoves] = useState('')
  const [seed, setSeed] = useState(() => String(Date.now()))
  const [included, setIncluded] = useState<string[]>([])
  const [excluded, setExcluded] = useState<string[]>([])
  const [phases, setPhases] = useState<string[]>([])
  const [balanced, setBalanced] = useState(false)
  const [weights, setWeights] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saved, setSaved] = useState(false)
  const [inspecting, setInspecting] = useState(false)
  const [inspectError, setInspectError] = useState('')
  const themes = useMemo(() => [...new Set(puzzles.flatMap(puzzle => puzzle.themes))].sort(), [puzzles])
  const phaseOptions = useMemo(() => [...new Set(puzzles.map(puzzle => puzzle.phase))].sort(), [puzzles])
  const filters: PuzzleFilters = { minRating: Number(minRating), maxRating: Number(maxRating), includeThemes: included, excludeThemes: excluded, phases, ...(minMoves !== '' ? { minSolverMoves: Number(minMoves) } : {}), ...(maxMoves !== '' ? { maxSolverMoves: Number(maxMoves) } : {}) }
  const themeWeights: Weight[] | undefined = balanced ? Object.entries(weights).filter(([, value]) => value !== '').map(([id, value]) => ({ id, weight: Number(value) })) : undefined
  const numericValid = (value: string, min: number) => value !== '' && Number.isSafeInteger(Number(value)) && Number(value) >= min
  let problem = ''
  if (!numericValid(size, 1)) problem = 'Set size must be a positive whole number.'
  else if (!numericValid(minRating, 0) || !numericValid(maxRating, 0) || Number(minRating) > Number(maxRating)) problem = 'Enter a valid inclusive puzzle rating range.'
  else if ((minMoves !== '' && !numericValid(minMoves, 1)) || (maxMoves !== '' && !numericValid(maxMoves, 1)) || (minMoves !== '' && maxMoves !== '' && Number(minMoves) > Number(maxMoves))) problem = 'Enter a valid inclusive solver-move range.'
  else if (!seed.trim()) problem = 'Enter a selection seed.'
  else if (themeWeights && (themeWeights.length === 0 || themeWeights.some(item => !Number.isFinite(item.weight) || item.weight < 0) || Math.abs(themeWeights.reduce((sum, item) => sum + item.weight, 0) - 100) > 1e-9)) problem = 'Balance weights must be non-negative percentages totaling 100.'
  const selectionKey = JSON.stringify({ size: Number(size), seed, filters, themeWeights })
  const [computed, setComputed] = useState<{ key: string; puzzles: Puzzle[] | null; result: SelectionResult | null; error: string }>({ key: '', puzzles: null, result: null, error: '' })
  useEffect(() => {
    if (problem) return
    const worker = new Worker(new URL('../data/selection-worker.ts', import.meta.url), { type: 'module' })
    const timer = window.setTimeout(() => worker.postMessage({ puzzles, options: JSON.parse(selectionKey) }), 100)
    worker.onmessage = event => setComputed({ key: selectionKey, puzzles, result: event.data.result ?? null, error: event.data.error ?? '' })
    worker.onerror = event => setComputed({ key: selectionKey, puzzles, result: null, error: event.message })
    return () => { window.clearTimeout(timer); worker.terminate() }
  }, [puzzles, selectionKey, problem])
  const result = !problem && computed.key === selectionKey && computed.puzzles === puzzles ? computed.result : null
  if (!problem && computed.key === selectionKey && computed.puzzles === puzzles && computed.error) problem = computed.error
  const ratingCounts: Record<string, number> = {}, themeCounts: Record<string, number> = {}
  for (const puzzle of result?.puzzles ?? []) {
    const lower = Math.floor(puzzle.rating / 200) * 200
    const band = `${lower}–${lower + 199}`
    ratingCounts[band] = (ratingCounts[band] ?? 0) + 1
    for (const theme of new Set(puzzle.themes)) themeCounts[theme] = (themeCounts[theme] ?? 0) + 1
  }
  async function save() {
    if (!result?.ok || !name.trim() || saving) return
    setSaving(true); setSaveError(''); setSaved(false)
    try { await onSave(name.trim(), result, filters, themeWeights, seed); setSaved(true) } catch (error) { setSaveError(errorMessage(error)) } finally { setSaving(false) }
  }
  return <section className="catalog-view" onChange={() => { setSaved(false); setSaveError('') }}>
    <h1>Build a training set</h1><p>Counts are exact for downloaded puzzles only. Puzzle rating measures difficulty, not player Elo.</p>
    <fieldset className="catalog-builder-controls" disabled={saving}><legend>Set configuration and preview</legend>
    <div className="catalog-grid">
      <label>Set name <input value={name} onChange={event => setName(event.target.value)} /></label>
      <label>Set size <input type="number" min="1" step="1" value={size} onChange={event => setSize(event.target.value)} /></label>
      <label>Minimum puzzle rating <input type="number" min="0" step="1" value={minRating} onChange={event => setMinRating(event.target.value)} /></label>
      <label>Maximum puzzle rating <input type="number" min="0" step="1" value={maxRating} onChange={event => setMaxRating(event.target.value)} /></label>
      <label>Selection seed <input value={seed} onChange={event => setSeed(event.target.value)} /></label>
    </div>
    <button type="button" onClick={() => { setSeed(globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`); setSaved(false); setSaveError('') }}>Refresh selection seed</button>
    <details><summary>Advanced filters and balance</summary>
      <p>Filters apply together. Included themes match any selected tag; excluded themes win. An empty theme or phase selection imposes no restriction.</p>
      <ToggleList label="Include any theme" options={themes} selected={included} onChange={setIncluded} />
      <ToggleList label="Exclude any theme" options={themes} selected={excluded} onChange={setExcluded} />
      <ToggleList label="Game phases" options={phaseOptions} selected={phases} onChange={setPhases} />
      <div className="catalog-grid"><label>Minimum solver moves <input type="number" min="1" step="1" value={minMoves} onChange={event => setMinMoves(event.target.value)} /></label><label>Maximum solver moves <input type="number" min="1" step="1" value={maxMoves} onChange={event => setMaxMoves(event.target.value)} /></label></div>
      <label><input type="checkbox" checked={balanced} onChange={event => setBalanced(event.target.checked)} /> Balance by theme</label>
      {balanced && <fieldset><legend>Theme allocation percentages</legend><p>Enter weights totaling 100. Each puzzle fills one allocation slot; tags can overlap.</p><div className="catalog-grid">{themes.map(theme => <label key={theme}>{theme} (%) <input type="number" min="0" max="100" step="any" value={weights[theme] ?? ''} onChange={event => setWeights(previous => ({ ...previous, [theme]: event.target.value }))} /></label>)}</div></fieldset>}
    </details>
    <h2>Selection preview</h2>
    {problem && <p role="alert">{problem}</p>}
    {!problem && !result && <p role="status">Calculating selection…</p>}
    {result && <>
      <p>{result.eligibleCount.toLocaleString()} unique downloaded puzzles match; {result.puzzles.length.toLocaleString()} selected of {size} requested.</p>
      {!result.ok && <p role="alert">The requested selection is unavailable. Change filters or size, or download more packs. Balance quotas must be jointly achievable; no unrelated puzzles are substituted.</p>}
      {result.shortages.length > 0 && <><h3>Shortages</h3><ul>{result.shortages.map(shortage => <li key={shortage.bucket}>{shortage.bucket}: requested {shortage.requested}, assigned {shortage.assigned}, missing {shortage.missing}</li>)}</ul></>}
      {balanced && <><h3>Allocation quotas</h3><ul>{result.quotas.map(quota => <li key={quota.id}>{quota.id}: {result!.allocations.filter(item => item.bucket === quota.id).length} of {quota.count}</li>)}</ul></>}
      <h3>Selected rating distribution</h3><Counts counts={ratingCounts} total={result.puzzles.length} />
      <h3>Selected theme coverage</h3><p>Tags overlap, so coverage percentages can total more than 100%.</p><Counts counts={themeCounts} total={result.puzzles.length} />
      <details><summary>Selected puzzle metadata ({result.puzzles.length})</summary><p>Inspecting a position records exposure before showing it, so it cannot be used as an unseen test puzzle.</p>{inspectError && <p role="alert">Could not inspect puzzle: {inspectError}</p>}<div className="catalog-table-wrap" role="region" aria-label="Selected puzzle metadata" tabIndex={0}><table><thead><tr><th>ID</th><th>Source version</th><th>Rating</th><th>Phase</th><th>Solver moves</th><th>Themes</th><th>Allocation</th><th>Position</th></tr></thead><tbody>{result.puzzles.map(puzzle => <tr key={`${puzzle.sourceVersion}:${puzzle.id}`}><td>{puzzle.id}</td><td>{puzzle.sourceVersion}</td><td>{puzzle.rating}</td><td>{puzzle.phase}</td><td>{puzzle.solverMoves}</td><td>{puzzle.themes.join(', ')}</td><td>{balanced ? result!.allocations.find(item => item.puzzle === puzzle)?.bucket ?? '—' : '—'}</td><td><button type="button" disabled={inspecting} onClick={() => { setInspecting(true); setInspectError(''); void onInspect(puzzle).catch(error => setInspectError(errorMessage(error))).finally(() => setInspecting(false)) }}>Inspect {puzzle.id}</button></td></tr>)}</tbody></table></div></details>
    </>}
    <button type="button" disabled={!result?.ok || !name.trim() || saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save training set'}</button>
    {!name.trim() && <p>Enter a name to save the set.</p>}
    {saveError && <p role="alert">Could not save: {saveError}</p>}{saved && <p role="status">Training set saved.</p>}
    </fieldset>
  </section>
}
