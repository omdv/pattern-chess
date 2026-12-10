# Pattern Chess

A local-first chess tactics trainer using a curated subset of the [Lichess puzzle database](https://database.lichess.org/#puzzles).

## Development environment

Install Nix with flakes enabled, then run:

```sh
nix develop
npm ci
npm run dev
```

The locked shell supplies Node.js 22, npm, and `zstd`. Use `npm run build` to create the static site and `npm run preview` to serve the build locally. For a GitHub Pages project site, run `BASE_PATH=/pattern-chess/ npm run build` and use the same `BASE_PATH=/pattern-chess/ npm run preview` when previewing it.

### GitHub Pages deployment

Pattern Chess is deployed independently of the `omdv.github.io` homepage. Pages is public; review the repository and built files for secrets, backups and raw datasets before publishing.

1. Verify whether `omdv/pattern-chess` already exists and that you have permission to publish it. Create it if needed, then add it as this checkout's Git remote; do not overwrite an existing repository.
2. Commit the application and generated catalog and prepared packs, and push the intended branch to `omdv/pattern-chess`. The included workflow runs on `main` or by manual dispatch.
3. In the repository's **Settings → Pages → Build and deployment**, select **GitHub Actions** as the source. Run or inspect **Actions → Deploy Pages**, and wait for the deployment to succeed.
4. Open `https://omdv.github.io/pattern-chess/`, download the catalog and a training set, and verify training works offline after reopening the app. The workflow checks pack hashes and the site-size limit before publishing.

The workflow uses `/pattern-chess/` as its project-site base. If the repository name or deployment branch differs, update `BASE_PATH` and the workflow trigger to match. To deploy later changes, push to the configured branch or dispatch the workflow.

Localhost and the deployed site have separate browser storage. To transfer existing progress, export a backup from **Settings** on the original site and restore it on the deployed site.

On iPhone, open the deployed site in Safari and choose Share → Add to Home Screen. While online, create a set from the catalog and allow its required packs to download; it can then be practiced offline. Test pools are downloaded on demand and must be downloaded before going offline to use them offline. The custom set builder remains available. To check offline readiness, install the app, download the required content, close it, and reopen it with networking disabled. A browser storage permission or Home Screen installation is not a backup.

In Settings, appearance and training preferences are grouped separately from **Storage and backups**. Use **Export backup** to save a copy, and **Choose backup to restore** to inspect the replacement summary before confirming. Import replaces local progress and settings but retains the union of existing and imported exposure history. A backup contains saved sets, puzzle contents, attempts, sessions, preferences, and exposure records.

App updates are offered outside an active session; finish or pause your work before accepting. Before a future schema-changing release, export a backup. Roll back an older site build only if it supports the current local database; otherwise publish a compatible corrective release rather than clearing data.

## Catalog generation

In **Catalog**, compare packs by puzzle rating, count and size. Open **About this catalog** for source and curation details, or **Pack theme coverage and checksum** for a pack's full checksum and themes. Short pack labels are for display; downloads are verified against the full checksum.

The raw Lichess snapshot is not included in the site. Obtain the CC0 `lichess_db_puzzle.csv.zst` from the database page and calculate its SHA-256, then run:

```sh
npm run catalog -- --input /path/to/lichess_db_puzzle.csv.zst --snapshot YYYY-MM-DD --sha256 <sha256>
```

The generator emits versioned packs and a manifest in `public/catalog`. It validates move sequences, filters for ratings 600–2600, popularity at least 80, at least 100 plays, and rating deviation at most 100, then selects across rating bands and themes. The catalog is a curated subset, not the full database or a claim of manual review. Puzzle exports are dedicated to the public domain under CC0 by Lichess.

The shipped 2026-12-01 snapshot has SHA-256 `5ca83388981ff2f480ebc2e18f532bef820ec89312ec0583cd5c19a9d52ef12a`. Of 6,217,718 source rows, 4,029,650 passed the policy and legal replay; 4,006,285 distinct solver positions remained after deduplication. The catalog selects 50,000 positions in 21 packs, covering ratings 600–2600 and the themes and counts detailed in `public/catalog/manifest.json` and `public/catalog/report.json`.

Catalog generation replays every eligible line and deduplicates the full snapshot; it can use several gigabytes of memory. The npm command permits up to an 8 GiB JavaScript heap and reports scan progress.

Legacy saved prepared sets continue to use their published test pools under `public/prepared`. To regenerate those assets from the published catalog, run `npm run prepare-sets`; existing saved sets retain their original membership and release metadata.

## Training and interpretation

Under **My sets**, choose an inclusive puzzle-rating range and a set size from 1 to 100, then select **Create set**. Matching catalog packs are downloaded and verified when needed; creating offline requires a cached catalog index and all packs intersecting the chosen range. Start or resume training under **Your sets**. Each saved set retains its exact puzzles and is reshuffled each cycle; multiple sets can share a range. The custom builder provides additional filters and theme balancing for downloaded puzzles. Theme-balance percentages allocate each puzzle to one bucket; actual tag coverage can overlap and add up to more than 100%. An incorrect legal move or giving up counts as one failed attempt; review does not change the result. Illegal moves do not count.

Use **Reset progress** under a saved set to permanently remove all of its training cycles and results after confirmation; the set and its puzzles remain, and the next cycle starts at cycle 1. Unseen-test history and recorded exposures are retained because previously seen puzzles cannot become unseen again. Existing backup files are not changed; restoring an older backup can restore the old training progress.

**Delete** permanently removes the selected set, its training cycles and results, and its linked unseen-test results after confirmation. Exposure history and shared puzzle content remain. A backup made before deletion can restore the deleted set and results.

At the start of a puzzle, the board highlights the origin and destination of the opponent's preceding move. This is context, not a scored move: it adds no animation delay and does not change the timer or result.

The board locks while a move is being saved or a puzzle is in review, then accepts moves again when the next puzzle is ready.

While solving, the Moves table shows your committed moves and the opponent's replies. It is read-only and does not reveal future solution moves; the history remains visible after a clean solve and returns when you resume a puzzle.

After a failed puzzle, the session panel shows the saved solution in a two-column table of your moves and the opponent's replies. Select a move or step through it with the review controls, then choose **Next puzzle** to continue. On narrow screens, the review panel follows the board. Incorrect-move markers are drawn on the board itself. Reviewing does not change the recorded result; the table does not contain alternative variations.

At the end of a cycle, the results grid shows each puzzle in cycle order: green for solved, red for failed. Select a numbered result to review its solution, then choose **Results** to return to the grid.

During training, the displayed puzzle rating comes from the saved puzzle snapshot; it is not a player rating. Cycle accuracy is clean terminal attempts divided by all terminal attempts in that cycle, shown as a percentage or `-` before the first completed attempt; an in-progress puzzle is excluded. The displayed solve timer stops when the puzzle is solved or failed and remains fixed during review. Insights retains the counts and shows each terminal attempt's solution time alongside its outcome in puzzle histories. Solution and first-move times exclude background, pauses, and review; review time is separate. Solution time is descriptive and does not affect scoring or puzzle selection. Abrupt termination can lose the most recent uncommitted timing checkpoint. Median and nearest-rank 90th percentile describe solve durations; sample sizes accompany the figures.

In **Insights**, search for and select a saved set to view its training and unseen-test dashboard. Your last explicit choice is remembered on this device. If it is unavailable, Insights selects the set with the most recently started cycle; if no sets have cycles, it selects the earliest-created set. A set without history shows empty results until you train or take a test.

Insights compares completed cycles within each set with a grouped accuracy and active solve-time chart; each metric has its own labeled scale. Hover, focus or tap a cycle's bars for exact results. The puzzle outcome grids show ten puzzles per row for each cycle, with consistent positions across cycles. Hover or focus a cell for its status and recorded solve time; select a completed result to open its review. The theme-by-rating plot places each puzzle at its frozen rating for each theme. A point is solved if the puzzle was ever solved, failed if all terminal attempts failed, or unattempted if none are terminal. Hover or focus for cycle history and select a point to review its latest completed attempt; on touch, tap a point and choose **Review**. Themes overlap, and repeated attempts are not independent. Unseen-test charts remain separate by set and matching policy and include sample sizes and descriptive 95% Wilson intervals. Incomplete cycles and tests are excluded from completed comparisons; small samples do not establish improvement or a player rating.

On narrow screens, scroll the theme-by-rating plot horizontally to see the full rating range.

When reviewing a result opened from Insights, choose **Results** to return to Insights.

Unseen tests require a saved training set. They are optional, separate from practice, and drawn from fresh local positions matched to the saved set's rating, theme and solution-length buckets. Their Wilson intervals are descriptive and do not establish causation or a player Elo. The first completed test is not a pre-training baseline. Repeated tests consume the unseen pool; choose a smaller batch or download additional packs if matching buckets run short.

## Data and licensing

Training data is stored locally. If a save fails, scored play pauses and shows an error rather than advancing without durable progress. Browser data can be deleted or evicted; export a backup from Settings. Unseen-test eligibility only covers exposure recorded on this device or in restored backups, not puzzles encountered elsewhere. See `LICENSE-THIRD-PARTY.txt` for board and piece attribution and their license terms.
