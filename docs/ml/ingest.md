# Research for the native workers (#218)

The reconciliation of #4 and the quarantine of #5 stay as they are ([research-intake.md](../research-intake.md)). This adds the last step: which of those records a Python or Rust worker may see, and for what. It's no second register.

```text
file → policy → quarantine → reconcile → project() → ProjectionGate → read_projection() → ProjectionStore
        TypeScript, sees the files                                     worker, sees cleared records only
```

## State of the real research

**Nothing real was read.** The Drive folder asks for a Google sign-in, and this session has no Drive connection. All data here is made up. The figures that people reported earlier (162, 324, 377 and 770) are still unchecked, and they're never added up.

Missing for the real run:

1. Access to the Drive folder, or the export described below.
2. An operator who registers each file by its digest and grants the inspection.
3. Use records and admissions for each entry. The admission contract of the product has no kind for research claims yet, so its reader refuses them all.
4. Somebody other than the author who compares the counts and reviews the rights.

## The export that is needed

`npm run --silent cli -- research request` prints it, and [`contracts/research/export-request.v1.json`](../../contracts/research/export-request.v1.json) holds the same. Put the files outside any Git checkout, next to two files of your own:

| File | Holds |
| --- | --- |
| `manifest.json` | Each file with its digest, Drive ID, revision, times, class, columns and what it claims about its rights ([format](../research-intake.md#manifest)) |
| `permissions.json` | For each digest, a person's answer to seven questions: `read`, `cite`, `index`, `embed`, `evaluate`, `train`, `redistribute` |

One entry of `permissions.json`, in `{ "schema": "sceno.model.research-permissions/v1", "project": "…", "files": [ … ] }`:

```json
{ "sha256": "<64 hex digits>", "answers": { "read": "granted", "cite": "granted", "index": "denied", "embed": "denied", "evaluate": "unknown", "train": "denied", "redistribute": "denied" },
  "basis": "the license or agreement a yes rests on", "decidedBy": "person:<name>", "decidedAt": "2026-12-27T00:00:00Z", "expiresAt": "2027-06-27T00:00:00Z", "withdrawnAt": null }
```

- No answer follows from another one. That a file can be opened, or that it names a license, answers nothing. `unknown` refuses like `denied`.
- A record made from several files may do only what **all** of them allow, until the first of them runs out.
- To withdraw a file, set `withdrawnAt`. It counts at the next question, and everything made from the file ends with it.
- `train` and `redistribute` are recorded and still have no way out of this code.
- The schema asks for a `person:`. It can't prove that a person answered.

Then `npm run --silent cli -- research preflight --source <dir>` compares names and digests. It reads no row and permits nothing. It exits with 2 until every requested file is there, has its digest and may be read. Generated data never counts as complete.

## Every source and its rights

[`contracts/research/source-inventory.v1.json`](../../contracts/research/source-inventory.v1.json) lists the 14 sources that can be named in public: the research files that were asked for, the decisions and evidence of this repository, and the product source at the locked commit. **Every right of every one is `unknown`**, because no person has answered for any of them. That goes for our own code too: neither repository has a license file at its top level. The list has no digest of a research file, because nobody has exported one. A test fails when the list is out of date.

For the real files the same list is private:

```bash
npm run --silent cli -- research sources --source /private/research --out /private/sources.json
```

It gives each file its revision, digest, what it claims about itself, the seven answers and a state: `listed`, `withdrawn`, `expired`, `not-yet-decided` or `nobody-answered`. A yes that ended becomes `denied`. An `unknown` stays `unknown`. Only counts are printed.

## What a record needs

`src/research/projection.ts` makes one projection for one project, one use and one epoch. A record is in it only if every line holds:

| Check | Otherwise |
| --- | --- |
| Its fields still give its ID | `altered` |
| It belongs to the project that asks | `other-project` |
| Every file with a part in it may be read, corrections included | `source-not-allowed` |
| Its exact digest is admitted for the purpose, in this epoch | `not-admitted` |
| An operator recorded something about its use | `rights-unknown` |
| That record names this use | `use-not-granted` |
| It hasn't run out | `rights-expired` |
| It has one undisputed license, unless it is only cited | `license-unknown` |
| Its fields keep to the bounds of the Python reader | `out-of-bounds` |

- Uses are `cite`, `index`, `embed` and `evaluate`. **`train` and `export` always refuse**, whatever was recorded.
- Every entry gets exactly one outcome. Counts are given for each population, never as a sum.
- An item keeps source, canonical ID, revision, place, text digest, corrections, license, class and conflict group. A claim always says `unverified`.
- If access changes during the work, the whole projection is void.

## Withdrawal

`ProjectionGate.invalidate` belongs on `PolicyEngine.onInvalidate`. It drops each projection that the withdrawn file had a part in, and tells the worker. A new epoch or an expired right does the same when anybody asks.

`send` and `live` ask the rights again: policy, use record, epoch and time. So a file that is withdrawn between `project` and `send` isn't sent, and a grant that ends early ends the projection at the next `live`. The worker doesn't see that by itself: **ask `live` before using anything it made**. A copy of a projection can't be sent.

In the worker, `ProjectionStore` keeps records and everything made from them. A higher epoch deletes all of it for that project, under every use. `drop` does it for one projection by its digest, also when that order arrives first. A projection that was made earlier than the last one is refused. A record that is missing from the next projection takes its results along. A result that was still being computed is thrown away.
If the next projection keeps the same subject but changes its text or source lineage,
the worker discards the old results and counts the record as replaced. Settled
records retain the digests needed for that check after their text is released.

## Threat boundary

- The worker gets canonical JSON of up to 4 MiB and 5,000 items. It gets no file, archive, path, token or report. `read_projection` refuses unknown fields, repeated keys, another project or use, and anything that isn't canonical.
- Archives and tables are parsed in TypeScript behind the quarantine, never in Python.
- Text in a projection is data. Nothing here acts on it.
- The digest shows that something changed, not who wrote it. The channel of #222 carries the authentication.
- Projections and outcomes are private. Only `projectionSummary` may be shown.

## Limits

- One expired right ends the whole projection. The caller then makes a new one.
- Nothing connects a real admission yet, so outside the tests every projection is empty.
- The transport comes with #222. Until then both sides are tested against one file, `contracts/research/projection-cases.v1.json`.

## Run

```bash
node bin/run-tests.mjs tests/research/projection.test.ts
```

```bash
cd ml && uv run --locked pytest tests/ingest
```

## Roll back

Revert the commit. Nothing imports either side yet, and nothing is stored.

## The whole way at once (#293)

`tests/integration/withdrawal/chain.test.ts` withdraws one file while the epoch stays the same, with the real Python worker and the real Rust search:

```bash
SCENO_ML_PYTHON=ml/.venv/bin/python SCENO_PRODUCT_PATH=… SCENO_PRODUCT_MODULES=… node bin/run-tests.mjs tests/integration/withdrawal/chain.test.ts
```

| Withdrawn | What happens |
| --- | --- |
| After the vectors were made | The gate says no at once. The worker drops the records and vectors, and refuses the same bytes a second time |
| Before the worker starts again | A new worker remembers nothing. A new gate asks the permission itself, so the old projection isn't sent |
| Before or while the planner's model works | No plan. Before, the model isn't asked at all |
| During a search | The answer is thrown away and the scope ends, also when its first hit is another text: the withdrawn one had weighed in the numbers |

In each case the other file stays usable, and what is made anew holds no word, count or place of the withdrawn one.

The way from file to memory note, with its lineage record, interruptions and measurements, is in [the withdrawal guide](../withdrawal.md).
