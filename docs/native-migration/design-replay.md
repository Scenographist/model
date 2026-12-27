# One design request, all the way (#345)

`scripts/replay-design-request.mjs` sends one made-up request through every process that exists, shows the edit, applies it to a copy, takes it back and writes a report. Then it interrupts the service and tries twenty ways in which nothing may be shown.

**It qualifies nothing.** The model is a script, the person who looks at the edit is made up, and no live scene takes part.

## The request

A case stands half a metre from a locked pillar and has to keep one metre. By hand: it slides half a metre away. The request, the expected edit and every expected refusal are in [design-request.v1.json](../../contracts/testing/design-request.v1.json).

| Step | What runs | Kind |
| --- | --- | --- |
| Signed request over a Unix socket | the service in a process of its own, with its requests in a file | real process |
| Context | one made-up source, with its permission | real code |
| Plan | the planner in Python, which starts the solver in Rust | real processes |
| Order | the ranker in Python. It reads the context and checks the edit | real process, in shadow |
| Answer | a script that names the plan | **fixture** |
| Check before signing | TypeScript decides, Rust runs beside it | real process, in shadow |
| Proposal, cancel, apply, undo | the product's own functions, taken from Git at the pin | real code |
| The product's client of the service | in product pull request 1478, not at the pin | **blocked** |
| Database, accounts, admission, billing | nothing | **unavailable** |
| A learned order (#339), a request in free text (#340) | nothing | **blocked** |

Service, observer and product each work out project, scene, revision, digest of the scene and digest of the operations. They have to be the same. What the native parts say in shadow is only in the observer's file.

## Run

Build the Rust program with `cargo build --locked --release` in `native/`, and install `ml/uv.lock`. Commit first: a report with other files does not count.

```bash
SCENO_ML_PYTHON=$PWD/ml/.venv/bin/python node scripts/replay-design-request.mjs --offline --product pinned --clone <clone of the product> --out report.json
```

With `--product <commit>` it runs in a throwaway copy with that commit of the product. Such a report says `candidate`, names the commit of that copy, and never counts for the pin. `--seed` changes the order of the interruptions. `--verify report.json` checks an old report against the files as they are now.

It ends with 0 (passed), 1 (failed), 2 (input refused) or 3 (blocked: something is missing). The workflow Product tests runs it, and 3 fails there too.

## What has to hold

- Two runs from empty folders give the same edit, the same digests and the same scene after the undo.
- Twenty cases end with the expected code at the expected place, and none shows an edit: a cue, a missing number, old or foreign scenes, locks, rights, withdrawn references without a new epoch, changed answers, a repeated message, a cancellation.
- The same request under a new signature gets the same bytes, and the planner is not asked again.
- Killed before the claim, the request runs once afterwards. Killed later, it is never run again. A new request works.
- The native check answers alone only under decisions that a test signed. After a kill it stays off, the edit is the same, and without those decisions everything is in shadow.

A missing case, place, sample or process, another commit or another lock file makes the report worthless. `replay.test.ts` tries 31 such changes.

## Results of 27 December 2026

Model commit `e3737714`, Node 22.24.0, Python 3.13.18. Every run gave the edit `cand-8cbb8b35b936adef`: the case goes from x 5.5, z 4 to x 6.014, z 3.933.

| Product | Refusals | Interruptions | Cold p50 / p95, 5 starts | Warm p50 / p95, 20 requests |
| --- | --- | --- | --- | --- |
| Pin `0c376906`, seed `first` | 20 of 20, twice | 6 of 6 | 2,966 / 3,036 ms | 84 / 117 ms |
| Pin `0c376906`, seed `second` | 20 of 20, twice | 6 of 6 | 3,464 / 3,585 ms | 114 / 145 ms |
| Main `5fd3f6a5`, candidate | 20 of 20, twice | 6 of 6 | 2,712 / 2,791 ms | 76 / 99 ms |
| Main `f1f05eee`, candidate, model commit `7408c415` | 20 of 20, twice | 6 of 6 | 2,462 / 2,497 ms | 72 / 86 ms |
| Pull request 1478, `16464167`, candidate | 20 of 20, twice | 6 of 6 | 2,677 / 2,743 ms | 85 / 118 ms |

In each row 25 measured previews took 25 questions to the planner. A request has 9,003 bytes and a reply 1,384. Peak memory: service 258 MiB, planner 28, ranker 22, check in Rust 4.

Cold is from the start of the service to the edit, and contains the start of three processes and the reading of the product from Git. Warm is one more request to the same service. Memory is the most that a process held. The solver ends too soon to be read, so its memory is **not measured**. Four cores, and other work ran at the same time, so these times are no benchmark.

Three faults were built in on purpose, one at a time, and each was found: no second look at rights before an answer counts, operations that are not compared with the plan, and a lost request that counts as never asked. With the second one the product still refused the answer.

## Found on the way

- **The planner can drop a wish for a cue without a word.** Asked for a cue at another time and for one metre, it proposes the metre alone, and the proposal does not say that the wish was left out. This replay refuses every request with a cue. Whoever builds the real caller has to do that too, until the planner says it.
- An answer survives only in the process that gave it. After a restart the same request ends with `ALREADY_COMPLETED`, and the product has to ask anew.

## Going back

Revert the commit. Nothing uses it but the workflow. The stages in `contracts/native-compute/stages.v1.json` were never changed.
