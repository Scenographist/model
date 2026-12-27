# Research for the native workers (#218)

The reconciliation of #4 and the quarantine of #5 stay as they are ([research-intake.md](../research-intake.md)). This adds the last step: which of those records a Python or Rust worker may see, and for what. It's no second register.

```text
file → policy → quarantine → reconcile → project() → ProjectionGate → read_projection() → ProjectionStore
        TypeScript, sees the files                                     worker, sees cleared records only
```

## State of the real research

**Nothing real was read.** The Drive folder asks for a Google sign-in, and this session has no Drive connection. All data here is made up. The figures that people reported earlier (162, 324, 377 and 770) are still unchecked, and they're never added up.

Missing for the real run:

1. Access to the Drive folder, or these files: `Scenographist_ChatGPT2_missing_29.tsv`, `SCENO-CHATGPT2-LOCAL-INTEL-Wave07-Bundle.zip`, every tab of the Master Register, the correction logs and the Definitive R&D Engineering Strategy.
2. An operator who registers each file by its digest and grants the inspection.
3. Use records and admissions for each entry. The admission contract of the product has no kind for research claims yet, so its reader refuses them all.
4. Somebody other than the author who compares the counts and reviews the rights.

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
