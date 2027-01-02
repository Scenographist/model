# One design request, all the way (#345)

`scripts/replay-design-request.mjs` sends one made-up request through every process that exists, shows the edit, applies it to a copy, takes it back, has an independent judge look at the scene, and writes a report. Then it interrupts the service and tries twenty ways in which nothing may be shown.

**It qualifies nothing.** The model is a script, the person who looks at the edit is made up, and no live scene takes part.

## The request

A case stands half a metre from a locked pillar and has to keep one metre. By hand: it slides half a metre away. The request, the expected edit and every expected refusal are in [design-request.v1.json](../../contracts/testing/design-request.v1.json). What has to be true of the scene afterwards is in [design-request-outcome.v1.json](../../contracts/testing/design-request-outcome.v1.json).

| Step | What runs | Kind |
| --- | --- | --- |
| Signed request over a Unix socket | the service in a process of its own, with its requests in a file | real process |
| Context | one made-up source, with its permission | real code |
| Plan | the planner in Python, which starts the solver in Rust | real processes |
| Order | the ranker in Python. It reads the context and checks the edit | real process, in shadow |
| Answer | a script that names the plan | **fixture** |
| Check before signing | TypeScript decides, Rust runs beside it | real process, in shadow |
| Proposal, cancel, apply, undo | the product's own functions, taken from Git at the pin | real code |
| Judge | Python of [pull request 347](https://github.com/Scenographist/model/pull/347). It gets the operations and conditions written from the request, and not where the edit came from | real process |
| The product's client of the service, and the plan of its command rail | the product's own code from Git, over the same socket | real code where the product has it, **blocked** at the pin |
| Database, accounts, admission, billing | nothing | **unavailable** |
| A learned order (#339), a request in free text (#340) | nothing | **blocked** |

Service, observer and product each work out project, scene, revision, digest of the scene and digest of the operations. They have to be the same. What the native parts say in shadow is only in the observer's file.

## The product's own command rail

Product main has a client of the model service since 27 December. At such a commit the same request also goes that way: a sentence, the rail's listing of the scene, the product's client, the signed request, the planner and solver, and back into the product's own plan of commands. It has to give the same edit, for no credits, with the same scene after apply and undo. The model first asks for the distance between the two bodies, and the product works that answer out again.

Fourteen cases may show nothing: another sentence, an old or altered scene, another project, a withdrawn reference, lost rights, a moved place, another object, an altered or unsigned reply, a script where a model is wanted, another key, a person who leaves, and a lock after the answer.

The command-rail replay uses the Product's own plan functions. To exercise the Worker route, temporary D1 database and Durable Object against the same local Model service, run the separate Product journey at a commit that has the signed client and its lock-verified modules.

```bash
node scripts/replay-product-journey.mjs --offline --product <full-product-sha> --clone <product-git-store> --modules <lock-verified-package-root> --out <receipt>
```

The Worker rehearsal gives Vitest and Miniflare a private temporary directory and creates a local copy of the Product runtime configuration inside the disposable checkout. That copy removes the Workers AI binding and named deployment environments. The signed local Model service is the configured inference path. Product test setup installs a rejecting method on a local stand-in, and each journey checks that the method refuses before exercising Product-owned accounts and scene operations. The checked-in Product configuration is read from the exact selected Git commit.

## The judge

The same edit is judged twice removed from the planner: a gap of at least one metre, and nothing else changed. In the same call it judges seven other edits whose verdicts were written before: another right one, no change, too little, the wrong way, the locked pillar, a second object, and centimetres. If one of them gets another verdict, the report counts for nothing.

## Run

Build the Rust program with `cargo build --locked --release` in `native/`, and install `ml/uv.lock`. Commit first: a report with other files does not count.

```bash
SCENO_ML_PYTHON=$PWD/ml/.venv/bin/python node scripts/replay-design-request.mjs --offline --product pinned --clone <clone of the product> --out report.json
```

For a product with the client, `SCENO_PRODUCT_MODULES` has to name an install of the product with its packages. With `--product <commit>` it runs in a throwaway copy with that commit of the product. Such a report says `candidate`, names the commit of that copy, and never counts for the pin. `--seed` changes the order of the interruptions. `--verify report.json` checks an old report against the files as they are now.

Use the same explicit product SHA with `--verify` to verify a candidate receipt. The replay rebuilds the candidate lock from the product's Git objects. The source commit and candidate SHA reconstruct the same throwaway model commit on both runs.

It ends with 0 (passed), 1 (failed), 2 (input refused) or 3 (blocked: something is missing). The workflow Product tests runs it, and 3 fails there too.

## What has to hold

- Two runs from empty folders give the same edit, the same digests and the same scene after the undo.
- Twenty cases end with the expected code at the expected place, and none shows an edit: a cue, a missing number, old or foreign scenes, locks, rights, withdrawn references without a new epoch, changed answers, a repeated message, a cancellation.
- The same request under a new signature gets the same bytes, and the planner is not asked again.
- Killed before the claim, the request runs once afterwards. Killed later, it is never run again. A new request works.
- The native check answers alone only under decisions that a test signed. After a kill it stays off, the edit is the same, and without those decisions everything is in shadow.
- When the actual client is available, the v1 breakdown client refuses the synthetic image reference before any dispatch. The pinned run records that this boundary is unavailable.

A missing case, place, sample or process, another commit or another lock file makes the report worthless. `replay.test.ts` tries 36 such changes, and 41 where the product has the client.

## Results of 28 December 2026

Model commit `25a3a96f`, Node 22.24.0, Python 3.13.18, four cores and almost no other work. For a product other than the pin, the replay changes the lock in a throwaway copy. Every run gave the edit `cand-8cbb8b35b936adef`: the case goes from x 5.5, z 4 to x 6.014, z 3.933. That leaves 1.014 m, and the judge says right.

| Product | Refusals | Rail | Judge | Interruptions | Cold p50 / p95, 5 starts | Warm p50 / p95, 20 requests |
| --- | --- | --- | --- | --- | --- | --- |
| Main of 28 December, `2825de33`, seed first | 20, twice | 14 of 14, twice | right, twice | 6 | 2,397 / 2,558 ms | 74 / 90 ms |
| The same, seed second | 20, twice | 14 of 14, twice | right, twice | 6 | 2,268 / 2,337 ms | 69 / 81 ms |
| Pin `0c376906`, seed first | 20, twice | blocked | right, twice | 6 | 2,197 / 2,219 ms | 65 / 77 ms |
| Pin, seed second | 20, twice | blocked | right, twice | 6 | 2,210 / 2,280 ms | 65 / 73 ms |

Most memory: service 266 MiB, planner 28, ranker 22, solver 4.5, check in Rust 4.4. The signed request has 9,007 bytes and the reply 1,384.

Cold is from the start of the service to the edit, and contains the start of three processes and the reading of the product from Git. Warm is one more request to the same service. RSS is taken from each process's high-water mark. The fixture planner records Linux's `wait4` result for the exact solver it starts and reaps, so even a short solver run can be measured. Other processes are read through `/proc`. The receipt hashes the observer, reports how many of the 25 measured requests contributed a value for each process, and requires at least one observation for each. One request runs at a time.

Earlier commits of the product, on 27 December: `5fd3f6a5`, `f1f05eee` and pull request 1478 at `16464167` gave the same edit and the same twenty refusals.

Three faults were built in on purpose, one at a time, and each was found: no second look at rights before an answer counts, operations that are not compared with the plan, and a lost request that counts as never asked. With the second one the product still refused the answer.

## Found on the way

- **The rail does not send enough of the scene to plan with.** Its listing has no groups, no parents and no digest of the document. The service here reads the whole scene from a file of the product, and refuses when the listing shows another one. A real service needs such a way to read.
- **The rail has no word for a refusal.** Whatever stops the plan, the person reads that the model is unavailable. The reason is only on the side of the service.
- After a person leaves, the service is busy until the planner has stopped. A request in that moment gets `BUSY`.
- **The planner can drop a wish for a cue without a word.** Asked for a cue at another time and for one metre, it proposes the metre alone, and the proposal does not say that the wish was left out. This replay refuses every request with a cue. [Pull request 350](https://github.com/Scenographist/model/pull/350) lets the planner say it, and brings the cue to a person.
- An answer survives only in the process that gave it. After a restart the same request ends with `ALREADY_COMPLETED`, and the product has to ask anew.

## Going back

Revert the commit. Nothing uses it but the workflow. The stages in `contracts/native-compute/stages.v1.json` were never changed.
