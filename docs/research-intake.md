# Research intake and reconciliation (#4)

`src/research/` turns private research exports into one private crosswalk. It reads local files only. It has no Drive client, sends nothing and admits nothing.

Evidence identifiers are compared within their own population. A resource
reference includes its target population, so the same resource ID in two
catalogues remains two targets. Conflicting evidence stays in the private
crosswalk and attaches to neither catalogue entry.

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

`--ledger <file>` also writes the private ledger, see below.

Real sources need the policy engine and the quarantine of #5. The command connects neither, because somebody has to register the files and grant the look first. Until then they're all reported as `refused-by-policy`. Only a manifest marked `fixture: true`, in which every owner class is `synthetic`, runs without it.

## Before a file is opened

1. Policy decides, by the digest of the file. An operator must have registered it.
2. The quarantine (#5) opens it inside the strict sandbox: size, archive limits, active content, real format.
3. Only a `clean` verdict lets the importer read it, and only as what the sandbox found: an archive for a `member`, JSON for JSON, text for tables. Anything else is `read-as-another-format`. `not-inspected` and `refused-by-inspection` are states of their own, with a code and no rows.

`inspectionFrom` in `src/research/inspection.ts` connects the two. It registers and grants nothing. If the sandbox is missing, the file stays closed.

`ResearchIntake` in `src/research/intake.ts` is a stricter pair of ports for `reconcile`. It uses the same engine and quarantine, and adds:

- Only bytes that an operator recorded get in. The manifest and the record must name the same classes.
- The record is read again before each decision. A record that was removed, has expired or lost its rights counts at once, for `forIndex` too.
- A member is read only from a file that was inspected as a zip.
- After a clean verdict the same engine decides once more, now about reading. This is a second check, not a second person. Permission to look is not permission to read, and a stop or a withdrawal during the look counts.
- Each decision leaves a receipt: `released`, `denied` or `blocked`, a code and a digest. `blocked` means that this host has no sandbox.
- `forIndex` refuses a report when one of its sources was withdrawn, has expired or was stopped since. Pass a report through it before it is indexed. Nothing in this repository builds such an index yet.

A `ResearchIntake` remembers a withdrawal for as long as it exists. The engine forgets the file, and an operator may register it again. So the operator's records must drop the file too, or a new `ResearchIntake` would register it again, even on the same engine.

The quarantine refused every `.tsv` as an unsupported format, so both the 29-row file and the Wave 07 bundle would have been turned away. It now reads them as text, like `.csv`.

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
- **Claim citations.** A chunk points to the exact row that states the current claim, including the last applied claim correction or the revision where the claim first appears. An unexplained alternative has its own citation in the conflict group. The private crosswalk retains the original rows and intermediate corrections. Regenerating corrected chunks changes their subject digests, which requires review of any prior admission.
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

**`fixture: true` skips both steps.** It is a statement by whoever writes the manifest, and nothing can check that data is really made up. Never use it for an exported file.

The sandbox also refuses a table that starts with a byte order mark, and JSON with Windows line ends. Export those again.

One population holds one kind of source. Originals and revisions may share a name; evidence, corrections, aliases and specifications need their own (`population-mixes-roles`), so they are never counted together.

## The ledger and the second count

`src/research/ledger.ts` writes one JSON line for **every row that was read**: file, revision, tab, member and line; digests of file, table and row; version, canonical ID, disposition and reason; claimed rights and none granted; evidence, verification and who may see it. The first line names the report and the digest of the rest. It holds identifiers, but no free text: a version or status that isn't one short word becomes `withheld`. It is private like the report.

Each run also counts the raw bytes a second time, with other code than the importer. If the number of rows or the identifiers themselves differ, the run is incomplete. It is also incomplete with a Markdown table, which has no second route: export it as TSV. Prose holds no records. One author wrote both routes, so somebody else still has to compare the real counts.

## One line for each record

`src/research/inventory.ts` turns a report into an inventory: source, wave, content hash, version, canonical ID, duplicates, corrections, conflicts, evidence, rights, verification and relevance to issues. It's private, like the report. `inventorySummary` gives counts only, and names a catalogue only if it was cleared for that.

- Verification always says `unverified`: reading a record proves nothing about it.
- Relevance is a person's judgement, passed in. Until somebody has looked it is `null`, not empty.

`readiness` compares a run with what #4 asks for. It lists each missing input, each reported figure and how many identifiers two catalogues share, without a total. Generated data, unreadable rows and empty tabs never count. One table of the bundle is enough to find the bundle; only the figure of 162 shows that all of it is there. **Today every input is missing, and none of the four figures has been checked.** To be recognised, register and log tabs are named `resources`, `evidence`, `evaluations` and `corrections` in the manifest, and the catalogues `wave-07`, `register-resources`, `register-evidence` and `register-specifications`.

## What is still needed for the real run

1. Read access to the Local AI Engineering Intelligence folder, or an export of:
   - `Scenographist_ChatGPT2_missing_29.tsv`
   - `SCENO-CHATGPT2-LOCAL-INTEL-Wave07-Bundle.zip`
   - each tab of the Master Register
   - the correction logs
2. An operator who registers each file by its digest and grants the inspection.
3. Someone other than the author to compare the counts and to review rights.

## Checks

```bash
npm test
```

To remove the feature, revert the commit. Reports already written stay readable and grant nothing.
