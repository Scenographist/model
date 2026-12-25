# Research intake and reconciliation (#4)

`src/research/` turns private research exports into one private crosswalk. It reads local files only. It has no Drive client, sends nothing and admits nothing.

## Status

| Question | Answer |
| --- | --- |
| Does the importer work on generated data? | Yes, see Checks below |
| Has it read the real Drive exports? | **No.** The session that wrote it had no Drive access |
| Is any research admitted for use? | **No.** Every entry leaves with all four purposes denied |

The Wave 07 test reproduces the *shape* published in #4 with invented rows: 121 + 29 + 12 rows, 19 columns, 162 distinct identifiers. It doesn't confirm the real files.

## Run it

Put the exports and a `manifest.json` in a private directory outside any Git checkout.

```bash
npm run --silent cli -- research reconcile --source /private/research --out /private/report.json
```

| Exit | Meaning |
| --- | --- |
| 0 | Every source was read and every expectation held |
| 2 | Refused, or the report was written but is incomplete |
| 1 | Internal error |

The command prints counts only. The report holds the original rows, so it's written with mode 0600 and refused inside a Git checkout. Running it again on the same input leaves the file unchanged. If the result differs, choose a new file name.

Real sources need the policy module from #5. Until that is connected, they're all reported as `refused-by-policy`. Only a manifest marked `fixture: true`, in which every owner class is `synthetic`, runs without it.

## Manifest

`src/research/manifest.ts` defines the closed format. Each source gives:

- its catalogue (`population`), the catalogue its references point at, its order and its role
- the file, the archive member and the SHA-256 of the file as exported
- the Drive file ID, native revision, tab, modification time and retrieval time
- owner class, classification, and what it claims about rights for each purpose
- which header names hold the ID, claim, license and so on. Nothing is guessed from a name

`expect` states the row and column counts for one source. `unions` states how many distinct IDs several sources must hold together, with none in common.

## Rules

- **Rows.** Each row gets one disposition and keeps its raw cells and locator. Malformed rows and unexported formulas are quarantined, not repaired.
- **Joins.** Only explicit identifiers and alias rows join records. A shared URL is listed and never merges two entries.
- **Changes.** If a later value differs, that is a conflict unless a correction row explains that exact change. All values are kept.
- **Evidence.** Evidence that names no known resource is kept as an orphan. Evidence that names two is kept as conflicting.
- **Counts.** Each catalogue is counted alone. Overlap is listed and there is no combined total.
- **Rights.** A license or rights cell is a claim. It never becomes a permission.

## Catalogues that must stay separate

| Catalogue | Figure | Source of the figure |
| --- | ---: | --- |
| Wave 07 resources | 162 distinct IDs | #4, 24 December 2026 |
| Master Register, candidate resources | 324 | Reported earlier, not re-read here |
| Master Register, evidence rows | 377 | Reported earlier, not re-read here |
| Master Register, evaluation specifications | 770, none executed | Reported earlier, not re-read here |

They overlap, so adding them is meaningless. The product's `docs/intelligence/research-reconciliation.md` also arrives at 162 IDs, split as 140 + 22. That is a different cut of the same catalogue.

## One line for each record

`src/research/inventory.ts` turns a report into an inventory: source, wave, content hash, version, canonical ID, duplicates, corrections, conflicts, evidence, rights, verification and relevance to issues. It's private, like the report. `inventorySummary` gives counts only, and names a catalogue only if it was cleared for that.

- Verification always says `unverified`: reading a record proves nothing about it.
- Relevance is a person's judgement, passed in. Until somebody has looked it is `null`, not empty.

`readiness` compares a run with what #4 asks for. It lists each missing input and each reported figure, without a total. Generated data, unreadable rows and empty tabs never count. One table of the bundle is enough to find the bundle; only the figure of 162 shows that all of it is there. **Today every input is missing, and none of the four figures has been checked.** To be recognised, register and log tabs are named `resources`, `evidence`, `evaluations` and `corrections` in the manifest, and the catalogues `wave-07`, `register-resources`, `register-evidence` and `register-specifications`.

## What is still needed for the real run

1. Read access to the Local AI Engineering Intelligence folder, or an export of:
   - `Scenographist_ChatGPT2_missing_29.tsv`
   - `SCENO-CHATGPT2-LOCAL-INTEL-Wave07-Bundle.zip`
   - each tab of the Master Register
   - the correction logs
2. The reviewed policy module from #5.
3. Someone other than the author to compare the counts and to review rights.

## Checks

```bash
npm test
```

To remove the feature, revert the commit. Reports already written stay readable and grant nothing.
