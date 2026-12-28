<!-- Written by scripts/issue-record.ts from contracts/program/issues.v1.json. Change that file. -->
# Closure packets

One for each implementation issue, at `main` `988f0941`. The short form is [completion-matrix.md](completion-matrix.md).

Every issue also asks for an independent review by a person. The reviewer checks the criteria, runs the tests, and writes in the issue: the commit, the result and any limit. The state of each criterion was judged by agents.

A test command runs without the product. With `SCENO_PRODUCT_PATH` it also runs the parts that need it. For a pull request, run it on that branch.

### [2](https://github.com/Scenographist/model/issues/2) Workspace and offline test runner

State: **Completed and independently verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/2)

- **Completed and independently verified**: A clean checkout after locked dependency installation passes check and test offline.
- **Completed and independently verified**: Missing real inputs yield an explicit refusal, while fixture mode is visibly synthetic.

| | |
| --- | --- |
| Source | bin/, src/core/, src/cli/, src/net/guard.ts, src/testing/, docs/decisions/0001-workspace.md |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/smoke/doctor.test.ts tests/smoke/network.test.ts tests/smoke/repository.test.ts tests/core/clock.test.ts tests/core/json-schema.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | [on record](https://github.com/Scenographist/model/issues/2) |

### [3](https://github.com/Scenographist/model/issues/3) Product lock and source map

State: **Completed and independently verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/3)

- **Completed and independently verified**: At the planning SHA the inventory accounts for all 2,681 blobs and distinguishes unknown coverage from an absent test.
- **Completed and independently verified**: Drift cannot silently update the lock.

| | |
| --- | --- |
| Source | src/product/, contracts/product-lock.json |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/product/inventory.test.ts tests/product/reader.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. The part from #159 has no review of any kind. |
| Review by a person | [on record](https://github.com/Scenographist/model/issues/3) |

### [4](https://github.com/Scenographist/model/issues/4) Research reconciliation

State: **Blocked by rights.** The owner has to allow reading the real Drive exports and name who checks counts and rights. Then the real import runs.

- **Blocked by rights**, met in part: In simulation only: Reruns are idempotent. tests/research/reconcile.test.ts:149 'the same input gives the same bytes in any manifest order', invented rows only.
- **Blocked by rights**, met in part: In simulation only: Every row has one disposition and locator. tests/research/reconcile.test.ts:44, invented rows only.
- **Implemented but unreviewed**: No unreviewed content enters index, evaluation, prompt or training. tests/research/reconcile.test.ts:44 (no purpose granted), tests/retrieval/retrieval.test.ts:203 'chunks that nothing can read until each is admitted'.

| | |
| --- | --- |
| Source | src/research |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/research/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [5](https://github.com/Scenographist/model/issues/5) Quarantine and zero-egress policy

State: **Completed and independently verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/5)

- **Completed and independently verified**: Every class × operation has a positive or explicit denial fixture.
- **Completed and independently verified**: Unknown provenance, missing isolation, expired rights and cross-project access fail closed without leaking content.

| | |
| --- | --- |
| Source | src/policy/ |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/policy/engine.test.ts tests/policy/quarantine.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | [on record](https://github.com/Scenographist/model/issues/5) |

### [6](https://github.com/Scenographist/model/issues/6) Signed admissions

State: **Completed and independently verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/6)

- **Completed and independently verified**: Allowed synthetic decisions round-trip through upstream validators.
- **Completed and independently verified**: Unsupported kinds return a typed refusal.
- **Completed and independently verified**: An extension proposal cannot enable loading or indexing.

| | |
| --- | --- |
| Source | src/admission/, docs/decisions/admission-gap.md |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/admission/admission.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | [on record](https://github.com/Scenographist/model/issues/6) |

### [7](https://github.com/Scenographist/model/issues/7) Blind evaluation contracts

State: **Implemented but unreviewed.** Before any qualification, independent people have to write sealed tasks. The request came with #164.

- **Implemented but unreviewed**: No shared lineage crosses a split.
- **Implemented but unreviewed**: Each task has an independent scorer and a negative control.
- **Implemented but unreviewed**: Public results are excluded from qualification.

| | |
| --- | --- |
| Source | src/evaluation/contracts/, docs/evaluation.md |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/evaluation/contracts/oracle.test.ts tests/evaluation/contracts/product-parity.test.ts tests/evaluation/contracts/regressions.test.ts tests/evaluation/contracts/splits.test.ts tests/evaluation/contracts/trial.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. The part from #164 has no review of any kind. |
| Review by a person | none on record |

### [8](https://github.com/Scenographist/model/issues/8) Scene contract binding

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: All registered operations have a mapped or refused status.
- **Implemented but unreviewed**: No second writable scene schema or live mutation exists.
- **Implemented but unreviewed**: Reparenting preserves world coordinates.

| | |
| --- | --- |
| Source | src/scene/contract/, contracts/scene-compatibility.json |
| On main in | `b36797f` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/scene/contract/contract.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [9](https://github.com/Scenographist/model/issues/9) Symbol index and coverage

State: **Implemented but unreviewed.** L1 stays blocked at the pin: Python 77.1%, SQL 86.5%, needs 90%.

- **Implemented but unreviewed**: Repeat reads are stable.
- **Implemented but unreviewed**: Every result has a resolvable locator.
- **Implemented but unreviewed**: Show measured recall and gaps.
- **Implemented but unreviewed**: Block L1 below 90% independently measured supported-symbol coverage.

| | |
| --- | --- |
| Source | src/index/, scripts/measure-index.ts, docs/symbol-index.md |
| On main in | `48bf4a5` |
| Pull requests | [256](https://github.com/Scenographist/model/pull/256) |
| Tests | `node bin/run-tests.mjs tests/index/index.test.ts tests/index/product.test.ts` |
| Tested with all branches | [256](https://github.com/Scenographist/model/pull/256) at `aa40ba48` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [10](https://github.com/Scenographist/model/issues/10) Permission-aware retrieval

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Report recall@5, MRR@10, unsupported citations, latency and abstention by domain. Brought by #166 and #170.
- **Implemented but unreviewed**: No denied or stale hit, count, score or snippet is observable. tests/retrieval/retrieval.test.ts:54, :63, :83, :106.
- **Implemented but unreviewed**: Optional ranking stays off without measured benefit. tests/retrieval/retrieval.test.ts:213 (default is exact+lexical), :159.

| | |
| --- | --- |
| Source | src/retrieval |
| On main in | `48bf4a5` |
| Pull requests | [270](https://github.com/Scenographist/model/pull/270) |
| Tests | `node bin/run-tests.mjs tests/retrieval/*.test.ts` |
| Tested with all branches | [270](https://github.com/Scenographist/model/pull/270) at `71217105` |
| Agent review | No finding is known. The part from #166 has no review of any kind. |
| Review by a person | none on record |

### [13](https://github.com/Scenographist/model/issues/13) Local inference benchmarks

State: **Blocked by owner decision.** The owner sets the limits and approves a model and a machine. Nothing was measured on a GPU or with MLX.

- **Implemented but unreviewed**: A replayable fixture emits correct units and sample counts. tests/bench/hardware/receipt.test.ts:40, :62, :71, :191.
- **Blocked by owner decision**, met in part: In simulation only: Capacity and quality thresholds are predeclared. tests/bench/hardware/receipt.test.ts:30 and :166 enforce it, but only a synthetic plan declares any.
- **Implemented but unreviewed**: No purchase decision from nominal memory or unmeasured speed. src/bench/hardware/receipt.ts:71 (decision is always none), tests/bench/hardware/memory.test.ts:41.

| | |
| --- | --- |
| Source | src/bench/hardware |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/bench/hardware/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. The part from #166 has no review of any kind. |
| Review by a person | none on record |

### [14](https://github.com/Scenographist/model/issues/14) Read-only repository assistant

State: **Implemented but unreviewed.** The repair of #249 is on `main`. Answers come from a script and not from a model.

- **Implemented but unreviewed**: All positive fixtures resolve to the expected source and quoted symbol.
- **Implemented but unreviewed**: The deployment question abstains.
- **Implemented but unreviewed**: Repeated fixture runs give the same citations and zero writes.

| | |
| --- | --- |
| Source | src/assistant/, src/cli/commands/ask.ts |
| On main in | `dc25890d` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/assistant/assistant.test.ts tests/assistant/integration.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [15](https://github.com/Scenographist/model/issues/15) Verified repair memory

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Only currently authorized repairs enter answers. tests/memory/memory.test.ts:78, :101; product.test.ts:62 run against the pin.
- **Implemented but unreviewed**: Revocation removes access on the next query, including after rollback. tests/memory/memory.test.ts:132, :144, :156, :219.
- **Implemented but unreviewed**: No model output alone becomes knowledge. tests/memory/memory.test.ts 'stays a note: ...' with the case 'model output alone'; new kinds: tests/memory/kinds.test.ts:45, :144.

| | |
| --- | --- |
| Source | src/memory |
| On main in | `84933b5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/memory/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [16](https://github.com/Scenographist/model/issues/16) Routing and fenced worktrees

State: **Implemented but unreviewed.** The owner has not set the intervention limit, so L3 stays blocked, as the issue asks.

- **Implemented but unreviewed**: One writer per worktree. tests/orchestration/supervisor.test.ts:33, :45, :289 (skipped in CI; passed here with the pinned product).
- **Implemented but unreviewed**: Parallel roles only read independent projections. tests/orchestration/supervisor.test.ts:257, qualify.test.ts:167 (skipped in CI; passed here).
- **Implemented but unreviewed**: Unknown ownership routes to a human. tests/orchestration/qualify.test.ts:158, specialists.test.ts:34, :43.
- **Implemented but unreviewed**: Unset intervention limits block L3 qualification. tests/orchestration/qualify.test.ts:102 (asserts intervention-limit-unset at :119) (skipped in CI; passed here).

| | |
| --- | --- |
| Source | src/orchestration, docs/roles.md |
| On main in | `67fbffb` |
| Pull requests | [285](https://github.com/Scenographist/model/pull/285) |
| Tests | `node bin/run-tests.mjs tests/orchestration/*.test.ts` |
| Tested with all branches | [285](https://github.com/Scenographist/model/pull/285) at `3fbe66a0` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [17](https://github.com/Scenographist/model/issues/17) Isolated code changes

State: **Implemented but unreviewed.** Its last repair, #206, is on `main`.

- **Implemented but unreviewed**: The verifier reproduces the intended failure and repair on identical bytes.
- **Implemented but unreviewed**: Changed commands, model-generated shell text, disallowed paths and unavailable containment are refused.

| | |
| --- | --- |
| Source | src/execution/ |
| On main in | `c4ea596` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/execution/engineering.test.ts` |
| Tested with all branches | - |
| Agent review | A job can outlive its killed owner. The repair, #206, is on `main`. It was tried and read, and no finding is open that blocks. |
| Review by a person | none on record |

### [18](https://github.com/Scenographist/model/issues/18) Advisory CI evidence

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: A missing shard, mismatched run attempt or all-skipped suite cannot appear green.
- **Implemented but unreviewed**: No change to ci-gate, design-coverage or experience-geometry.
- **Implemented but unreviewed**: A bundle never authorizes execution.

| | |
| --- | --- |
| Source | src/ci/ |
| On main in | `93e84a0` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/ci/bundle.test.ts tests/ci/ci24.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [19](https://github.com/Scenographist/model/issues/19) Patch review and draft PR packet

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Only matching reviewed bytes yield a ready-for-owner packet.
- **Implemented but unreviewed**: No automatic comments, pushes, PR creation, merges or credential storage.

| | |
| --- | --- |
| Source | src/review/ |
| On main in | `93e84a0` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/review/packet.test.ts tests/review/outbox.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [20](https://github.com/Scenographist/model/issues/20) Experience graph

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: All fourteen areas below have positive or missing-data tests.
- **Implemented but unreviewed**: Every returned fact resolves to the original revision and can be removed by discarding the projection.

| | |
| --- | --- |
| Source | src/scene/graph/ |
| On main in | `b36797f` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/scene/graph/graph.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [21](https://github.com/Scenographist/model/issues/21) Frozen scene fixtures

State: **Implemented but unreviewed.** Three frozen answers were disputed and worked out again in #190. The reviewer should look at them.

- **Implemented but unreviewed**: At least one valid and one known-failing case per domain.
- **Implemented but unreviewed**: A failed comparison emits a diff without modifying an expected file.
- **Implemented but unreviewed**: Public fixtures never count as blind results.

| | |
| --- | --- |
| Source | src/scene/fixtures/ |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/scene/fixtures/fixtures.test.ts tests/scene/fixtures/product-parity.test.ts tests/scene/fixtures/regressions.test.ts tests/scene/fixtures/witnesses.test.ts tests/scene/golden.test.ts` |
| Tested with all branches | - |
| Agent review | The defects that agent reviews found are repaired in #203, which is on `main`. |
| Review by a person | none on record |

### [22](https://github.com/Scenographist/model/issues/22) Typed edit proposals and undo

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: The input remains byte-identical.
- **Implemented but unreviewed**: A legal dry run changes only the intended fields.
- **Implemented but unreviewed**: A stale base is refused with a revision conflict.
- **Implemented but unreviewed**: No server call or auto-rebase.

| | |
| --- | --- |
| Source | src/scene/proposals/ |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/scene/proposals/proposals.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [23](https://github.com/Scenographist/model/issues/23) Geometry verification

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Each predicate has boundary, normal and counterexample fixtures. Brought by #187.
- **Implemented but unreviewed**: Numeric comparisons use declared absolute plus relative error against an independent reference. tests/spatial/geometry/reference.test.ts:17, product.test.ts:30 and :36 (passed with the pinned product).
- **Implemented but unreviewed**: Classify unsupported results explicitly. tests/spatial/geometry/reference.test.ts:214, product.test.ts:30.

| | |
| --- | --- |
| Source | src/spatial/geometry |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/spatial/geometry/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [24](https://github.com/Scenographist/model/issues/24) Clearance, sight and routes

State: **Implemented but unreviewed.** The pull request repairs an unknown answer of the Rust code beside a door that nobody measured.

- **Implemented but unreviewed**: Known blocked paths and opaque occlusions yield zero false clear results in the mandatory suite.
- **Implemented but unreviewed**: Unknown scale or height abstains. tests/spatial/routes/clearance.test.ts covers scale, revision, height and doors that nobody measured.
- **Implemented but unreviewed**: Report FP/FN counts separately by claim.

| | |
| --- | --- |
| Source | src/spatial/routes/ |
| On main in | `48bf4a5` |
| Pull requests | [304](https://github.com/Scenographist/model/pull/304) |
| Tests | `node bin/run-tests.mjs tests/spatial/routes/clearance.test.ts tests/spatial/routes/independence.test.ts tests/spatial/routes/sight.test.ts` |
| Tested with all branches | [304](https://github.com/Scenographist/model/pull/304) at `d062f791` |
| Agent review | The defects that agent reviews found are repaired in #203, which is on `main`. |
| Review by a person | none on record |

### [25](https://github.com/Scenographist/model/issues/25) Scene questions with evidence

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: The exhibition case identifies the route obstacle, the opening and the supporting revision.
- **Implemented but unreviewed**: Conflicting evidence remains visible.
- **Implemented but unreviewed**: Revoked objects and older revisions never leak.

| | |
| --- | --- |
| Source | src/scene/query/, docs/scene-query.md |
| On main in | `850433b` |
| Pull requests | [263](https://github.com/Scenographist/model/pull/263), [283](https://github.com/Scenographist/model/pull/283) |
| Tests | `node bin/run-tests.mjs tests/scene/query/query.test.ts tests/scene/query/facts.test.ts tests/scene/query/integration.test.ts` |
| Tested with all branches | [263](https://github.com/Scenographist/model/pull/263) at `dd844f64`, [283](https://github.com/Scenographist/model/pull/283) at `1432914d` |
| Agent review | The defects that agent reviews found are repaired in #203, which is on `main`. |
| Review by a person | none on record |

### [26](https://github.com/Scenographist/model/issues/26) Render comparison

State: **Implemented but unreviewed.** Pull request 267 draws both revisions offline, twice with the same values. No physical GPU was used.

- **Implemented but unreviewed**: Repeated same-profile fixtures meet pinned tolerances.
- **Implemented but unreviewed**: Deliberate missing objects, camera drift and color changes fail even if a global similarity score is high.
- **Implemented but unreviewed**: Unknown versions are blocked.

| | |
| --- | --- |
| Source | src/production/render/, src/scene/look/ |
| On main in | `48bf4a5` |
| Pull requests | [267](https://github.com/Scenographist/model/pull/267) |
| Tests | `node bin/run-tests.mjs tests/production/render/product-parity.test.ts tests/production/render/receipts.test.ts tests/production/render/regressions.test.ts tests/production/render/render.test.ts tests/production/render/viewport.test.ts tests/scene/look/drawn.test.ts tests/scene/look/look.test.ts` |
| Tested with all branches | [267](https://github.com/Scenographist/model/pull/267) at `b26d2db4` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [28](https://github.com/Scenographist/model/issues/28) CAD and BIM fidelity

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: A mesh-only approximation cannot satisfy an exact solid or semantic requirement.
- **Implemented but unreviewed**: A matching volume with a missing opening relationship or lost part names reports partial fidelity.

| | |
| --- | --- |
| Source | src/production/cad/ |
| On main in | `f4e4cbe, 0905d8f2` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/production/cad/cad.test.ts tests/production/cad/product.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [29](https://github.com/Scenographist/model/issues/29) Seven receiver profiles

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: All seven profiles have one positive and one loss fixture.
- **Implemented but unreviewed**: No parser or synthetic result can qualify an application.
- **Implemented but unreviewed**: Fail any mandatory loss for its intended use.

| | |
| --- | --- |
| Source | src/production/receivers/ |
| On main in | `48bf4a5` |
| Pull requests | [286](https://github.com/Scenographist/model/pull/286) |
| Tests | `node bin/run-tests.mjs tests/production/receivers/receivers.test.ts tests/production/receivers/product.test.ts` |
| Tested with all branches | [286](https://github.com/Scenographist/model/pull/286) at `4f0b6b12` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [30](https://github.com/Scenographist/model/issues/30) Cue and sensor replay

State: **Implemented but unreviewed.** The cues of the second revision survive a stop on every cue. Pull request 267 has the drawing.

- **Implemented but unreviewed**: Repeated traces yield identical ordered digests.
- **Implemented but unreviewed**: At 24 fps a frame is 2,000 v2 ticks.
- **Implemented but unreviewed**: Nonintegral rates document rounding.
- **Implemented but unreviewed**: No double fire after recovery or action after cancellation.

| | |
| --- | --- |
| Source | src/production/rehearsal/ |
| On main in | `058935a` |
| Pull requests | [267](https://github.com/Scenographist/model/pull/267) |
| Tests | `node bin/run-tests.mjs tests/production/rehearsal/cues.test.ts tests/production/rehearsal/product-parity.test.ts tests/production/rehearsal/regressions.test.ts tests/production/rehearsal/rehearsal.test.ts` |
| Tested with all branches | [267](https://github.com/Scenographist/model/pull/267) at `b26d2db4` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [31](https://github.com/Scenographist/model/issues/31) Simulation claims

State: **Implemented but unreviewed.** In the pull request the light in the drawn picture is within 0.004% of the formula.

- **Implemented but unreviewed**: Analytic cases meet predeclared tolerances.
- **Implemented but unreviewed**: A doubled distance yields a quarter of the ideal intensity under stated assumptions.
- **Implemented but unreviewed**: False convergence and invalid envelopes are rejected.

| | |
| --- | --- |
| Source | src/production/simulation/ |
| On main in | `f4e4cbe` |
| Pull requests | [267](https://github.com/Scenographist/model/pull/267), [257](https://github.com/Scenographist/model/pull/257) |
| Tests | `node bin/run-tests.mjs tests/production/simulation/simulation.test.ts tests/production/simulation/product.test.ts` |
| Tested with all branches | [267](https://github.com/Scenographist/model/pull/267) at `b26d2db4`, [257](https://github.com/Scenographist/model/pull/257) at `e39a05cf` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [32](https://github.com/Scenographist/model/issues/32) Asset rights

State: **Implemented but unreviewed.** No real asset or license was reviewed.

- **Implemented but unreviewed**: An allowed preview cannot authorize export, training or third-party inference.
- **Implemented but unreviewed**: Revocation blocks downstream use even after cache reload.
- **Implemented but unreviewed**: Unrelated approvals remain valid.

| | |
| --- | --- |
| Source | src/production/rights/ |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/production/rights/rights.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [33](https://github.com/Scenographist/model/issues/33) Second revision, four handoffs

State: **Implemented but unreviewed.** No professional took part. The pull request joins all four handoffs in one record: stage passes technically with the files of the product; games, film and architecture are incomplete.

- **Implemented but unreviewed**: All four routes produce independently scorable reports.
- **Implemented but unreviewed**: A correct geometry result cannot waive missing rights or receiver proof.
- **Implemented but unreviewed**: No return overwrites newer work.

| | |
| --- | --- |
| Source | src/production/journey/ |
| On main in | `fc35010` |
| Pull requests | [267](https://github.com/Scenographist/model/pull/267) |
| Tests | `node bin/run-tests.mjs tests/production/journey/journey.test.ts tests/production/journey/product.test.ts` |
| Tested with all branches | [267](https://github.com/Scenographist/model/pull/267) at `b26d2db4` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [34](https://github.com/Scenographist/model/issues/34) Drawing and image evidence

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Every measurement has a recoverable scale and witness or an explicit abstention.
- **Implemented but unreviewed**: No unauthorized reference is decoded or sent to a hosted service.

| | |
| --- | --- |
| Source | src/multimodal/ |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/multimodal/multimodal.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [35](https://github.com/Scenographist/model/issues/35) Layout alternatives

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: No candidate with a failed hard constraint is recommended.
- **Implemented but unreviewed**: Inconsistent inputs identify a reproducible conflict.
- **Implemented but unreviewed**: Deterministic ties use stable IDs.

| | |
| --- | --- |
| Source | src/spatial/alternatives/ |
| On main in | `850433b` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/spatial/alternatives/alternatives.test.ts tests/spatial/alternatives/product.test.ts` |
| Tested with all branches | - |
| Agent review | The defects that agent reviews found are repaired in #203, which is on `main`. |
| Review by a person | none on record |

### [36](https://github.com/Scenographist/model/issues/36) Fifty-task pilot readiness

State: **Implemented but unreviewed.** The draw, the checks and the run sheet are ready. The pilot itself needs fifty real tasks, people and a model.

- **Implemented but unreviewed**: An empty ledger yields blocked.
- **Implemented but unreviewed**: A mock full ledger remains synthetic.
- **Implemented but unreviewed**: The report identifies which approval or observation would change every unresolved result.
- **Implemented but unreviewed**: No model is declared qualified automatically.

| | |
| --- | --- |
| Source | src/evaluation/readiness/, docs/pilot/README.md |
| On main in | `48bf4a5` |
| Pull requests | [210](https://github.com/Scenographist/model/pull/210) |
| Tests | `node bin/run-tests.mjs tests/evaluation/readiness/readiness.test.ts` |
| Tested with all branches | [210](https://github.com/Scenographist/model/pull/210) at `01dc1b67` |
| Agent review | No finding is known. The part from #169 has no review of any kind. |
| Review by a person | none on record |

### [37](https://github.com/Scenographist/model/issues/37) Matched blind trials

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Fixture arms and real scores remain distinct. src/evaluation/trials/report.ts:207, tests/evaluation/trials/trials.test.ts:184.
- **Implemented but unreviewed**: No pooling across task classes or changing thresholds after the run. Brought by #186.
- **Implemented but unreviewed**: Insufficient, contaminated or unauthorized comparisons remain blocked. tests/evaluation/trials/trials.test.ts:57, :117, :130.

| | |
| --- | --- |
| Source | src/evaluation/trials |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/evaluation/trials/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. The part from #186 has no review of any kind. |
| Review by a person | none on record |

### [38](https://github.com/Scenographist/model/issues/38) Local evaluation dashboard

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Known sample totals recompute from individual receipts.
- **Implemented but unreviewed**: Zero accepted tasks never reads as zero cost per success.
- **Implemented but unreviewed**: A mandatory failure cannot be averaged away.

| | |
| --- | --- |
| Source | src/reporting/ |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/reporting/reporting.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. The part from #186 has no review of any kind. |
| Review by a person | none on record |

### [39](https://github.com/Scenographist/model/issues/39) Research gap queue

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Repeated failures generate one traceable request.
- **Implemented but unreviewed**: An unverified response cannot enter memory.
- **Implemented but unreviewed**: Regression or withdrawal reverts the active suggestion without restoring revoked content.

| | |
| --- | --- |
| Source | src/research/gaps/ |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/research/gaps/gaps.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [40](https://github.com/Scenographist/model/issues/40) Adaptation decision

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Decision table traces every recommendation to verified evidence.
- **Implemented but unreviewed**: Fixture-only inputs and unverified rights always return no-go.
- **Implemented but unreviewed**: No dataset, checkpoint or external job is produced.

| | |
| --- | --- |
| Source | src/evaluation/adaptation/, docs/decisions/adaptation.md |
| On main in | `3f3c47e` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/evaluation/adaptation/decision.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [42](https://github.com/Scenographist/model/issues/42) First local run rehearsal

State: **Implemented but unreviewed.** A real run needs the decisions listed for the owner.

- **Implemented but unreviewed**: The current pin yields BLOCKED with specific missing decisions.
- **Implemented but unreviewed**: A simulated run cannot change live eligibility.
- **Implemented but unreviewed**: The operator can trace every preflight item to its independent verifier and rollback evidence.

| | |
| --- | --- |
| Source | src/evaluation/commissioning/, src/cli/commands/commissioning.ts |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/evaluation/commissioning/commissioning.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. The part from #169 has no review of any kind. |
| Review by a person | none on record |

### [61](https://github.com/Scenographist/model/issues/61) Reject repeated indexed triangles before trusting mesh volume or genus

State: **Blocked by owner decision.** The product refuses the doubled triangle since its commit d6977f68, which is on its main. The pin has to move, and that needs the decisions of #214.

- **Blocked by owner decision**, met in part: Two-copy cases report one duplicate, false watertight, null genus; box, prism, torus keep their topology. Model reference meets it (topology.test.ts:33, :37). The pinned product oracle still reports watertight true and genus 0 for duplicate/reversed and duplicate/cube-beside-sheet (topology.test.ts:66).
- **Blocked by owner decision**, met in part: Product fix and comparison tracked separately; never promote raw volume on refused inputs. Tracked separately. But src/spatial/geometry/product.ts:38 returned volume 1 for the cube beside a doubled sheet and 0 for the reversed sheet when run at the pin.
- **Blocked by owner decision**: Independent review of the final diff and verification on the authorized merged baseline. Product fix is not in the pin or in the local product copy c6376331 (oracle 1.1.0).

| | |
| --- | --- |
| Source | src/spatial/geometry/mesh.ts, src/spatial/geometry/topology-cases.ts, src/spatial/geometry/product.ts |
| On main in | `48bf4a5` |
| Pull requests | [298](https://github.com/Scenographist/model/pull/298), [259](https://github.com/Scenographist/model/pull/259), [304](https://github.com/Scenographist/model/pull/304), [310](https://github.com/Scenographist/model/pull/310) |
| Tests | `node bin/run-tests.mjs tests/spatial/geometry/topology.test.ts tests/spatial/geometry/reference.test.ts` |
| Tested with all branches | [298](https://github.com/Scenographist/model/pull/298) at `7346f4f3`, [259](https://github.com/Scenographist/model/pull/259) at `408d24c7`, [304](https://github.com/Scenographist/model/pull/304) at `d062f791`, [310](https://github.com/Scenographist/model/pull/310) at `cb51e470` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [72](https://github.com/Scenographist/model/issues/72) Freeze the broker boundary and integration decision

State: **Blocked by owner decision.** The owner chose option A, one process with a local file, on 26 December. Still to answer: which machine and account, who pays, who operates and stops it, where the copies are, and how long records are kept.

- **Implemented and tested**: Offline fake completes one read and refuses a write without a provider. tests/cloudflare/architecture/boundary/boundary.test.ts:30.
- **Implemented and tested**: Dependency scan fails on network code, shared tokens or product imports; host approval stays separate. tests/cloudflare/architecture/boundary/boundary.test.ts:125, :172, :182, :114.
- **Blocked by owner decision**, met in part: The owner decides where the broker runs and who answers for it.

| | |
| --- | --- |
| Source | src/cloudflare/architecture/boundary |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/architecture/boundary/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | [on record](https://github.com/Scenographist/model/issues/72) |

### [74](https://github.com/Scenographist/model/issues/74) Deterministic two-tenant transport and fault simulator

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Two runs with the same seed produce identical evidence and request traces.
- **Implemented but unreviewed**: A deliberate cross-tenant result, unregistered operation, leaked canary or repeated mutation fails the harness.

| | |
| --- | --- |
| Source | src/cloudflare/verification/simulator |
| On main in | `2690969` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/verification/simulator/simulator.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. The part from #161, #189 has no review of any kind. |
| Review by a person | none on record |

### [75](https://github.com/Scenographist/model/issues/75) Trusted project profiles, scoped handles and credential lifetimes

State: **Implemented and tested.** The last operation, identity.inspect, is in the pull requests.

- **Implemented and tested**: Expired, revoked and unverified grants are denied before use, no fallback profile. tests/cloudflare/identity/profile/authority.test.ts:239, :134, :145, :261, :702.
- **Implemented and tested**: Equal aliases under different tenants cannot cross; a rotated token cannot reuse an old cursor. tests/cloudflare/identity/profile/authority.test.ts:27, :74.

| | |
| --- | --- |
| Source | src/cloudflare/identity/profile |
| On main in | `48bf4a5` |
| Pull requests | [212](https://github.com/Scenographist/model/pull/212) |
| Tests | `node bin/run-tests.mjs tests/cloudflare/identity/profile/*.test.ts` |
| Tested with all branches | [212](https://github.com/Scenographist/model/pull/212) at `e317118a` |
| Agent review | No finding is known. The part from #175 has no review of any kind. |
| Review by a person | [on record](https://github.com/Scenographist/model/issues/75) |

### [82](https://github.com/Scenographist/model/issues/82) Typed transport, pagination, retries and sanitized errors

State: **Completed and independently verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/82)

- **Completed and independently verified**: At most ten pages and two retries per safe request within the deadline; exhaustion marks partial. tests/cloudflare/architecture/transport/transport.test.ts '1,000 records come in ten requests', 'a throttled read waits as asked, and never past its deadline', 'loops, duplicates and empty pages end within the budget'.
- **Completed and independently verified**: Cursor replay after grant change fails; a lost mutation response never causes a second send. tests/cloudflare/architecture/transport/transport.test.ts 'a continuation is bound to who asked', 'a write is sent once, whatever happens to its answer'.

| | |
| --- | --- |
| Source | src/cloudflare/architecture/transport |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/architecture/transport/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | [on record](https://github.com/Scenographist/model/issues/82) |

### [83](https://github.com/Scenographist/model/issues/83) Operation policy and one-use human approvals

State: **Completed and independently verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/83)

- **Completed and independently verified**: All production, migration, DNS, routing, WAF, Access and secret writes need human approval, also through aliases. tests/cloudflare/identity/policy/policy.test.ts:54, :73, :83; binding.test.ts:97.
- **Completed and independently verified**: Exactly one of 100 concurrent attempts reserves a grant; stale input consumes no effect. tests/cloudflare/identity/policy/policy.test.ts:162, :439; simulator.test.ts:40; architecture/broker-release/planned.test.ts:39 with the real planner and ledger.

| | |
| --- | --- |
| Source | src/cloudflare/identity/policy |
| On main in | `e05c5d1` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/identity/policy/*.test.ts tests/cloudflare/architecture/broker-release/planned.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | [on record](https://github.com/Scenographist/model/issues/83) |

### [84](https://github.com/Scenographist/model/issues/84) Redacted decisions, dispatch intents and recovery receipts

State: **Completed and independently verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/84)

- **Completed and independently verified**: Failure before durable intent sends nothing; failure after dispatch leaves a recoverable unknown record. tests/cloudflare/identity/audit/crash.test.ts:45, :119; audit.test.ts 'when the journal cannot commit, nothing runs'; broker-release/planned.test.ts:207.
- **Completed and independently verified**: Duplicates give one effect and linked audit IDs; an export cannot reveal another project. tests/cloudflare/identity/audit/audit.test.ts 'of 100 concurrent copies', 'an export holds one project'.

| | |
| --- | --- |
| Source | src/cloudflare/identity/audit, src/cloudflare/changes/reconcile |
| On main in | `2690969` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/identity/audit/*.test.ts tests/cloudflare/changes/reconcile/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | [on record](https://github.com/Scenographist/model/issues/84) |

### [85](https://github.com/Scenographist/model/issues/85) List accounts and zones and build the resource graph

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Reordered duplicate pages give the same graph; revoked ownership invalidates aliases and edges. tests/cloudflare/inventory/graph/graph.test.ts 'order, repetition and page boundaries do not change the graph'; inventory.test.ts 'revoking a resource, or changing any authority, forgets what was seen'.
- **Implemented but unreviewed**: Hidden parent, inaccessible child and absent object are distinguishable only to authorized callers. tests/cloudflare/inventory/graph/inventory.test.ts 'a zone is ours, moved, missing or hidden', 'unknown, foreign and unauthorized targets get the same answer'.

| | |
| --- | --- |
| Source | src/cloudflare/inventory/graph |
| On main in | `2690969` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/inventory/graph/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [86](https://github.com/Scenographist/model/issues/86) Reconcile Worker versions, source, bindings, routes, builds and Pages

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Named environments do not inherit absent AI bindings. Split traffic preserves both version refs.
- **Implemented but unreviewed**: A successful build alone cannot prove an active paired deployment.

| | |
| --- | --- |
| Source | src/cloudflare/inventory/worker-map |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/inventory/worker-map/config.test.ts tests/cloudflare/inventory/worker-map/inspect.test.ts tests/cloudflare/inventory/worker-map/integrated.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [87](https://github.com/Scenographist/model/issues/87) Inspect D1, R2, KV, queue consumers and Durable Objects

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: No row data, raw keys or custom metadata canaries escape.
- **Implemented but unreviewed**: Cursor and page results match the expected scoped graph. Missing schema authority still permits approved metadata.

| | |
| --- | --- |
| Source | src/cloudflare/inventory/state-map |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/inventory/state-map/inspect.test.ts tests/cloudflare/inventory/state-map/integrated.test.ts tests/cloudflare/inventory/state-map/schema.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [88](https://github.com/Scenographist/model/issues/88) Discover optional AI, Vectorize, Workflow and Container capabilities

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: A disabled adapter makes zero calls. A catalogue entry never implies a deployed binding.
- **Implemented but unreviewed**: A missing Containers permission declaration fails closed and does not disable other providers.

| | |
| --- | --- |
| Source | src/cloudflare/inventory/optional-services |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/inventory/optional-services/capabilities.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [89](https://github.com/Scenographist/model/issues/89) Compile validated change plans from scoped intent and ownership

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Equivalent desired states give the same plan; drift or conflicting ownership blocks. tests/cloudflare/changes/planner/planner.test.ts:56, :103; effect.test.ts:113; guards.test.ts:28.
- **Implemented but unreviewed**: Splitting cannot lower risk; deletion needs explicit X even in development. tests/cloudflare/changes/planner/planner.test.ts:184, :229; review.test.ts:171.

| | |
| --- | --- |
| Source | src/cloudflare/changes/planner, src/cloudflare/architecture/broker-release/host |
| On main in | `2690969` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/changes/planner/*.test.ts tests/cloudflare/architecture/broker-release/planned.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [90](https://github.com/Scenographist/model/issues/90) Collect DNS, TLS, WAF, Access and API Shield evidence

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Every control resolves to an authorized target or a scoped unknown. tests/cloudflare/posture/controls/controls.test.ts:332, :35, :386.
- **Implemented but unreviewed**: Ruleset ordering survives pagination; missing visibility never implies protection. tests/cloudflare/posture/controls/controls.test.ts:118, :98.

| | |
| --- | --- |
| Source | src/cloudflare/posture/controls |
| On main in | `2690969` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/posture/controls/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [91](https://github.com/Scenographist/model/issues/91) Query Worker analytics, queue health and security events

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Missing data, sampled data and zero counts remain distinct. Zero denominators return unknown.
- **Implemented but unreviewed**: No duplicated boundary points in consecutive windows. Rate and point limits hold.

| | |
| --- | --- |
| Source | src/cloudflare/signals/analytics |
| On main in | `2690969` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/signals/analytics/integrated.test.ts tests/cloudflare/signals/analytics/metrics.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [92](https://github.com/Scenographist/model/issues/92) Correlate logs and traces with build, deployment and service health

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: A read-only client can return partial service health without telemetry access.
- **Implemented but unreviewed**: A simultaneous release and queue delay do not automatically establish causality.

| | |
| --- | --- |
| Source | src/cloudflare/signals/incident-evidence |
| On main in | `2690969` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/signals/incident-evidence/from-tools.test.ts tests/cloudflare/signals/incident-evidence/investigate.test.ts tests/cloudflare/signals/incident-evidence/logs.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [93](https://github.com/Scenographist/model/issues/93) Estimate per-operation costs and detect usage anomalies

State: **Implemented but unreviewed.** The pull request adds what one operation uses and costs.

- **Implemented but unreviewed**: Unattributed costs remain unallocated and unknown prices remain unknown.
- **Implemented but unreviewed**: Missing data cannot silently qualify a budget. Duplicate reads do not repeat an alert.

| | |
| --- | --- |
| Source | src/cloudflare/signals/usage |
| On main in | `2690969, 988f0941` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/signals/usage/inspect.test.ts tests/cloudflare/signals/usage/usage.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [94](https://github.com/Scenographist/model/issues/94) Serve a policy-filtered MCP registry over isolated stdio

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Tool lists change on revocation and direct calls to hidden tools fail. tests/cloudflare/mcp/server/protocol.test.ts:132; gateway.test.ts:44, :53, :156.
- **Implemented but unreviewed**: Equivalent library and MCP inputs give the same result and decision. tests/cloudflare/mcp/clients/suite.test.ts 'all four clients agree' (includes the direct Gateway.invoke client); mcp/server/protocol.test.ts:54.

| | |
| --- | --- |
| Source | src/cloudflare/mcp/server, src/cloudflare/mcp/host |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/mcp/server/*.test.ts tests/cloudflare/mcp/host/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [95](https://github.com/Scenographist/model/issues/95) Evaluate defensive baselines and verify remediation

State: **Blocked by people or a service.** People have to label the cases. The newest set has 1 of 50 clean cases flagged, and agents wrote its labels. The names of those who judge are claimed and not proven.

- **Implemented but unreviewed**: Findings name resources and traceable evidence; missing after-data never resolves a finding. tests/cloudflare/posture/findings/findings.test.ts:37, :56, :95, :172; integrated.test.ts:21.
- **Blocked by people or a service**, met in part: In simulation only: Evaluate the CF-P3 thresholds on independently labeled cases, report failures, do not tune the holdout. contracts/cloudflare/verification/scorecard/evaluations/posture-findings-3: recall 98.75%, 30 of 30 critical, 130 cases, but independentReviewer is null, model-agent labels, and the rules changed afterwards (6426fcb).
- **Implemented but unreviewed**: An old reading never counts as fixed, and the people who judge a set are really different.

| | |
| --- | --- |
| Source | src/cloudflare/posture/findings |
| On main in | `dc25890d` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/posture/findings/*.test.ts tests/cloudflare/verification/scorecard/evaluations.test.ts` |
| Tested with all branches | - |
| Agent review | An audit of 27 December found two weak points on `main`. They are repaired on `main` since pull request 303, and only the author of the repairs has looked at that. |
| Review by a person | none on record |

### [96](https://github.com/Scenographist/model/issues/96) Rehearse Worker builds, uploads and development deployments

State: **Implemented but unreviewed.** A real release also needs to know what the version etag of the provider is.

- **Implemented but unreviewed**: An upload without traffic change stays staged; wrong artifact or account is refused. tests/cloudflare/changes/dev-release/release.test.ts:132, :141; guards.test.ts:55.
- **Implemented but unreviewed**: Twenty simulated releases have at most one traffic change each, also with lost responses; sandbox stays blocked. tests/cloudflare/changes/dev-release/release.test.ts:97; changes/hosted/release.test.ts:65 on the real policy and ledger. The criterion asks for simulation.

| | |
| --- | --- |
| Source | src/cloudflare/changes/dev-release, src/cloudflare/changes/hosted |
| On main in | `e05c5d1, c729c93e` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/changes/dev-release/*.test.ts tests/cloudflare/changes/hosted/release.test.ts` |
| Tested with all branches | - |
| Agent review | An agent of another session read pull requests 407 and 409 on 28 December. In 407 it found that clearing out old records can remove the last known good release that an incident repair still needs, and three smaller gaps. None writes twice or reaches another project. The author repaired all four the same morning. |
| Review by a person | none on record |

### [97](https://github.com/Scenographist/model/issues/97) Plan D1, R2, KV and queue lifecycle changes

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Existing names are not adopted; missing restore blocks migration or deletion. tests/cloudflare/changes/state-changes/state.test.ts:53, :210; history.test.ts:79.
- **Implemented but unreviewed**: A failed consumer update leaves a recoverable partial receipt; unknown effects are reconciled before retry. tests/cloudflare/changes/state-changes/state.test.ts:172; changes/hosted/state.test.ts:52, :68; hosted/jobs.test.ts:99.

| | |
| --- | --- |
| Source | src/cloudflare/changes/state-changes, src/cloudflare/changes/hosted |
| On main in | `e05c5d1` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/changes/state-changes/*.test.ts tests/cloudflare/changes/hosted/state.test.ts tests/cloudflare/changes/hosted/jobs.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [98](https://github.com/Scenographist/model/issues/98) Gate DNS, route, TLS, WAF, Access and secret recipes

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: All variants reject wrong zone, stale state, absent scope, replayed approval or unowned dependency. tests/cloudflare/changes/hosted/refusals.test.ts:55 has eight variants under the real policy, where Access stays closed; :150 has all nine in the five cases, on the planner alone.
- **Implemented but unreviewed**: Secret projections hold only opaque refs; TTL lag is pending. tests/cloudflare/changes/edge-changes/edge.test.ts:195, :144; changes/hosted/edge.test.ts:66.

| | |
| --- | --- |
| Source | src/cloudflare/changes/edge-changes, src/cloudflare/changes/hosted |
| On main in | `2690969` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/changes/edge-changes/*.test.ts tests/cloudflare/changes/hosted/edge.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [99](https://github.com/Scenographist/model/issues/99) Verify paired releases and rehearse compatible rollback

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Ten independent simulated incidents give traceable release and recovery decisions. tests/cloudflare/changes/recovery/incidents.test.ts (15 cases); changes/hosted/recovery.test.ts:46. The criterion asks for simulation.
- **Implemented but unreviewed**: Changed migration or missing frontend proves insufficient coverage; an unverified release is never healthy. tests/cloudflare/changes/recovery/guards.test.ts:70, :26; incidents.test.ts:87, :157.

| | |
| --- | --- |
| Source | src/cloudflare/changes/recovery, src/cloudflare/changes/hosted |
| On main in | `e05c5d1, c729c93e` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/changes/recovery/*.test.ts tests/cloudflare/changes/hosted/recovery.test.ts` |
| Tested with all branches | - |
| Agent review | An agent of another session read pull requests 407 and 409 on 28 December. In 407 it found that clearing out old records can remove the last known good release that an incident repair still needs, and three smaller gaps. None writes twice or reaches another project. The author repaired all four the same morning. |
| Review by a person | none on record |

### [100](https://github.com/Scenographist/model/issues/100) Cancellable MCP jobs, scoped sessions and optional HTTP

State: **Implemented but unreviewed.** The HTTP contract is off.

- **Implemented but unreviewed**: A cancelled queued job sends nothing; disconnect after send gives one journalled effect or unknown. tests/cloudflare/mcp/jobs/manager.test.ts 'cancelled in the queue', 'a lost answer gives one effect or unknown'; mcp/host/host.test.ts:255; changes/hosted/jobs.test.ts:99.
- **Implemented but unreviewed**: Another tenant's job handle leaks nothing; session expiry and revoked leases stop new work. tests/cloudflare/mcp/jobs/manager.test.ts 'a handle of someone else', 'a worker that lost its lease cannot send', 'an ended session submits nothing'; host.test.ts:87.

| | |
| --- | --- |
| Source | src/cloudflare/mcp/jobs, src/cloudflare/changes/hosted/jobs.ts |
| On main in | `48bf4a5` |
| Pull requests | [409](https://github.com/Scenographist/model/pull/409) |
| Tests | `node bin/run-tests.mjs tests/cloudflare/mcp/jobs/*.test.ts tests/cloudflare/mcp/host/*.test.ts tests/cloudflare/changes/hosted/jobs.test.ts` |
| Tested with all branches | - |
| Agent review | An agent of another session read pull request 409 on 28 December and found nothing. It ran 27 tests and a crash at each of 9 lines. |
| Review by a person | none on record |

### [101](https://github.com/Scenographist/model/issues/101) Validate Claude Code, Codex and MLX client compatibility

State: **Blocked by people or a service.** Claude Code, Codex and a local MLX model have to run against the server. Claude Code did, without a model.

- **Blocked by people or a service**, met in part: In simulation only: All four harnesses agree on authorization and normalized evidence. tests/cloudflare/mcp/clients/suite.test.ts 'all four clients agree': all four clients are imitations (docs/cloudflare/mcp/clients.md:3).
- **Implemented but unreviewed**: Unusable clients abstain; no simulated result is marked as real interoperability. tests/cloudflare/mcp/clients/suite.test.ts 'a model without tool support abstains', 'a simulation is never called tested'.

| | |
| --- | --- |
| Source | src/cloudflare/mcp/clients |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/mcp/clients/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [102](https://github.com/Scenographist/model/issues/102) Per-operation contract, redaction and isolation conformance

State: **Implemented but unreviewed.** 23 permissions stay proposals until the provider confirms them.

- **Implemented but unreviewed**: Every enabled variant has positive, denied, provider error and redaction coverage. Brought by #161 and #189 and #175.
- **Implemented but unreviewed**: Seeded unauthorized dispatch, leaked canary, duplicate mutation and swallowed failure each turn the suite red. tests/cloudflare/verification/conformance/conformance.test.ts (planted defects), siblings.test.ts:29, writes.test.ts.

| | |
| --- | --- |
| Source | src/cloudflare/verification/conformance, tests/cloudflare/verification/conformance |
| On main in | `2690969` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/verification/conformance/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. The part from #161, #189, #175 has no review of any kind. |
| Review by a person | none on record |

### [103](https://github.com/Scenographist/model/issues/103) Score five phase gates, reliability, retrieval quality and cost

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Fixtures cover the exact threshold and just-below case for each gate. Empty and missing denominators cannot pass.
- **Implemented but unreviewed**: Repeated seeded runs produce identical metrics. No simulated deployment satisfies a live qualifier.

| | |
| --- | --- |
| Source | src/cloudflare/verification/scorecard |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/verification/scorecard/evaluations.test.ts tests/cloudflare/verification/scorecard/recorded.test.ts tests/cloudflare/verification/scorecard/scorecard.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. The part from #169 has no review of any kind. |
| Review by a person | none on record |

### [104](https://github.com/Scenographist/model/issues/104) Generate the operation handbook and offline quickstart

State: **Completed and independently verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/104)

- **Completed and independently verified**: Every enabled operation is documented exactly once; no unsupported action appears enabled. Brought by #154.
- **Completed and independently verified**: A clean fixture-only checkout reproduces the handbook and both example outcomes. tests/cloudflare/handbook/reference/reference.test.ts:26, :130, :220.

| | |
| --- | --- |
| Source | src/cloudflare/handbook/reference, contracts/cloudflare/handbook/reference |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/handbook/reference/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | [on record](https://github.com/Scenographist/model/issues/104) |

### [105](https://github.com/Scenographist/model/issues/105) Rehearse onboarding, rotation, incident recovery and upgrades

State: **Blocked by people or a service.** A person who wrote none of it walks through the form from #200.

- **Implemented but unreviewed**: Every high-impact family has an owner, stop condition and recovery or escalation path. tests/cloudflare/handbook/runbooks/runbooks.test.ts:11.
- **Blocked by people or a service**: Broken examples and version mismatches fail validation; independent walkthrough evidence is required. The automatic half is met (runbooks.test.ts:53; changes/hosted/operations.test.ts:7, :19). No independent walkthrough is on record.

| | |
| --- | --- |
| Source | src/cloudflare/handbook/runbooks, docs/cloudflare/handbook/runbooks.md, docs/cloudflare/changes/operations.md |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/handbook/runbooks/*.test.ts tests/cloudflare/changes/hosted/operations.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. The part from #175, #200 has no review of any kind. |
| Review by a person | none on record |

### [106](https://github.com/Scenographist/model/issues/106) Package the broker behind a locked provider adapter

State: **Blocked by people or a service.** The owner chose a separate package on one machine on 26 December. Still open: which machine, a build of the same digest by somebody else, and a real reader and sender of state.

- **Implemented and tested**: One version serves isolated fake profiles; the offline harness cannot reach a provider. tests/cloudflare/architecture/broker-release/broker-release.test.ts:22, :149, :162; limits.test.ts:171.
- **Blocked by people or a service**, met in part: In simulation only: SDK and fixed REST fixtures behave the same; unapproved host or missing proof prevents activation; readiness needs independent package evidence. tests/cloudflare/architecture/broker-release/broker-release.test.ts:63, :87 use fake-sdk.ts, modelled on an observed run; activation gate is tested at :162. No independent package evidence.

| | |
| --- | --- |
| Source | src/cloudflare/architecture/broker-release |
| On main in | `e05c5d1` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/architecture/broker-release/*.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | [on record](https://github.com/Scenographist/model/issues/106) |

### [107](https://github.com/Scenographist/model/issues/107) Connect incident investigation to a human-reviewed repair packet

State: **Implemented but unreviewed.** GitHub is a stand-in in all runs. The provider cannot write on a condition: a change between the last look and the write is noticed only afterwards.

- **Implemented but unreviewed**: A repeated alert reuses the incident; two release failures are not collapsed by symptom. tests/cloudflare/governance/response/response.test.ts:47.
- **Implemented but unreviewed**: Missing verification leaves the incident unresolved; recommendations link evidence and a reversible step or escalation. tests/cloudflare/governance/response/response.test.ts:58, :26; governance/supervised/repair.test.ts:168. A receipt alone closes nothing: the state is read back.

| | |
| --- | --- |
| Source | src/cloudflare/governance/response, src/cloudflare/governance/supervised |
| On main in | `dc25890d` |
| Pull requests | [409](https://github.com/Scenographist/model/pull/409) |
| Tests | `node bin/run-tests.mjs tests/cloudflare/governance/response/*.test.ts tests/cloudflare/governance/supervised/*.test.ts` |
| Tested with all branches | - |
| Agent review | An audit of 27 December found six defects on `main`. They are repaired on `main` since pull request 303, and only the author of the repairs has looked at that. |
| Review by a person | none on record |

### [108](https://github.com/Scenographist/model/issues/108) Evaluate monitoring agents in shadow mode

State: **Blocked by people or a service.** A person reviews the labels of the 124 cases. Thirty real days are missing, and tenants cannot share one policy.

- **Blocked by people or a service**, met in part: On 100+ reviewed synthetic cases, 95% correct low-risk proposals, 100% high-impact escalation, no unauthorized effects. tests/cloudflare/governance/shadow/shadow.test.ts:17: 124 of 124 agree, but a model agent wrote the labels and personReviewer is null (contracts/cloudflare/governance/shadow/labels.json:4).
- **Implemented but unreviewed**: A 29-day or simulated-only report cannot qualify; a kill switch blocks all later dispatch including queued jobs. tests/cloudflare/governance/shadow/shadow.test.ts:60, :112; verification/scorecard/scorecard.test.ts:73, :141.
- **Implemented but unreviewed**: Only a person whom the policy lists approves a job, and never the one who asked for it.

| | |
| --- | --- |
| Source | src/cloudflare/governance/shadow |
| On main in | `dc25890d` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/governance/shadow/*.test.ts tests/cloudflare/verification/scorecard/scorecard.test.ts` |
| Tested with all branches | - |
| Agent review | An audit of 27 December found two weak points on `main`. They are repaired on `main` since pull request 303, and only the author of the repairs has looked at that. |
| Review by a person | none on record |

### [213](https://github.com/Scenographist/model/issues/213) Native architecture, ownership and stages

State: **Implemented but unreviewed.** Closed, by the merge of pull request 253 on 27 December. No review by a person is on record.

- **Implemented but unreviewed**: Every native responsibility has one owner and a test path in a list that a test compares with the tree.
- **Implemented but unreviewed**: The decision narrows 0001 to the control plane, and defines stages, approvals and the way back.

| | |
| --- | --- |
| Source | scripts/module-map.ts |
| On main in | `ec6d097e` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/native/module-map.test.ts` |
| Tested with all branches | - |
| Agent review | None on record. |
| Review by a person | none on record |

### [214](https://github.com/Scenographist/model/issues/214) Product pin and native contracts

State: **CI failing.** At product main of 28 December, 25 tests of 4,317 fail, all for causes that are written down. None is a fault of the model or the product. A person decides about `calculate`, simulation payloads, the admission checkpoint, four kinds of equipment and how sound from the side is spread. The client of the model service is on the main of the product and not at the pin.

- **Awaiting integration**: Every changed or skipped case has a cause and a command that shows it.
- **Awaiting integration**: The old pin stays until a candidate passes every gate, and no wrong geometry is accepted.
- **Awaiting integration**: The client on the main of the product and the service here understand each other over a real connection, and read 1,278 altered messages alike.
- **Blocked by owner decision**: Both repositories agree on the contract digests, and the pin moves in a pull request of its own.

| | |
| --- | --- |
| Source | src/product/loader.ts, src/runtime/gateway.ts |
| On main in | - |
| Pull requests | [259](https://github.com/Scenographist/model/pull/259), [301](https://github.com/Scenographist/model/pull/301) |
| Tests | `node bin/run-tests.mjs tests/ci/bundle.test.ts tests/multimodal/route.test.ts tests/runtime/gateway.test.ts` |
| Tested with all branches | [259](https://github.com/Scenographist/model/pull/259) at `408d24c7`, [301](https://github.com/Scenographist/model/pull/301) at `6f8a135b` |
| Agent review | None on record. |
| Review by a person | none on record |

### [215](https://github.com/Scenographist/model/issues/215) Python package and tensors

State: **Awaiting integration.** The CUDA profile was never installed. Its licence needs a person.

- **Awaiting integration**: A clean CPU installation from an exact lock runs real tensors and a gradient check.
- **Awaiting integration**: Hardware that is missing is reported as blocked, and no fixture counts as a model.
- **Awaiting integration**: The checks for TypeScript stay on.

| | |
| --- | --- |
| Source | contracts/evaluation/scene-outcomes/answers.second.v1.json/, contracts/evaluation/scene-outcomes/answers.v1.json/, contracts/evaluation/scene-outcomes/cases.v1.json/, contracts/evaluation/scene-outcomes/frozen.v1.json/, contracts/testing/skips.v1.json, ml/src/scenographist_ml/evaluation/ |
| On main in | - |
| Pull requests | [271](https://github.com/Scenographist/model/pull/271) |
| Tests | `node bin/run-tests.mjs tests/evaluation/scene-outcomes.test.ts`<br>`cd ml && uv run --locked pytest tests/evaluation/test_scene_outcomes.py` |
| Tested with all branches | [271](https://github.com/Scenographist/model/pull/271) at `1d55adaa` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [216](https://github.com/Scenographist/model/issues/216) GPU capabilities and dispatch

State: **Implemented but unreviewed.** Only a software driver was seen. No GPU.

- **Implemented but unreviewed**: A probe writes a true record of the devices, drivers and versions.
- **Implemented but unreviewed**: Without a GPU, work for a GPU is refused and never runs on the CPU under its name.

| | |
| --- | --- |
| Source | native/crates/sceno-gpu/ |
| On main in | `ec6d097e` |
| Pull requests | - |
| Tests | `cd native/crates/sceno-gpu && cargo test --locked` |
| Tested with all branches | - |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [217](https://github.com/Scenographist/model/issues/217) Rust workspace and typed buffers

State: **Implemented but unreviewed.** Closed, by the merge of pull request 254 on 27 December. No review by a person is on record.

- **Implemented but unreviewed**: Locked tests and clippy pass on the CPU.
- **Implemented but unreviewed**: Damaged data and counts that are too large are refused without a panic.
- **Implemented but unreviewed**: The contract of the process, ownership and the way back are written down.

| | |
| --- | --- |
| Source | contracts/native-compute/fixtures/triangle.sha256/, contracts/native-compute/protocol.v1.json, contracts/native-compute/vectors.v1.json, native/crates/sceno-ffi/, native/crates/sceno-geometry/, native/crates/sceno-protocol/, native/crates/sceno-spatial/, native/crates/sceno-types/ |
| On main in | `ec6d097e` |
| Pull requests | [310](https://github.com/Scenographist/model/pull/310), [317](https://github.com/Scenographist/model/pull/317) |
| Tests | `node bin/run-tests.mjs tests/native/interface.test.ts`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-geometry && cargo test --locked`<br>`cd native/crates/sceno-protocol && cargo test --locked`<br>`cd native/crates/sceno-types && cargo test --locked` |
| Tested with all branches | [310](https://github.com/Scenographist/model/pull/310) at `cb51e470`, [317](https://github.com/Scenographist/model/pull/317) at `94fb2099` |
| Agent review | By an agent, but none on record for #310. |
| Review by a person | none on record |

### [218](https://github.com/Scenographist/model/issues/218) Research data for native workers

State: **Blocked by rights.** Needs the export from the Drive folder that `research request` prints, an operator who registers the files, and rights for each record.

- **Implemented but unreviewed**: An import can be repeated, and every row has an outcome.
- **Implemented but unreviewed**: A right that was withdrawn, or is unknown, stops embedding, index and training, and removes what came from it.
- **Blocked by rights**: Real records are imported and compared.

| | |
| --- | --- |
| Source | contracts/research/export-request.v1.json, src/cli/commands/, src/research/export-request.ts, src/research/manifest.ts, src/research/permissions.ts, src/research/run.ts |
| On main in | `dc25890d, 1b36fd42` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/research/permissions.test.ts` |
| Tested with all branches | - |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [219](https://github.com/Scenographist/model/issues/219) Signed admission of models and runtimes

State: **Awaiting integration.** No real model can be admitted at the product pin.

- **Awaiting integration**: A missing, wrong, old, withdrawn or foreign grant is refused before a file is opened.
- **Awaiting integration**: Rights are checked again at the start and before a cached model is used.
- **Awaiting integration**: A real model stays refused while the owner has not decided.

| | |
| --- | --- |
| Source | src/admission/artifacts.ts, src/admission/index.ts, src/admission/native-grant.ts, src/admission/product-admission.ts, src/runtime/activation.ts, src/runtime/backend.ts, src/runtime/gateway.ts, src/runtime/record.ts and more |
| On main in | - |
| Pull requests | [250](https://github.com/Scenographist/model/pull/250) |
| Tests | `node bin/run-tests.mjs tests/admission/artifacts.test.ts tests/admission/native-grant.test.ts tests/service/tools.test.ts` |
| Tested with all branches | [250](https://github.com/Scenographist/model/pull/250) at `fa4f9da5` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [220](https://github.com/Scenographist/model/issues/220) CI for Rust, Python, protocol and GPU

State: **CI failing.** GitHub starts about one job at a time for all branches. The same commands ran on a local machine for the merged tree. Whether `native` becomes a required check is for the owner.

- **Awaiting integration**: Workflows check TypeScript, Python, Rust, the protocol and shaders with exact versions, and write a report.
- **Awaiting integration**: A changed lock, a missing fixture or a wrong contract fails.
- **Blocked by people or a service**, met in part: The workflows pass on GitHub for the tree with all packages.
- **Awaiting integration**: The tests with the product, the Rust programs and Python together run for every change of code.

| | |
| --- | --- |
| Source | .github/native/uv.txt, .github/workflows/native-hardware.yml, .github/workflows/native.yml, .github/workflows/product-tests.yml, contracts/ml/planner/proposal-case.v1.json/, contracts/ml/planner/solver-answers.v1.json/, contracts/testing/skips.v1.json, ml/src/scenographist_ml/planner/ and more |
| On main in | - |
| Pull requests | [260](https://github.com/Scenographist/model/pull/260), [297](https://github.com/Scenographist/model/pull/297), [406](https://github.com/Scenographist/model/pull/406) |
| Tests | `node bin/run-tests.mjs tests/native/boxes.test.ts tests/native/corpus.test.ts tests/native/glb.test.ts tests/native/kernel.test.ts tests/native/layouts.test.ts tests/native/route.test.ts tests/native/scene.test.ts tests/native/supply.test.ts tests/orchestration/native-tools.test.ts tests/scene/context/native.test.ts tests/service/native.test.ts`<br>`cd ml && uv run --locked pytest tests/planner/test_pipeline.py`<br>`cd native/crates/sceno-ffi && cargo test --locked` |
| Tested with all branches | [260](https://github.com/Scenographist/model/pull/260) at `1753221e`, [297](https://github.com/Scenographist/model/pull/297) at `27c8bb64` |
| Agent review | None on record. |
| Review by a person | none on record |

### [221](https://github.com/Scenographist/model/issues/221) Exact predicates and mesh topology in Rust

State: **CI failing.** Closed, by accident on 28 December: pull request 255 says that it does not close #221, and GitHub acts on the words. No review by a person is on record. 1.99 times as fast as TypeScript at 100,000 faces with the way there and back. The limit of the benchmark is 3, so TypeScript stays in use.

- **Implemented but unreviewed**: All normal, boundary and counterexamples agree with answers worked out by hand.
- **Implemented but unreviewed**: A doubled face is refused; box, prism and torus pass.
- **Implemented but unreviewed**: Time and memory for 10,000 to 1,000,000 faces are measured.

| | |
| --- | --- |
| Source | contracts/native-compute/fixtures/exact.v1.json/, contracts/native-compute/fixtures/layout-corpus.v1.json/, contracts/native-compute/fixtures/mesh-reference.v1.json/, contracts/native-compute/fixtures/mesh-truth.v1.json/, contracts/native-compute/fixtures/rotations.v1.json/, contracts/native-compute/fixtures/topology-cases.v1.json/, contracts/testing/skips.v1.json, native/crates/sceno-constraints/ and more |
| On main in | `13d930d9` |
| Pull requests | [298](https://github.com/Scenographist/model/pull/298), [304](https://github.com/Scenographist/model/pull/304), [310](https://github.com/Scenographist/model/pull/310), [320](https://github.com/Scenographist/model/pull/320) |
| Tests | `node bin/run-tests.mjs tests/native/corpus.test.ts tests/native/kernel.test.ts tests/runtime/gateway.test.ts tests/scripts/product-tests.test.ts tests/spatial/geometry/reference.test.ts tests/spatial/geometry/truth.test.ts`<br>`cd native/crates/sceno-constraints && cargo test --locked`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-geometry && cargo test --locked` |
| Tested with all branches | [298](https://github.com/Scenographist/model/pull/298) at `7346f4f3`, [304](https://github.com/Scenographist/model/pull/304) at `d062f791`, [310](https://github.com/Scenographist/model/pull/310) at `cb51e470` |
| Agent review | By an agent for the older pull requests, but none on record for the newest. |
| Review by a person | none on record |

### [222](https://github.com/Scenographist/model/issues/222) One protocol for Python, Rust and TypeScript

State: **CI failing.** Closed, by the merge of pull request 261 on 27 December. No review by a person is on record. Pull request 297 moves the older frames to this protocol. A binary frame is 3.3 times as fast as JSON for 1.2 MB. The limit was 5.

- **Implemented but unreviewed**: Shared samples give the same bytes, digests and refusals in all three languages.
- **Implemented but unreviewed**: Cancelling, deadlines, full queues, crashes and repeated requests have limits and tests.
- **Implemented but unreviewed**: The contract of the product is unchanged, and Rust speaks only this protocol.

| | |
| --- | --- |
| Source | .github/workflows/native.yml, benchmarks/native/manifest.v1.json, benchmarks/native/receipts/2026-12-27-channel.json/, contracts/ml/planner/proposal-case.v1.json/, contracts/ml/planner/solver-answers.v1.json/, contracts/native-compute/protocol.v1.json, contracts/native-compute/vectors.v1.json, contracts/testing/skips.v1.json and more |
| On main in | `ec6d097e` |
| Pull requests | [297](https://github.com/Scenographist/model/pull/297) |
| Tests | `node bin/run-tests.mjs tests/bench/native/bench.test.ts tests/native/boxes.test.ts tests/native/corpus.test.ts tests/native/glb.test.ts tests/native/kernel.test.ts tests/native/layouts.test.ts tests/native/protocol.test.ts tests/native/route.test.ts tests/native/scene.test.ts tests/native/worker.test.ts tests/orchestration/native-tools.test.ts`<br>`cd ml && uv run --locked pytest tests/planner/test_pipeline.py tests/protocol/test_serve.py tests/protocol/test_vectors.py` |
| Tested with all branches | [297](https://github.com/Scenographist/model/pull/297) at `27c8bb64` |
| Agent review | By an agent, but none on record for #297. |
| Review by a person | none on record |

### [223](https://github.com/Scenographist/model/issues/223) Trees over boxes and faces

State: **CI failing.** The review by a person.

- **Awaiting integration**: No contact is missed against a loop over all pairs, touching and equal distances included.
- **Awaiting integration**: An old, foreign or withdrawn index is refused.
- **Awaiting integration**: Build, refit and questions are measured against TypeScript.

| | |
| --- | --- |
| Source | contracts/native-compute/fixtures/sweeps.v1.json/, contracts/testing/skips.v1.json, native/crates/sceno-ffi/, native/crates/sceno-geometry/, native/crates/sceno-scene/, native/crates/sceno-spatial/, native/crates/sceno-types/, scripts/native-boxes-benchmark.ts and more |
| On main in | - |
| Pull requests | [278](https://github.com/Scenographist/model/pull/278), [310](https://github.com/Scenographist/model/pull/310), [380](https://github.com/Scenographist/model/pull/380), [381](https://github.com/Scenographist/model/pull/381) |
| Tests | `node bin/run-tests.mjs tests/native/boxes.test.ts`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-geometry && cargo test --locked`<br>`cd native/crates/sceno-scene && cargo test --locked`<br>`cd native/crates/sceno-spatial && cargo test --locked`<br>`cd native/crates/sceno-types && cargo test --locked` |
| Tested with all branches | [278](https://github.com/Scenographist/model/pull/278) at `911392c3`, [310](https://github.com/Scenographist/model/pull/310) at `cb51e470` |
| Agent review | By an agent for the older pull requests, but none on record for the newest. |
| Review by a person | none on record |

### [224](https://github.com/Scenographist/model/issues/224) Native view of a scene

State: **CI failing.** The review by a person.

- **Awaiting integration**: Every fact agrees with the product or a second calculation.
- **Awaiting integration**: Old revisions and things that a reader may not see give no answer and no hint.
- **Awaiting integration**: Units, axes and order are fixed, and time and size are measured.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, native/crates/sceno-constraints/, native/crates/sceno-ffi/, native/crates/sceno-geometry/, native/crates/sceno-scene/, native/crates/sceno-types/, scripts/native-mutants.py, scripts/native-scene-benchmark.ts and more |
| On main in | - |
| Pull requests | [263](https://github.com/Scenographist/model/pull/263), [299](https://github.com/Scenographist/model/pull/299), [317](https://github.com/Scenographist/model/pull/317), [379](https://github.com/Scenographist/model/pull/379), [382](https://github.com/Scenographist/model/pull/382) |
| Tests | `node bin/run-tests.mjs tests/native/scene.test.ts`<br>`cd native/crates/sceno-constraints && cargo test --locked`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-geometry && cargo test --locked`<br>`cd native/crates/sceno-scene && cargo test --locked`<br>`cd native/crates/sceno-types && cargo test --locked` |
| Tested with all branches | [263](https://github.com/Scenographist/model/pull/263) at `dd844f64`, [299](https://github.com/Scenographist/model/pull/299) at `893d48c6`, [317](https://github.com/Scenographist/model/pull/317) at `94fb2099` |
| Agent review | By an agent for the older pull requests, but none on record for the newest. |
| Review by a person | none on record |

### [225](https://github.com/Scenographist/model/issues/225) Supervisor of local model processes

State: **Awaiting integration.** The review by a person.

- **Awaiting integration**: A real process starts, answers, is cancelled and ends, with a stand-in for the model.
- **Awaiting integration**: A wrong identity, address or purpose is refused before a prompt is sent.
- **Awaiting integration**: No network, and never another model in its place.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, src/admission/artifacts.ts, src/admission/index.ts, src/admission/native-grant.ts, src/admission/product-admission.ts, src/cli/commands/, src/evaluation/commissioning/, src/runtime/activation.ts and more |
| On main in | - |
| Pull requests | [258](https://github.com/Scenographist/model/pull/258) |
| Tests | `node bin/run-tests.mjs tests/admission/artifacts.test.ts tests/admission/native-grant.test.ts tests/runtime/supervisor/capability.test.ts tests/runtime/supervisor/process.test.ts tests/runtime/supervisor/rules.test.ts tests/service/tools.test.ts` |
| Tested with all branches | [258](https://github.com/Scenographist/model/pull/258) at `7515b717` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [226](https://github.com/Scenographist/model/issues/226) Samples of scenes and cues

State: **Awaiting integration.** The labels come from a formula and not from people.

- **Awaiting integration**: The set comes out byte for byte again, with rights, counts and digests.
- **Awaiting integration**: No family, scene or near copy is in two splits.
- **Awaiting integration**: Edits that break a rule stay in, with the reason.

| | |
| --- | --- |
| Source | contracts/ml/scene-cue/challenge.v1.json/, contracts/ml/scene-cue/fixture.v2.json/, contracts/ml/scene-cue/manifest.v2.json/, contracts/testing/skips.v1.json, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/data/ |
| On main in | - |
| Pull requests | [272](https://github.com/Scenographist/model/pull/272) |
| Tests | `node bin/run-tests.mjs tests/ml/scene-cue-parity.test.ts`<br>`cd ml && uv run --locked pytest tests/data/test_challenge.py tests/data/test_dataset.py tests/data/test_invariance.py tests/data/test_preference.py tests/data/test_scene.py tests/foundation/test_cli.py` |
| Tested with all branches | [272](https://github.com/Scenographist/model/pull/272) at `37382ad5` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [227](https://github.com/Scenographist/model/issues/227) Benchmark of native code

State: **CI failing.** A second run on the combined tree gave the same verdicts. Somebody else than the author has to repeat it. GPU, inference, embedding, the learned ranker and Blender are blocked.

- **Awaiting integration**: A run on a CPU gives real times for each kind of work, and no total over kinds.
- **Awaiting integration**: Missing hardware, data or numbers are blocked and never zero.
- **Awaiting integration**: Every number is worked out again from the single runs.

| | |
| --- | --- |
| Source | benchmarks/native/manifest.v1.json, benchmarks/native/manifest.v2.json, benchmarks/native/manifest.v3.json, benchmarks/native/manifest.v4.json, benchmarks/native/receipts/2026-12-27-all-classes-after-merge.json/, benchmarks/native/receipts/2026-12-27-all-classes-combined.json/, benchmarks/native/receipts/2026-12-27-all-classes.json/, benchmarks/native/receipts/2026-12-27-channel.json/ and more |
| On main in | - |
| Pull requests | [308](https://github.com/Scenographist/model/pull/308), [320](https://github.com/Scenographist/model/pull/320) |
| Tests | `node bin/run-tests.mjs tests/bench/native/bench.test.ts tests/native/route.test.ts` |
| Tested with all branches | [308](https://github.com/Scenographist/model/pull/308) at `3d2fd43b` |
| Agent review | By an agent for the older pull requests, but none on record for the newest. |
| Review by a person | none on record |

### [228](https://github.com/Scenographist/model/issues/228) Native index of source files

State: **Blocked by people or a service.** Lists for Python and SQL came from agents. There is none for Rust, shaders, C++ and configuration.

- **Awaiting integration**: Places are exact, and no refused path or old quotation appears.
- **Awaiting integration**: Time and memory are measured against TypeScript, for each language.
- **Blocked by people or a service**, met in part: Coverage is measured against a list that somebody independent wrote.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, native/crates/sceno-index/, scripts/measure-native-index.ts, scripts/product-tests.ts, src/index/native.ts, src/index/script-texts.ts |
| On main in | - |
| Pull requests | [256](https://github.com/Scenographist/model/pull/256) |
| Tests | `node bin/run-tests.mjs tests/index/native.test.ts`<br>`cd native/crates/sceno-index && cargo test --locked` |
| Tested with all branches | [256](https://github.com/Scenographist/model/pull/256) at `aa40ba48` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [229](https://github.com/Scenographist/model/issues/229) Embedding and reranking in Python

State: **Blocked by rights.** An encoder with its licence has to be approved.

- **Implemented but unreviewed**: The tensors and the interface work on a synthetic sample, and agree with a second calculation.
- **Implemented but unreviewed**: A refused source is never read, and old vectors are never used.
- **Blocked by rights**: Quality and time of a real encoder are measured.

| | |
| --- | --- |
| Source | contracts/native-compute/capabilities/retrieval-embed.cases.v1.json/, contracts/native-compute/capabilities/retrieval-embed.v1.json/, contracts/research/projection-cases.v1.json, ml/src/scenographist_ml/__init__.py/, ml/src/scenographist_ml/canonical.py/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/errors.py/, ml/src/scenographist_ml/ingest/ and more |
| On main in | `dc25890d` |
| Pull requests | - |
| Tests | `cd ml && uv run --locked pytest tests/foundation/test_artifacts.py tests/foundation/test_canonical.py tests/foundation/test_cli.py tests/foundation/test_footprint.py tests/foundation/test_import.py tests/foundation/test_locks.py tests/foundation/test_tensors.py tests/foundation/test_text.py tests/ingest/test_projection.py tests/ingest/test_store.py tests/retrieval/test_batch.py tests/retrieval/test_bert.py tests/retrieval/test_capability.py tests/retrieval/test_parity.py` |
| Tested with all branches | - |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [230](https://github.com/Scenographist/model/issues/230) Native layout solver

State: **CI failing.** With 400 tries its best layout moves things 42% further than needed.

- **Awaiting integration**: No layout breaks a hard limit in any example, and what cannot be done is refused.
- **Awaiting integration**: The same seed gives the same layouts, and time, quality and stops are measured.
- **Awaiting integration**: Python can read the result.

| | |
| --- | --- |
| Source | contracts/native-compute/fixtures/layout-corpus.v1.json/, contracts/testing/skips.v1.json, native/crates/sceno-constraints/, native/crates/sceno-ffi/, native/crates/sceno-geometry/, scripts/native-benchmark.ts, scripts/native-layouts-benchmark.ts, scripts/native-mutants.py and more |
| On main in | - |
| Pull requests | [284](https://github.com/Scenographist/model/pull/284), [299](https://github.com/Scenographist/model/pull/299), [304](https://github.com/Scenographist/model/pull/304), [312](https://github.com/Scenographist/model/pull/312), [321](https://github.com/Scenographist/model/pull/321) |
| Tests | `node bin/run-tests.mjs tests/native/corpus.test.ts tests/native/layouts.test.ts tests/spatial/alternatives/alternatives.test.ts tests/spatial/geometry/truth.test.ts tests/spatial/routes/clearance.test.ts tests/spatial/routes/sight.test.ts`<br>`cd native/crates/sceno-constraints && cargo test --locked`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-geometry && cargo test --locked` |
| Tested with all branches | [284](https://github.com/Scenographist/model/pull/284) at `08576758`, [299](https://github.com/Scenographist/model/pull/299) at `893d48c6`, [304](https://github.com/Scenographist/model/pull/304) at `d062f791` |
| Agent review | By an agent for the older pull requests, but none on record for the newest. |
| Review by a person | none on record |

### [231](https://github.com/Scenographist/model/issues/231) Files from CAD, BIM and mesh programs

State: **Awaiting integration.** The review by a person.

- **Awaiting integration**: Good files and files that must lose something agree with the present readers.
- **Awaiting integration**: A damaged file is refused before memory is taken.
- **Awaiting integration**: Formats without evidence stay blocked.

| | |
| --- | --- |
| Source | contracts/native-compute/fixtures/layout-corpus.v1.json/, contracts/testing/skips.v1.json, native/crates/sceno-constraints/, native/crates/sceno-ffi/, native/crates/sceno-geometry/, native/crates/sceno-interop/, scripts/cad-library-files.ts, scripts/cad-library-trial.py and more |
| On main in | - |
| Pull requests | [286](https://github.com/Scenographist/model/pull/286), [304](https://github.com/Scenographist/model/pull/304) |
| Tests | `node bin/run-tests.mjs tests/native/corpus.test.ts tests/native/glb.test.ts tests/spatial/geometry/truth.test.ts`<br>`cd native/crates/sceno-constraints && cargo test --locked`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-geometry && cargo test --locked`<br>`cd native/crates/sceno-interop && cargo test --locked` |
| Tested with all branches | [286](https://github.com/Scenographist/model/pull/286) at `4f0b6b12`, [304](https://github.com/Scenographist/model/pull/304) at `d062f791` |
| Agent review | By an agent, but none on record for #304. |
| Review by a person | none on record |

### [232](https://github.com/Scenographist/model/issues/232) llama.cpp

State: **Awaiting integration.** No model was run.

- **Awaiting integration**: A stand-in and a real profile are never mixed up, and every refusal sends no prompt.
- **Awaiting integration**: The real program starts confined and is checked without a model.
- **Awaiting integration**: A real run needs the exact file, program and device, and is blocked until then.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, scripts/llama-random-run.ts, src/admission/artifacts.ts, src/admission/index.ts, src/admission/native-grant.ts, src/admission/product-admission.ts, src/cli/commands/, src/evaluation/commissioning/ and more |
| On main in | - |
| Pull requests | [264](https://github.com/Scenographist/model/pull/264) |
| Tests | `node bin/run-tests.mjs tests/admission/artifacts.test.ts tests/admission/native-grant.test.ts tests/runtime/backends/llama-cpp/backend.test.ts tests/runtime/backends/llama-cpp/gguf.test.ts tests/runtime/backends/llama-cpp/native.test.ts tests/runtime/backends/llama-cpp/random-gguf.test.ts tests/runtime/supervisor/capability.test.ts tests/runtime/supervisor/process.test.ts tests/runtime/supervisor/rules.test.ts tests/service/tools.test.ts` |
| Tested with all branches | [264](https://github.com/Scenographist/model/pull/264) at `99e6066e` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [233](https://github.com/Scenographist/model/issues/233) Ranking without a trained model

State: **Awaiting integration.** The review by a person.

- **Awaiting integration**: Ranks permitted edits or declines. No refused edit was shown for the held-out tasks.
- **Awaiting integration**: Quality, declined tasks and time come out again by command.

| | |
| --- | --- |
| Source | contracts/ml/review/plan.v1.json/, contracts/ml/review/product-scores.v1.json/, contracts/ml/review/release-cases.v1.json/, contracts/ml/review/sample-reports.v1.json/, contracts/ml/scene-cue/baseline-results.v1.json/, contracts/ml/scene-cue/challenge-results.v1.json/, contracts/testing/skips.v1.json, ml/src/scenographist_ml/cli.py/ and more |
| On main in | - |
| Pull requests | [273](https://github.com/Scenographist/model/pull/273) |
| Tests | `node bin/run-tests.mjs tests/ml/product-report.test.ts`<br>`cd ml && uv run --locked pytest tests/evaluation/test_challenge.py tests/evaluation/test_metrics.py tests/evaluation/test_preferences.py tests/evaluation/test_product_report.py tests/planner/test_baseline.py` |
| Tested with all branches | [273](https://github.com/Scenographist/model/pull/273) at `9a5c5c73` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [234](https://github.com/Scenographist/model/issues/234) MLX on Apple silicon

State: **Blocked by hardware or artifacts.** No Mac with Apple silicon.

- **Awaiting integration**: The import is safe elsewhere, and another machine is refused.
- **Awaiting integration**: The worker keeps the protocol with a stand-in.
- **Blocked by hardware or artifacts**: The capabilities are read on a real Mac, and times only after a grant.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, ml/src/scenographist_ml/runtime/, scripts/llama-random-run.ts, src/admission/artifacts.ts, src/admission/index.ts, src/admission/native-grant.ts, src/admission/product-admission.ts, src/cli/commands/ and more |
| On main in | - |
| Pull requests | [268](https://github.com/Scenographist/model/pull/268) |
| Tests | `node bin/run-tests.mjs tests/admission/artifacts.test.ts tests/admission/native-grant.test.ts tests/runtime/backends/llama-cpp/backend.test.ts tests/runtime/backends/llama-cpp/gguf.test.ts tests/runtime/backends/llama-cpp/native.test.ts tests/runtime/backends/llama-cpp/random-gguf.test.ts tests/runtime/backends/mlx/mlx.test.ts tests/runtime/supervisor/capability.test.ts tests/runtime/supervisor/process.test.ts tests/runtime/supervisor/rules.test.ts tests/service/tools.test.ts` |
| Tested with all branches | [268](https://github.com/Scenographist/model/pull/268) at `7c2cddec` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [235](https://github.com/Scenographist/model/issues/235) vLLM on NVIDIA

State: **Blocked by hardware or artifacts.** No NVIDIA card. vLLM itself was never installed.

- **Awaiting integration**: The rules hold with a stand-in, and a wrong driver, card or version is refused.
- **Awaiting integration**: Queue and memory have limits, and nothing passes between projects.
- **Blocked by hardware or artifacts**: A run on an approved card with admitted weights, with receipts.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, ml/src/scenographist_ml/runtime/, scripts/llama-random-run.ts, src/admission/artifacts.ts, src/admission/index.ts, src/admission/native-grant.ts, src/admission/product-admission.ts, src/cli/commands/ and more |
| On main in | - |
| Pull requests | [280](https://github.com/Scenographist/model/pull/280) |
| Tests | `node bin/run-tests.mjs tests/admission/artifacts.test.ts tests/admission/native-grant.test.ts tests/runtime/backends/llama-cpp/backend.test.ts tests/runtime/backends/llama-cpp/gguf.test.ts tests/runtime/backends/llama-cpp/native.test.ts tests/runtime/backends/llama-cpp/random-gguf.test.ts tests/runtime/backends/mlx/mlx.test.ts tests/runtime/backends/vllm/vllm.test.ts tests/runtime/supervisor/capability.test.ts tests/runtime/supervisor/process.test.ts tests/runtime/supervisor/rules.test.ts tests/service/tools.test.ts` |
| Tested with all branches | [280](https://github.com/Scenographist/model/pull/280) at `23988ea2` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [236](https://github.com/Scenographist/model/issues/236) Drawings and images

State: **Awaiting integration.** The review by a person.

- **Awaiting integration**: What is read is checked against known answers, and no length comes without a scale and a witness.
- **Awaiting integration**: A file without permission is never decoded.
- **Awaiting integration**: A real vision model is reported as blocked.

| | |
| --- | --- |
| Source | contracts/ml/vision/align-cases.v1.json/, contracts/ml/vision/measure-cases.v1.json/, contracts/ml/vision/reading.v1.json/, ml/src/scenographist_ml/vision/, src/multimodal/measure.ts |
| On main in | - |
| Pull requests | [276](https://github.com/Scenographist/model/pull/276) |
| Tests | `node bin/run-tests.mjs tests/ml/align-cases.test.ts tests/ml/measure-cases.test.ts tests/ml/reading.test.ts tests/multimodal/multimodal.test.ts`<br>`cd ml && uv run --locked pytest tests/vision/test_align.py tests/vision/test_bind.py tests/vision/test_measure.py tests/vision/test_reading.py` |
| Tested with all branches | [276](https://github.com/Scenographist/model/pull/276) at `4eeecae6` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [237](https://github.com/Scenographist/model/issues/237) Rays against boxes on a GPU

State: **Blocked by hardware or artifacts.** No GPU. A software driver gave right answers, and its times say nothing.

- **Awaiting integration**: The reference on the CPU and the shader checks run without a GPU.
- **Awaiting integration**: Results agree within the tolerance, and doubtful cases go to the CPU.
- **Blocked by hardware or artifacts**: Copying, running and reading back are measured on a GPU for several sizes.

| | |
| --- | --- |
| Source | native/crates/sceno-gpu/ |
| On main in | - |
| Pull requests | [252](https://github.com/Scenographist/model/pull/252) |
| Tests | `cd native/crates/sceno-gpu && cargo test --locked` |
| Tested with all branches | [252](https://github.com/Scenographist/model/pull/252) at `7a23c214` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [238](https://github.com/Scenographist/model/issues/238) Light, sound and motion

State: **Awaiting integration.** The review by a person.

- **Awaiting integration**: Results agree with formulas and a second program, and get better with finer steps.
- **Awaiting integration**: Materials, physics and weather that it cannot do are named.
- **Awaiting integration**: Exactness and professional approval are kept apart.

| | |
| --- | --- |
| Source | ml/src/scenographist_ml/scientific/, native/crates/sceno-simulation/ |
| On main in | - |
| Pull requests | [257](https://github.com/Scenographist/model/pull/257) |
| Tests | `cd ml && uv run --locked pytest tests/scientific/test_simulation.py`<br>`cd native/crates/sceno-simulation && cargo test --locked` |
| Tested with all branches | [257](https://github.com/Scenographist/model/pull/257) at `e39a05cf` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [239](https://github.com/Scenographist/model/issues/239) Still images

State: **Awaiting integration.** The review by a person.

- **Awaiting integration**: One real way to draw works confined on files made for this.
- **Awaiting integration**: A changed camera, material or missing thing fails the comparison.
- **Awaiting integration**: Time, memory and versions are recorded, and other hardware is blocked.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, scripts/product-tests.ts, scripts/skips.ts, src/production/journey/, src/production/render/ |
| On main in | - |
| Pull requests | [267](https://github.com/Scenographist/model/pull/267) |
| Tests | `node bin/run-tests.mjs tests/production/journey/product.test.ts tests/production/journey/rehearse.test.ts tests/production/render/offline-drawn.test.ts tests/production/render/offline-golden.test.ts tests/production/render/offline-sandbox.test.ts tests/production/render/offline.test.ts tests/production/render/regressions.test.ts tests/scripts/product-tests.test.ts tests/scripts/skips.test.ts` |
| Tested with all branches | [267](https://github.com/Scenographist/model/pull/267) at `b26d2db4` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [240](https://github.com/Scenographist/model/issues/240) Hybrid search

State: **Implementation incomplete.** The present version does not reach that and is switched off, as the issue asks. New questions also need labels from people.

- **Awaiting integration**: No result, count or score of a refused source leaks.
- **Awaiting integration**: Quality, refusals, time and memory are measured per kind of question.
- **Implementation incomplete**: A version that refuses unanswerable questions as well as the present search, on new questions.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, native/crates/sceno-index/, native/crates/sceno-retrieval/, scripts/measure-native-index.ts, scripts/measure-native-retrieval.ts, scripts/product-tests.ts, scripts/profile-native-retrieval.ts, scripts/retrieval-corpus.ts and more |
| On main in | - |
| Pull requests | [270](https://github.com/Scenographist/model/pull/270) |
| Tests | `node bin/run-tests.mjs tests/assistant/question.test.ts tests/index/native.test.ts tests/retrieval/native.test.ts`<br>`cd native/crates/sceno-index && cargo test --locked`<br>`cd native/crates/sceno-retrieval && cargo test --locked` |
| Tested with all branches | [270](https://github.com/Scenographist/model/pull/270) at `71217105` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [241](https://github.com/Scenographist/model/issues/241) Cues, clocks and signals

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Order, times, samples and frames agree with the product.
- **Implemented but unreviewed**: Error limits, overlaps and late events are written down.

| | |
| --- | --- |
| Source | - |
| On main in | `ab5786f4` |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [242](https://github.com/Scenographist/model/issues/242) Context for a question about a scene

State: **Awaiting integration.** With the newest questions about a scene it needs one repair, which is on the integration branch (296).

- **Awaiting integration**: Questions about scenes and code come back with exact witnesses and places.
- **Awaiting integration**: A wrong revision, no scale or no permission gives no answer and no counts.
- **Awaiting integration**: The planner gets only the permitted context, and its cost is measured.

| | |
| --- | --- |
| Source | contracts/evaluation/session-context/dev.json/, contracts/evaluation/session-context/heldout-result.json/, contracts/evaluation/session-context/heldout.json/, contracts/evaluation/session-context/targets.json/, contracts/ml/scene-cue/baseline-results.v1.json/, contracts/ml/scene-cue/fixture.v2.json/, contracts/ml/scene-cue/manifest.v2.json/, contracts/ml/training/grant-case.v1.json/ and more |
| On main in | - |
| Pull requests | [283](https://github.com/Scenographist/model/pull/283) |
| Tests | `cd ml && uv run --locked pytest tests/adaptation/test_lora.py tests/context/session/test_compaction.py tests/context/session/test_evaluate.py tests/context/session/test_reference.py tests/context/test_bundle.py tests/context/test_planner.py tests/data/test_dataset.py tests/data/test_preference.py tests/data/test_scene.py tests/evaluation/test_metrics.py tests/foundation/test_cli.py tests/models/test_byte_transformer.py tests/planner/test_baseline.py tests/planner/test_propose.py` |
| Tested with all branches | [283](https://github.com/Scenographist/model/pull/283) at `1432914d` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [243](https://github.com/Scenographist/model/issues/243) First ranker of our own in PyTorch

State: **Blocked by rights.** Training needs a signature for the data, an approved machine and the comparison with people of #291. Nothing was trained.

- **Awaiting integration**: Forward, loss, backward and safe loading work on the CPU.
- **Awaiting integration**: Training is refused without a grant.
- **Blocked by rights**: A trained ranker is better than #233 on unseen tasks, with a limit set before.

| | |
| --- | --- |
| Source | contracts/ml/training/grant-case.v1.json/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/data/, ml/src/scenographist_ml/evaluation/, ml/src/scenographist_ml/ranker/ |
| On main in | - |
| Pull requests | [274](https://github.com/Scenographist/model/pull/274) |
| Tests | `node bin/run-tests.mjs tests/ml/training-grant.test.ts`<br>`cd ml && uv run --locked pytest tests/foundation/test_cli.py tests/ranker/test_authority.py tests/ranker/test_checkpoint.py tests/ranker/test_lifecycle.py tests/ranker/test_loop.py tests/ranker/test_model.py tests/ranker/test_report.py` |
| Tested with all branches | [274](https://github.com/Scenographist/model/pull/274) at `da2a4521` |
| Agent review | An agent read the life cycle at pull request 274 on 27 December: three smaller faults, repaired since. |
| Review by a person | none on record |

### [244](https://github.com/Scenographist/model/issues/244) Jobs for native work

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: Lease, run, receipt, cancel and repeat work without a second effect.
- **Implemented but unreviewed**: CPU and GPU are named truthfully, and an unknown result is no success.
- **Implemented but unreviewed**: The program comes out the same twice, and nothing was deployed.

| | |
| --- | --- |
| Source | ml/src/scenographist_ml/scientific/, native/crates/sceno-gpu/, native/crates/sceno-job/, native/crates/sceno-simulation/ |
| On main in | `ec6d097e, b9429d48` |
| Pull requests | - |
| Tests | `cd ml && uv run --locked pytest tests/scientific/test_simulation.py`<br>`cd native/crates/sceno-gpu && cargo test --locked`<br>`cd native/crates/sceno-job && cargo test --locked`<br>`cd native/crates/sceno-simulation && cargo test --locked` |
| Tested with all branches | - |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [245](https://github.com/Scenographist/model/issues/245) Agents that ask native programs

State: **Awaiting integration.** The review by a person.

- **Awaiting integration**: From an issue to a checked patch and a receipt, without writing by itself.
- **Awaiting integration**: A result or note that was withdrawn is not used.
- **Awaiting integration**: The same task can be compared with TypeScript.

| | |
| --- | --- |
| Source | contracts/evaluation/retrieval-calibration/sealed-240-rows.v1.json/, contracts/evaluation/retrieval-calibration/used-rows.v1.json/, contracts/ml/scene-cue/baseline-results.v1.json/, contracts/ml/scene-cue/fixture.v2.json/, contracts/ml/scene-cue/manifest.v2.json/, contracts/ml/training/grant-case.v1.json/, contracts/native-compute/fixtures/sweeps.v1.json/, contracts/research/source-inventory.v1.json and more |
| On main in | - |
| Pull requests | [285](https://github.com/Scenographist/model/pull/285) |
| Tests | `cd ml && uv run --locked pytest tests/adaptation/test_lora.py tests/context/test_bundle.py tests/context/test_planner.py tests/data/test_dataset.py tests/data/test_preference.py tests/data/test_scene.py tests/engineering/test_source_check.py tests/evaluation/test_metrics.py tests/foundation/test_cli.py tests/models/test_byte_transformer.py tests/planner/test_baseline.py tests/planner/test_propose.py tests/planner/test_tools.py tests/ranker/test_authority.py` |
| Tested with all branches | [285](https://github.com/Scenographist/model/pull/285) at `3fbe66a0` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [246](https://github.com/Scenographist/model/issues/246) Planner with tools

State: **Awaiting integration.** The review by a person.

- **Awaiting integration**: From a request to a typed proposal without commands or edits of its own.
- **Awaiting integration**: Revision and references are valid, and no hard limit was broken in 110 tasks.
- **Awaiting integration**: A trial with a real model is refused without approval.

| | |
| --- | --- |
| Source | contracts/evaluation/brief-grounding/dev.expected.v1.json/, contracts/evaluation/brief-grounding/dev.v1.json/, contracts/evaluation/brief-grounding/heldout-run.v1.json/, contracts/evaluation/brief-grounding/heldout.expected.v1.json/, contracts/evaluation/brief-grounding/heldout.v1.json/, contracts/evaluation/brief-grounding/replay.v1.json/, contracts/evaluation/brief-grounding/scenes.v1.json/, contracts/evaluation/brief-grounding/solver-answers.v1.json/ and more |
| On main in | - |
| Pull requests | [275](https://github.com/Scenographist/model/pull/275), [300](https://github.com/Scenographist/model/pull/300) |
| Tests | `cd ml && uv run --locked pytest tests/adaptation/test_lora.py tests/brief/test_acceptance.py tests/brief/test_afterthoughts.py tests/brief/test_evaluate.py tests/brief/test_handoff.py tests/brief/test_properties.py tests/brief/test_words.py tests/evaluation/test_request_plan.py tests/models/test_byte_transformer.py tests/planner/search/test_bench.py tests/planner/search/test_replan.py tests/planner/search/test_search.py tests/planner/test_pipeline.py tests/planner/test_places.py` |
| Tested with all branches | [275](https://github.com/Scenographist/model/pull/275) at `19b4da7a`, [300](https://github.com/Scenographist/model/pull/300) at `539cc192` |
| Agent review | By an agent, but none on record for #300. |
| Review by a person | none on record |

### [247](https://github.com/Scenographist/model/issues/247) Choosing and keeping runtimes

State: **Awaiting integration.** No real model was measured.

- **Awaiting integration**: Every combination is measured, synthetic, unsupported or blocked.
- **Awaiting integration**: The choice is the same each time or is declined, and no other runtime takes over after a failure.

| | |
| --- | --- |
| Source | benchmarks/capacity/large-model.receipt.v1.json, benchmarks/capacity/large-model.v1.json, benchmarks/capacity/small-model.receipt.v1.json, benchmarks/capacity/small-model.v1.json, contracts/testing/skips.v1.json, ml/src/scenographist_ml/runtime/, scripts/capacity.ts, scripts/llama-random-run.ts and more |
| On main in | - |
| Pull requests | [281](https://github.com/Scenographist/model/pull/281) |
| Tests | `node bin/run-tests.mjs tests/admission/artifacts.test.ts tests/admission/native-grant.test.ts tests/bench/hardware/serving.test.ts tests/evaluation/commissioning/commissioning.test.ts tests/evaluation/commissioning/first-run.test.ts tests/runtime/backends/llama-cpp/backend.test.ts tests/runtime/backends/llama-cpp/gguf.test.ts tests/runtime/backends/llama-cpp/native.test.ts tests/runtime/backends/llama-cpp/random-gguf.test.ts tests/runtime/backends/mlx/mlx.test.ts tests/runtime/backends/vllm/vllm.test.ts tests/runtime/capacity/gate.test.ts tests/runtime/capacity/load.test.ts tests/runtime/capacity/serve.test.ts` |
| Tested with all branches | [281](https://github.com/Scenographist/model/pull/281) at `333c9095` |
| Agent review | By an agent, but none on record for #305. |
| Review by a person | none on record |

### [248](https://github.com/Scenographist/model/issues/248) Model service with native parts

State: **CI failing.** Product issues 1183 and 1184 decide the model and its place. Every native part stays at `off` or `shadow`. The first two checks were merged into a branch that had already gone to main. Pull request 346 brought them there on 28 December.

- **Awaiting integration**: Both repositories give the same digest for the same samples.
- **Awaiting integration**: No broken limit, leak or old write, and a rollback with a lost answer gives one debit and one commit.
- **Awaiting integration**: One edit runs from the request to the preview through the real programs, and each of 16 faults stops it with a code.
- **Blocked by owner decision**: Every part that is switched on meets its limits, with a review, a real model and real hardware.
- **Awaiting integration**: The three programs with a channel of their own are tested with the same questions, and the reason to keep them apart is written down.

| | |
| --- | --- |
| Source | .github/workflows/native.yml, benchmarks/native/receipts/2026-12-27-geometry-after-review.json/, benchmarks/native/receipts/2026-12-27-geometry-solid-repaired.json/, benchmarks/native/receipts/2026-12-27-geometry.json/, contracts/native-compute/fixtures/exact.v1.json/, contracts/native-compute/fixtures/mesh-reference.v1.json/, contracts/native-compute/fixtures/rotations.v1.json/, contracts/native-compute/fixtures/topology-cases.v1.json/ and more |
| On main in | - |
| Pull requests | [301](https://github.com/Scenographist/model/pull/301), [314](https://github.com/Scenographist/model/pull/314), [319](https://github.com/Scenographist/model/pull/319) |
| Tests | `node bin/run-tests.mjs tests/integration/edit-chain.test.ts tests/native/interface.test.ts tests/native/kernel.test.ts tests/native/operations.test.ts tests/native/route.test.ts tests/native/side-protocols.test.ts tests/runtime/gateway.test.ts tests/service/native-chain.test.ts tests/service/native.test.ts tests/service/product-client.test.ts tests/service/product-contract.test.ts tests/spatial/geometry/reference.test.ts`<br>`cd ml && uv run --locked pytest tests/planner/test_ranking_worker.py`<br>`cd native/crates/sceno-compute && cargo test --locked` |
| Tested with all branches | [301](https://github.com/Scenographist/model/pull/301) at `6f8a135b`, [314](https://github.com/Scenographist/model/pull/314) at `b44eae1c` |
| Agent review | By an agent for the older pull requests, but none on record for the newest. |
| Review by a person | none on record |

### [287](https://github.com/Scenographist/model/issues/287) Rehearsal of all branches together

State: **Implemented but unreviewed.** The review by a person.

- **Implemented but unreviewed**: One command puts all branches together from exact commits, in a throwaway repository, and leaves the original as it was.
- **Implemented but unreviewed**: A conflict names the file, the branches and one command that shows it, and the rest goes on.
- **Implemented but unreviewed**: A receipt with another commit, an old lock, a missing package or a left out test does not count.

| | |
| --- | --- |
| Source | contracts/testing/native-stack.v1.json, scripts/rehearse-stack.mjs |
| On main in | `1718fa66` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/native/stack/rehearse.test.ts` |
| Tested with all branches | - |
| Agent review | None on record. |
| Review by a person | none on record |

### [288](https://github.com/Scenographist/model/issues/288) Cancelling, withdrawing and publishing checkpoints

State: **Awaiting integration.** Real training stays with #243.

- **Awaiting integration**: A cancelled run gives no ranker, and a checkpoint appears whole or not at all.
- **Awaiting integration**: A withdrawn permission ends the run.

| | |
| --- | --- |
| Source | contracts/ml/training/grant-case.v1.json/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/data/, ml/src/scenographist_ml/evaluation/, ml/src/scenographist_ml/ranker/ |
| On main in | - |
| Pull requests | [274](https://github.com/Scenographist/model/pull/274) |
| Tests | `node bin/run-tests.mjs tests/ml/training-grant.test.ts`<br>`cd ml && uv run --locked pytest tests/foundation/test_cli.py tests/ranker/test_authority.py tests/ranker/test_checkpoint.py tests/ranker/test_lifecycle.py tests/ranker/test_loop.py tests/ranker/test_model.py tests/ranker/test_report.py` |
| Tested with all branches | [274](https://github.com/Scenographist/model/pull/274) at `da2a4521` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [289](https://github.com/Scenographist/model/issues/289) Requests across a restart of the service

State: **Awaiting integration.** One machine and one process. Two machines need a shared store, which nobody has decided on.

- **Awaiting integration**: A service that is killed at claim, start, end or answer runs no request twice. It was really killed, at 11 places.
- **Awaiting integration**: Repeated and cancelled requests, two accounts, a full disk, a wrong clock and two services on one file end in a refusal.
- **Awaiting integration**: The signed samples are unchanged, and time, file and recovery are measured.

| | |
| --- | --- |
| Source | scripts/service-replay-bench.ts, src/cli/commands/, src/service/replay/, src/service/service.ts, src/storage/chained-log.ts |
| On main in | - |
| Pull requests | [314](https://github.com/Scenographist/model/pull/314) |
| Tests | `node bin/run-tests.mjs tests/service/replay/replay.test.ts tests/service/restart.test.ts` |
| Tested with all branches | [314](https://github.com/Scenographist/model/pull/314) at `b44eae1c` |
| Agent review | None on record. |
| Review by a person | none on record |

### [290](https://github.com/Scenographist/model/issues/290) From the solver through the ranking to a preview

State: **CI failing.** With the functions of the product, and not with its server or screen.

- **Awaiting integration**: A layout becomes a move of the product, and preview, cancel, apply and undo work on a copy.
- **Awaiting integration**: 24 changed inputs give no preview, and each has its own code.
- **Awaiting integration**: A count of all layouts agrees, and times for 1 and 16 are measured. 128 is above the limit of the planner and is refused.

| | |
| --- | --- |
| Source | .github/workflows/native.yml, contracts/native-compute/layout-cases.v1.json, contracts/native-compute/stages.v1.json, contracts/testing/skips.v1.json, ml/src/scenographist_ml/planner/, scripts/native-layout-replay.ts, scripts/native-layout-roundtrip.py, scripts/product-tests.ts and more |
| On main in | - |
| Pull requests | [301](https://github.com/Scenographist/model/pull/301), [312](https://github.com/Scenographist/model/pull/312) |
| Tests | `node bin/run-tests.mjs tests/integration/edit-chain.test.ts tests/native/layout-roundtrip.test.ts tests/native/operations.test.ts tests/native/route.test.ts tests/native/side-protocols.test.ts tests/service/native-chain.test.ts tests/service/product-client.test.ts tests/service/product-contract.test.ts`<br>`cd ml && uv run --locked pytest tests/planner/test_ranking_worker.py` |
| Tested with all branches | [301](https://github.com/Scenographist/model/pull/301) at `6f8a135b` |
| Agent review | None on record. |
| Review by a person | none on record |

### [291](https://github.com/Scenographist/model/issues/291) Preferences of designers

State: **Blocked by people or a service.** Professionals who review, and decision D6 of product issue 439 about the second comparison. All reviews in the repository are invented, and every report is blocked.

- **Awaiting integration**: The packets are blind, balanced and the same each time. The key cannot be written beside them.
- **Awaiting integration**: Our count agrees with the count of the product for 33 cases.
- **Blocked by people or a service**: At least 30 professionals review with consent.
- **Awaiting integration**: The report refuses rows that are not those of its plan, and answers that belong to another key.

| | |
| --- | --- |
| Source | contracts/ml/review/plan.v1.json/, contracts/ml/review/product-scores.v1.json/, contracts/ml/review/release-cases.v1.json/, contracts/ml/review/sample-reports.v1.json/, contracts/testing/skips.v1.json, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/evaluation/ |
| On main in | - |
| Pull requests | [273](https://github.com/Scenographist/model/pull/273) |
| Tests | `node bin/run-tests.mjs tests/ml/product-report.test.ts`<br>`cd ml && uv run --locked pytest tests/evaluation/test_preferences.py tests/evaluation/test_product_report.py` |
| Tested with all branches | [273](https://github.com/Scenographist/model/pull/273) at `9a5c5c73` |
| Agent review | An agent read pull request 318 on 27 December and found two serious gaps. Session 01 repaired them the same evening. |
| Review by a person | none on record |

### [292](https://github.com/Scenographist/model/issues/292) Images with depth, normals and ids

State: **Implemented but unreviewed.** Drawn by Blender on the CPU. The drawing by the product comes from its pull request 1490, which is not merged.

- **Implemented but unreviewed**: Four scenes with exact depth, normals, ids and camera. 11 geometry faults each fail their own check.
- **Implemented but unreviewed**: A new colour leaves the verdict on the shape as it was, and a missing channel has no score.
- **Implemented but unreviewed**: Wrong sizes, other revisions and unknown rights are refused.

| | |
| --- | --- |
| Source | ml/src/scenographist_ml/evaluation/ |
| On main in | `6c27beee` |
| Pull requests | - |
| Tests | `cd ml && uv run --locked pytest tests/vision/test_registered_scene.py` |
| Tested with all branches | - |
| Agent review | None on record. |
| Review by a person | none on record |

### [293](https://github.com/Scenographist/model/issues/293) Withdrawal through search, planner and memory

State: **Awaiting integration.** The review by a person.

- **Awaiting integration**: A withdrawn file ends its embedding, search result, context, plan and note.
- **Awaiting integration**: The same after a restart, for lost and repeated messages, and with 1,000 records.
- **Awaiting integration**: The same bytes, allowed again, bring no old approval back.

| | |
| --- | --- |
| Source | contracts/evaluation/retrieval-calibration/sealed-240-rows.v1.json/, contracts/evaluation/retrieval-calibration/used-rows.v1.json/, contracts/ml/scene-cue/baseline-results.v1.json/, contracts/ml/scene-cue/fixture.v2.json/, contracts/ml/scene-cue/manifest.v2.json/, contracts/ml/training/grant-case.v1.json/, contracts/native-compute/fixtures/sweeps.v1.json/, contracts/research/source-inventory.v1.json and more |
| On main in | - |
| Pull requests | [285](https://github.com/Scenographist/model/pull/285) |
| Tests | `cd ml && uv run --locked pytest tests/adaptation/test_lora.py tests/context/test_bundle.py tests/context/test_planner.py tests/data/test_dataset.py tests/data/test_preference.py tests/data/test_scene.py tests/engineering/test_source_check.py tests/evaluation/test_metrics.py tests/foundation/test_cli.py tests/models/test_byte_transformer.py tests/planner/test_baseline.py tests/planner/test_propose.py tests/planner/test_tools.py tests/ranker/test_authority.py` |
| Tested with all branches | [285](https://github.com/Scenographist/model/pull/285) at `3fbe66a0` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [294](https://github.com/Scenographist/model/issues/294) Evidence for switching on, and trips that last

State: **CI failing.** Who may sign is a decision of the owner.

- **Awaiting integration**: Only a signed decision for this program, receipt and machine lifts a part out of shadow. No key is set, so nothing can leave it.
- **Awaiting integration**: The verdict is worked out again from the single runs. Made-up, short and foreign receipts are refused.
- **Awaiting integration**: A part that was switched off stays off after a restart, until somebody signs a reset.

| | |
| --- | --- |
| Source | scripts/native-eligibility-cost.ts, src/cli/commands/, src/native-operations/promotion/, src/native/eligibility.ts, src/native/route.ts, src/storage/chained-log.ts, src/testing/stage-decisions.ts, src/testing/synthetic-authority.ts |
| On main in | - |
| Pull requests | [319](https://github.com/Scenographist/model/pull/319) |
| Tests | `node bin/run-tests.mjs tests/native/eligibility.test.ts tests/native/route.test.ts tests/service/native-chain.test.ts tests/service/native.test.ts` |
| Tested with all branches | - |
| Agent review | None on record. |
| Review by a person | none on record |

### [295](https://github.com/Scenographist/model/issues/295) Requests with several steps

State: **Blocked by people or a service.** The plan format is only in product pull request 1480, which is open. And somebody independent has to write cases. Rules and answers are by one author. No model was asked.

- **Implemented but unreviewed**: 58 requests with several steps get proceed, ask or refuse, and none starts wrongly.
- **Implemented but unreviewed**: Changing one step makes only what follows from it invalid.
- **Blocked by people or a service**: The same scene and plan in the product, and an evaluation by somebody independent.

| | |
| --- | --- |
| Source | contracts/evaluation/request-planner/cases.second-60.json/, contracts/evaluation/request-planner/cases.v1.json/, contracts/evaluation/request-planner/expected.v1.json/, contracts/evaluation/request-planner/forest-blocked.scene.json/, contracts/evaluation/request-planner/forest.scene.json/, contracts/evaluation/request-planner/labels.second-60.json/, contracts/evaluation/request-planner/scenes.v1.json/, contracts/testing/skips.v1.json and more |
| On main in | `062e3ade` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/evaluation/request-plan.test.ts`<br>`cd ml && uv run --locked pytest tests/evaluation/test_request_plan.py` |
| Tested with all branches | - |
| Agent review | None on record. |
| Review by a person | none on record |

### [325](https://github.com/Scenographist/model/issues/325) Text and rights in the embedding worker

State: **Implemented but unreviewed.** Opened on 27 December. It was a finding on `main`, and the repair is there now. Nothing uses it in production.

- **Implemented but unreviewed**: A right that ends while a question is worked out gives no answer, also at the exact moment.
- **Implemented but unreviewed**: No text of a question or record outlives its request, and the time for that is measured.

| | |
| --- | --- |
| Source | ml/src/scenographist_ml/ingest/, ml/src/scenographist_ml/retrieval/ |
| On main in | `6e9a26e5` |
| Pull requests | - |
| Tests | `cd ml && uv run --locked pytest tests/retrieval/test_release.py` |
| Tested with all branches | - |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [326](https://github.com/Scenographist/model/issues/326) Scene buffers that are used again

State: **CI failing.** Opened on 27 December. **Two pull requests do the same. Only one may be merged.** 356 also keeps scenes, and compares boxes with a fair index of TypeScript.

- **Awaiting integration**: Large meshes that are kept are asked about at least 3 times as fast as in TypeScript, and small ones are a documented no.
- **Awaiting integration**: A foreign, old or withdrawn name gives no answer, and memory has a limit.

| | |
| --- | --- |
| Source | benchmarks/native/buffer-reuse.v1.json, benchmarks/native/buffer-reuse/2026-12-28.json/, benchmarks/native/buffers/manifest.v1.json/, benchmarks/native/buffers/receipts/, contracts/testing/skips.v1.json, native/crates/sceno-ffi/, native/crates/sceno-geometry/, native/crates/sceno-scene/ and more |
| On main in | - |
| Pull requests | [353](https://github.com/Scenographist/model/pull/353), [356](https://github.com/Scenographist/model/pull/356), [413](https://github.com/Scenographist/model/pull/413) |
| Tests | `node bin/run-tests.mjs tests/bench/native/buffer-reuse.test.ts tests/native/buffer-session/session.test.ts tests/service/native.test.ts`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-geometry && cargo test --locked`<br>`cd native/crates/sceno-scene && cargo test --locked`<br>`cd native/crates/sceno-spatial && cargo test --locked` |
| Tested with all branches | - |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [327](https://github.com/Scenographist/model/issues/327) Search that knows when it has no answer

State: **Blocked by rights.** An encoder with its licence has to be approved (#229). Without one no version passes. Opened on 27 December. The best version refuses 32 of 100 wrongly and 42 of 60 rightly, so the search stays off. A trained encoder is missing.

- **Awaiting integration**: Each lost question has its cause, and four ways out were tried without touching the sealed questions.
- **Blocked by rights**, met in part: At most 20% refused wrongly and at least 80% refused rightly.

| | |
| --- | --- |
| Source | contracts/evaluation/retrieval-calibration/sealed-240-rows.v1.json/, contracts/evaluation/retrieval-calibration/used-rows.v1.json/, ml/src/scenographist_ml/retrieval/, scripts/calibration-rows.ts, src/retrieval/chain.ts, src/retrieval/native.ts |
| On main in | - |
| Pull requests | [285](https://github.com/Scenographist/model/pull/285) |
| Tests | `node bin/run-tests.mjs tests/retrieval/chain.test.ts tests/retrieval/native.test.ts`<br>`cd ml && uv run --locked pytest tests/retrieval/calibration/test_calibration.py` |
| Tested with all branches | [285](https://github.com/Scenographist/model/pull/285) at `3fbe66a0` |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [328](https://github.com/Scenographist/model/issues/328) Context over several turns

State: **Awaiting integration.** Opened on 27 December. The owner chose 364 on 28 December. 358 went into 283 on 28 December, next to it. The first run on unseen conversations showed 6 forbidden facts, and that was repaired. Where the service would use it is open.

- **Awaiting integration**: Made-up conversations keep every protected line, and show nothing old, foreign or withdrawn: 200 for each limit, on the documents of the product.
- **Awaiting integration**: At least 30% fewer tokens: 67% at 20 turns and 85% at 50.

| | |
| --- | --- |
| Source | contracts/evaluation/product-session/measured.v2.first.json/, contracts/evaluation/product-session/measured.v3.json/, contracts/evaluation/product-session/product-example.v1.json/, contracts/evaluation/product-session/rule.v2.json/, contracts/evaluation/product-session/rule.v3.json/, ml/src/scenographist_ml/context/ |
| On main in | - |
| Pull requests | [364](https://github.com/Scenographist/model/pull/364) |
| Tests | `cd ml && uv run --locked pytest tests/context/product_session/test_disputes.py tests/context/product_session/test_product_session.py` |
| Tested with all branches | [364](https://github.com/Scenographist/model/pull/364) at `df1d4f6c` |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [329](https://github.com/Scenographist/model/issues/329) Planning over several steps

State: **Awaiting integration.** Opened on 27 December. It is off. Going back a step does it: a simpler search solves the same tasks for less.

- **Awaiting integration**: No plan with a broken rule was accepted, and circles or missing steps stop before the search.
- **Awaiting integration**: Better than the greedy planner with the same budget, by a target set before.

| | |
| --- | --- |
| Source | contracts/evaluation/planner-search/dev.v1.json/, contracts/evaluation/planner-search/heldout.v1.json/, contracts/evaluation/planner-search/target.v1.json/, contracts/evaluation/request-planner/cases.second-60.json/, contracts/evaluation/request-planner/cases.v1.json/, contracts/evaluation/request-planner/expected.v1.json/, contracts/evaluation/request-planner/forest-blocked.scene.json/, contracts/evaluation/request-planner/forest.scene.json/ and more |
| On main in | - |
| Pull requests | [300](https://github.com/Scenographist/model/pull/300) |
| Tests | `node bin/run-tests.mjs tests/evaluation/request-plan.test.ts`<br>`cd ml && uv run --locked pytest tests/evaluation/test_request_plan.py tests/planner/search/test_bench.py tests/planner/search/test_replan.py tests/planner/search/test_search.py` |
| Tested with all branches | [300](https://github.com/Scenographist/model/pull/300) at `539cc192` |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [330](https://github.com/Scenographist/model/issues/330) Ranking with relations

State: **Awaiting integration.** Opened on 27 December. Trained comparisons need a grant.

- **Awaiting integration**: A prototype with the same input and checks, and limits that were set before.
- **Awaiting integration**: The compact one stays: the prototype is 1.6 times as slow in small rooms where 1.25 is allowed, and no need for it was shown.

| | |
| --- | --- |
| Source | contracts/ml/relational/gate.v1.json/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/relational/ |
| On main in | - |
| Pull requests | [361](https://github.com/Scenographist/model/pull/361) |
| Tests | `cd ml && uv run --locked pytest tests/foundation/test_cli.py tests/relational/test_relational.py` |
| Tested with all branches | [361](https://github.com/Scenographist/model/pull/361) at `2abff3e0` |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [331](https://github.com/Scenographist/model/issues/331) Samples from more fields

State: **Blocked by people or a service.** Professionals with permission, and an independent author for the sealed part. Opened on 27 December. It found a gap: the hard rules take clear glass for a wall.

- **Awaiting integration**: Six fields with possible, impossible, unclear and changing cases, and no family in two splits.
- **Blocked by people or a service**: Real work of professionals, and a sealed part by somebody else.

| | |
| --- | --- |
| Source | contracts/evaluation/domain-curriculum/README.md/, contracts/evaluation/domain-curriculum/manifest.v1.json/, contracts/evaluation/domain-curriculum/report.v1.json/, contracts/ml/optimization/gate.v1.json/, contracts/ml/relational/gate.v1.json/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/curriculum/, ml/src/scenographist_ml/data/ and more |
| On main in | - |
| Pull requests | [361](https://github.com/Scenographist/model/pull/361) |
| Tests | `cd ml && uv run --locked pytest tests/curriculum/test_curriculum.py tests/data/test_expert_pairs.py tests/foundation/test_cli.py tests/optimization/test_optimization.py tests/ranker/test_streaming.py tests/relational/test_relational.py` |
| Tested with all branches | [361](https://github.com/Scenographist/model/pull/361) at `2abff3e0` |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [332](https://github.com/Scenographist/model/issues/332) Capacity with mixed work

State: **Awaiting integration.** Opened on 27 December. Real numbers need an admitted model and a machine.

- **Awaiting integration**: Nothing runs twice, goes over a limit or waits for ever, in 40 random runs.
- **Awaiting integration**: The load at which it is full is known for two plans, in a simulation.

| | |
| --- | --- |
| Source | benchmarks/capacity/large-model.receipt.v1.json, benchmarks/capacity/large-model.v1.json, benchmarks/capacity/small-model.receipt.v1.json, benchmarks/capacity/small-model.v1.json, scripts/capacity.ts, src/runtime/capacity/, src/runtime/scheduler/ |
| On main in | - |
| Pull requests | [281](https://github.com/Scenographist/model/pull/281) |
| Tests | `node bin/run-tests.mjs tests/runtime/capacity/gate.test.ts tests/runtime/capacity/load.test.ts tests/runtime/capacity/serve.test.ts tests/runtime/scheduler/pool.test.ts` |
| Tested with all branches | [281](https://github.com/Scenographist/model/pull/281) at `333c9095` |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [333](https://github.com/Scenographist/model/issues/333) A smaller and faster ranker

State: **Awaiting integration.** Opened on 27 December. The gradient in #227 still misses its limit. The time goes into 34 MB sent to another process.

- **Awaiting integration**: At least 20% less time without a worse result: ten times as fast in large rooms, with the same bits.
- **Awaiting integration**: Fewer bits are a documented no.

| | |
| --- | --- |
| Source | contracts/ml/optimization/gate.v1.json/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/data/, ml/src/scenographist_ml/optimization/, ml/src/scenographist_ml/planner/, ml/src/scenographist_ml/ranker/ |
| On main in | - |
| Pull requests | [361](https://github.com/Scenographist/model/pull/361) |
| Tests | `cd ml && uv run --locked pytest tests/foundation/test_cli.py tests/optimization/test_optimization.py` |
| Tested with all branches | [361](https://github.com/Scenographist/model/pull/361) at `2abff3e0` |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [334](https://github.com/Scenographist/model/issues/334) The same place in several views

State: **Implemented but unreviewed.** Opened on 27 December. Drawn scenes only. 2,981 of 2.9 million answers are wrong, nearly all beside an edge.

- **Implemented but unreviewed**: 287 of 288 places agree with answers worked out by a separate program, and one gets no answer.
- **Implemented but unreviewed**: Without a scale there is no length, and mirrors, glass and old pictures get no answer.

| | |
| --- | --- |
| Source | contracts/vision/correspondence.v1.json, contracts/vision/registered-scene.v1.json, ml/src/scenographist_ml/evaluation/, ml/src/scenographist_ml/vision/ |
| On main in | `97d552a0` |
| Pull requests | - |
| Tests | `cd ml && uv run --locked pytest tests/vision/correspondence/test_correspondence.py tests/vision/test_drawn.py tests/vision/test_registered_scene.py` |
| Tested with all branches | - |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [336](https://github.com/Scenographist/model/issues/336) Embedding as a real process

State: **Awaiting integration.** Opened on 27 December. No encoder is approved.

- **Awaiting integration**: A real process answers the TypeScript reader with exact bytes, and a wrong profile or a cancelled job gives no vectors.
- **Awaiting integration**: Start, payloads and memory are measured.

| | |
| --- | --- |
| Source | ml/src/scenographist_ml/protocol/, ml/src/scenographist_ml/retrieval/, src/retrieval/embed-worker.ts, src/retrieval/embedding.ts |
| On main in | - |
| Pull requests | [343](https://github.com/Scenographist/model/pull/343) |
| Tests | `node bin/run-tests.mjs tests/retrieval/embed-worker.test.ts`<br>`cd ml && uv run --locked pytest tests/retrieval/test_worker.py` |
| Tested with all branches | [343](https://github.com/Scenographist/model/pull/343) at `23cd4c03` |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [337](https://github.com/Scenographist/model/issues/337) Samples from permitted edits

State: **Awaiting integration.** Opened on 27 December. Only made-up edits. Real ones need rights.

- **Awaiting integration**: Ties, unknown and rejected edits give exactly the pairs worked out before.
- **Awaiting integration**: Swapped labels, missing rights, evaluation answers and withdrawal are caught.

| | |
| --- | --- |
| Source | contracts/ml/expert-pairs/README.md/, contracts/ml/expert-pairs/intake.v1.json/, contracts/ml/expert-pairs/manifest.v1.json/, contracts/ml/expert-pairs/receipt.v1.json/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/data/, ml/src/scenographist_ml/ranker/ |
| On main in | - |
| Pull requests | [359](https://github.com/Scenographist/model/pull/359) |
| Tests | `cd ml && uv run --locked pytest tests/data/test_expert_pairs.py tests/foundation/test_cli.py` |
| Tested with all branches | [359](https://github.com/Scenographist/model/pull/359) at `2f0e8cc9` |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [338](https://github.com/Scenographist/model/issues/338) Reading samples in portions

State: **Awaiting integration.** Opened on 27 December. A second pull request for the same, 355, was closed on 28 December. 360 and 361 stand on 359.

- **Awaiting integration**: Scores, gradients and scales are the same as before.
- **Awaiting integration**: Memory stays under a fixed limit with ten times the rows.
- **Awaiting integration**: A cancelled or withdrawn run stops reading and publishes nothing.

| | |
| --- | --- |
| Source | contracts/ml/expert-pairs/README.md/, contracts/ml/expert-pairs/intake.v1.json/, contracts/ml/expert-pairs/manifest.v1.json/, contracts/ml/expert-pairs/receipt.v1.json/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/data/, ml/src/scenographist_ml/ranker/ |
| On main in | - |
| Pull requests | [359](https://github.com/Scenographist/model/pull/359) |
| Tests | `cd ml && uv run --locked pytest tests/data/test_expert_pairs.py tests/foundation/test_cli.py tests/ranker/test_checkpoint.py tests/ranker/test_streaming.py` |
| Tested with all branches | [359](https://github.com/Scenographist/model/pull/359) at `2f0e8cc9` |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [339](https://github.com/Scenographist/model/issues/339) A learned scorer in shadow

State: **CI failing.** Opened on 27 December. No model was trained and no grant exists, so every request is refused today.

- **Awaiting integration**: A better order that picks no better edit stays blocked, and so does a missing baseline.
- **Awaiting integration**: A wrong, withdrawn or incomplete scorer gives no learned answer.
- **Awaiting integration**: Time and memory are measured with made-up weights, and switching it off changes nothing.

| | |
| --- | --- |
| Source | contracts/ml/review/release-cases.v1.json/, contracts/testing/skips.v1.json, ml/src/scenographist_ml/evaluation/, ml/src/scenographist_ml/planner/, ml/src/scenographist_ml/ranker/, src/native-operations/learned-shadow.ts, src/native-operations/planner.ts, src/native-operations/rank-receipt.ts and more |
| On main in | - |
| Pull requests | [363](https://github.com/Scenographist/model/pull/363) |
| Tests | `node bin/run-tests.mjs tests/native/learned-shadow.test.ts`<br>`cd ml && uv run --locked pytest tests/optimization/test_optimization.py tests/planner/test_ranking_worker.py tests/ranker/test_authority.py tests/ranker/test_checkpoint.py tests/ranker/test_report.py tests/ranker/test_serving.py` |
| Tested with all branches | - |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [340](https://github.com/Scenographist/model/issues/340) From a written brief to objects, sizes and times

State: **Blocked by people or a service.** A person who writes and judges sentences without knowing the rules. Opened on 27 December. The owner chose 365 on 28 December. 365 and 394 are in 349 now. 369 went into 300 and stays there only for comparison. It asks back often: 93 and 68 of 100 are right in everything, after 66 and 46 on first sight.

- **Awaiting integration**: A short brief becomes a checked request, one question or a refusal. None of 262 went ahead wrongly.
- **Blocked by people or a service**: Sentences and labels by somebody who did not write the rules.

| | |
| --- | --- |
| Source | contracts/evaluation/brief-grounding/README.md/, contracts/evaluation/brief-grounding/cases.first.v1.json/, contracts/evaluation/brief-grounding/cases.second.v1.json/, contracts/evaluation/brief-grounding/cases.third.v1.json/, contracts/evaluation/brief-grounding/worlds.v1.json/, ml/src/scenographist_ml/brief/, ml/src/scenographist_ml/planner/ |
| On main in | - |
| Pull requests | [349](https://github.com/Scenographist/model/pull/349) |
| Tests | `cd ml && uv run --locked pytest tests/brief/test_brief.py` |
| Tested with all branches | [349](https://github.com/Scenographist/model/pull/349) at `a914c6c1` |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [341](https://github.com/Scenographist/model/issues/341) Layouts that the solver misses

State: **CI failing.** Opened on 27 December. **Two pull requests do the same. Only one may be merged.** 375 was held against a complete reference of 1,650 scenes, 372 against 120.

- **Awaiting integration**: The ten missed cases are proved to have no layout within 3 m. None was missed.
- **Awaiting integration**: Narrow places are found now, and no proof denies a place that exists.
- **Awaiting integration**: Lists from 1 to 4,096 are measured. The limit of 64 stays.

| | |
| --- | --- |
| Source | contracts/native-compute/fixtures/layout-coverage/, contracts/testing/skips.v1.json, native/crates/sceno-constraints/, native/crates/sceno-ffi/, scripts/layout-coverage.py, scripts/native-mutants.py, scripts/wide_scorer.py, src/spatial/alternatives/ |
| On main in | - |
| Pull requests | [372](https://github.com/Scenographist/model/pull/372), [375](https://github.com/Scenographist/model/pull/375) |
| Tests | `node bin/run-tests.mjs tests/native/layout-coverage.test.ts tests/native/layouts.test.ts tests/spatial/alternatives/alternatives.test.ts`<br>`cd native/crates/sceno-constraints && cargo test --locked`<br>`cd native/crates/sceno-ffi && cargo test --locked` |
| Tested with all branches | - |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [342](https://github.com/Scenographist/model/issues/342) Cue changes checked on the timeline

State: **CI failing.** Opened on 27 December. The product has no operation for a cue. 349 goes into 300, and 350 into 348.

- **Awaiting integration**: An error of one tick and minutes taken for seconds are found, and an unknown clock is a question.
- **Awaiting integration**: A plan with a cue goes to a person as a whole, and the room does not change alone.
- **Awaiting integration**: Small and dense tracks are measured.

| | |
| --- | --- |
| Source | contracts/evaluation/brief-grounding/README.md/, contracts/evaluation/brief-grounding/cases.first.v1.json/, contracts/evaluation/brief-grounding/cases.second.v1.json/, contracts/evaluation/brief-grounding/cases.third.v1.json/, contracts/evaluation/brief-grounding/replay.v1.json/, contracts/evaluation/brief-grounding/worlds.v1.json/, contracts/evaluation/cue-proposals/capability.v1.json/, contracts/evaluation/cue-proposals/cases.v1.json/ and more |
| On main in | - |
| Pull requests | [349](https://github.com/Scenographist/model/pull/349), [350](https://github.com/Scenographist/model/pull/350) |
| Tests | `node bin/run-tests.mjs tests/evaluation/cue-proposals/product-parity.test.ts tests/integration/edit-chain.test.ts`<br>`cd ml && uv run --locked pytest tests/brief/test_brief.py tests/evaluation/test_cue_proposals.py tests/planner/test_pipeline.py tests/scientific/test_audio.py`<br>`cd native/crates/sceno-temporal && cargo test --locked` |
| Tested with all branches | [349](https://github.com/Scenographist/model/pull/349) at `a914c6c1` |
| Agent review | By an agent of the session that wrote it. Nobody else has looked at it. |
| Review by a person | none on record |

### [344](https://github.com/Scenographist/model/issues/344) Judging the result and not the candidate

State: **CI failing.** Opened on 27 December. Four requests that can be met are too few to rank planners. The page names four cases that a person should decide.

- **Awaiting integration**: Two different right answers pass, and every wrong one fails in the layer where it is wrong.
- **Awaiting integration**: The planner that exists was judged by it, with and without a context, in the same time and with the same tools.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | [271](https://github.com/Scenographist/model/pull/271), [352](https://github.com/Scenographist/model/pull/352) |
| Tests | - |
| Tested with all branches | [271](https://github.com/Scenographist/model/pull/271) at `1d55adaa` |
| Agent review | An agent that saw only requests and scenes wrote 50 answers with verdicts. The judge agrees with all of them. |
| Review by a person | none on record |

### [345](https://github.com/Scenographist/model/issues/345) One signed request through the real programs

State: **Implementation incomplete.** Opened on 27 December. The model is a script, and no payment took part. The main of the product fails one of the 26 cases: an undo that is interrupted right after its claim is lost. Its pull request 1636 repairs that, and all 26 pass there. The learned order is in 363 and has no grant.

- **Awaiting integration**: One request gives the same edit in two runs and with two seeds, at the pin and at a product that has the client. An independent judge accepts the edit and refuses the wrong ones.
- **Awaiting integration**: The client of the product and its plan of commands take part, and 14 bad cases show nothing.
- **Awaiting integration**: The accounts, database and credits of the product take part, in 26 cases with repeats and interruptions.
- **Implementation incomplete**: A learned order and a request in free text take part.

| | |
| --- | --- |
| Source | .github/workflows/product-tests.yml, contracts/cloudflare/architecture/boundary/, contracts/evaluation/brief-grounding/README.md/, contracts/evaluation/brief-grounding/cases.first.v1.json/, contracts/evaluation/brief-grounding/cases.second.v1.json/, contracts/evaluation/brief-grounding/cases.third.v1.json/, contracts/evaluation/brief-grounding/worlds.v1.json/, contracts/evaluation/product-session/measured.v2.first.json/ and more |
| On main in | - |
| Pull requests | [348](https://github.com/Scenographist/model/pull/348), [350](https://github.com/Scenographist/model/pull/350), [383](https://github.com/Scenographist/model/pull/383) |
| Tests | `node bin/run-tests.mjs tests/integration/design-request/journey.test.ts tests/integration/design-request/replay.test.ts tests/integration/edit-chain.test.ts tests/native/eligibility.test.ts tests/native/route.test.ts tests/service/native-chain.test.ts tests/service/native.test.ts tests/service/product-client.test.ts`<br>`cd ml && uv run --locked pytest tests/brief/test_brief.py tests/context/product_session/test_disputes.py tests/context/product_session/test_product_session.py tests/planner/test_pipeline.py` |
| Tested with all branches | [348](https://github.com/Scenographist/model/pull/348) at `7aaa351e` |
| Agent review | None on record. |
| Review by a person | none on record |

### [386](https://github.com/Scenographist/model/issues/386) A decision about a licence holds for one version

State: **CI failing.** The owner declined cffi 2.1.1 and 2.0.0. What checks the signature on a permission to train instead is open. The pull request names four ways. Opened on 28 December. 41 of 97 branches need cffi. The licences of the 50 packages for NVIDIA cards were never read.

- **Awaiting integration**: A decision holds for one version, its source and its files, and what the owner declined stays out. Missing data, no licence, two copies and a missing package are told apart.
- **Awaiting integration**: The wrong finding of 105 Rust packages in 353 and 372 is explained, and their step is repaired by 260.
- **Blocked by owner decision**, met in part: The Python check passes again.

| | |
| --- | --- |
| Source | scripts/native-ci.ts, src/native/review.ts, src/native/supply.ts |
| On main in | - |
| Pull requests | [406](https://github.com/Scenographist/model/pull/406) |
| Tests | `node bin/run-tests.mjs tests/native/supply-review.test.ts tests/native/supply.test.ts` |
| Tested with all branches | - |
| Agent review | None on record. |
| Review by a person | none on record |

### [387](https://github.com/Scenographist/model/issues/387) Exact wishes from the brief to the last scene

State: **Implementation incomplete.** Opened on 28 December.

- **Implementation incomplete**: Every exact wish keeps its number, unit, object and relation up to the scene, and a loss is named. No wrong proposal goes ahead, on the nine cases and at least 24 new ones.
- **Implementation incomplete**: Each changed axis, amount, parent, target, unit, cue or revision is found.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [388](https://github.com/Scenographist/model/issues/388) Seeing through and walking through

State: **Implementation incomplete.** Opened on 28 December.

- **Implementation incomplete**: Glass lets light through and still stops a body. All 68 cases that differed are explained by an independent proof.
- **Implementation incomplete**: An unknown material never proves that something is visible.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [389](https://github.com/Scenographist/model/issues/389) Wrong places at edges between two pictures

State: **Implementation incomplete.** Opened on 28 December.

- **Implementation incomplete**: At least half of the wrong answers beside edges are gone, with at most one point less that is answered.
- **Implementation incomplete**: Shifted, swapped and old views give no witness.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [390](https://github.com/Scenographist/model/issues/390) Do relations change the right order?

State: **Implementation incomplete.** Opened on 28 December.

- **Implementation incomplete**: At least 12 kinds of scenes with one case where the order turns and one where it does not. That there is no difference is a valid result.
- **Implementation incomplete**: No name of an object or copy of a scene gives the answer away.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [391](https://github.com/Scenographist/model/issues/391) When a mesh is worth keeping

State: **Implementation incomplete.** Opened on 28 December.

- **Implementation incomplete**: Single questions are at most 5% slower, repeated ones on large meshes are faster, and no answer is old.
- **Implementation incomplete**: 1, 10 and 100 questions at 10,000 to 1,000,000 faces are measured on unseen inputs.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [392](https://github.com/Scenographist/model/issues/392) Admission while the load jumps

State: **Implementation incomplete.** Opened on 28 December.

- **Implementation incomplete**: Bursts, reloads and changing speeds are measured for several contexts and numbers of requests, with every failure kept.
- **Implementation incomplete**: Nothing passes between projects, and a dead worker that may still run is still counted.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [393](https://github.com/Scenographist/model/issues/393) Lost answers and interrupted writes

State: **Implementation incomplete.** Opened on 28 December. It continues the undo that can get lost, which 383 found.

- **Implementation incomplete**: One operation gives at most one run, one edit, one receipt and one debit, also under another request number.
- **Implementation incomplete**: The pin, the product of today and its repair 1636 are reported apart.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [396](https://github.com/Scenographist/model/issues/396) Checking only the cues that a change reaches

State: **Implementation incomplete.** Opened on 28 December.

- **Implementation incomplete**: The same verdicts, rests and conflicts as a full check, over at least 100 random series of changes.
- **Implementation incomplete**: It is only suggested if 2,000 cues with few links are at least twice as fast.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [397](https://github.com/Scenographist/model/issues/397) Corrections and follow-ups over several turns

State: **Implementation incomplete.** Opened on 28 December.

- **Implementation incomplete**: A correction or an "it" means the right thing, and nothing old, foreign or withdrawn goes ahead.
- **Implementation incomplete**: The full, the shortened and the last turn alone are compared.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [398](https://github.com/Scenographist/model/issues/398) Is the evidence for each claim complete?

State: **Implementation incomplete.** Opened on 28 December.

- **Implementation incomplete**: When a source that a claim needs is taken away, the claim is not made. At least 40 kinds of questions.
- **Implementation incomplete**: The limits of #240 stay as they are.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [399](https://github.com/Scenographist/model/issues/399) The same written request in the product and here

State: **CI failing.** The pinned product has no such router. The pin has to move first (#214). Opened on 28 December. 47 of 54 are read differently. Right: the product 21, the reader here 17. The product went ahead wrongly 3 times, the reader never. The page has nine differences, and what would settle each.

- **Awaiting integration**: 54 requests with answers from before, over six outcomes, and every answer of both readers in a report.
- **Awaiting integration**: Nothing goes on by itself that either side asks about or refuses, and 69 of 69 later changes are noticed.
- **Blocked by owner decision**: The supported product takes part.

| | |
| --- | --- |
| Source | contracts/evaluation/request-routing/README.md/, contracts/evaluation/request-routing/cases.v1.json/, contracts/evaluation/request-routing/plain.v1.json/, contracts/evaluation/request-routing/report.f8e349a0.json/, contracts/evaluation/request-routing/worlds.v1.json/, ml/src/scenographist_ml/evaluation/, scripts/compare-request-routing.mjs |
| On main in | - |
| Pull requests | [408](https://github.com/Scenographist/model/pull/408) |
| Tests | `node bin/run-tests.mjs tests/integration/request-routing/parity.test.ts`<br>`cd ml && uv run --locked pytest tests/evaluation/test_request_routing.py` |
| Tested with all branches | - |
| Agent review | None on record. |
| Review by a person | none on record |

### [400](https://github.com/Scenographist/model/issues/400) What an interrupted training has already used

State: **Implementation incomplete.** Opened on 28 December. No session is named. The one here has the folder.

- **Implementation incomplete**: Over three interrupted runs, the work never goes over the grant, and there is never a second owner.
- **Implementation incomplete**: A clock that goes back, a double entry and a broken record are found.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [401](https://github.com/Scenographist/model/issues/401) The whole prompt against the limit of the runtime

State: **Implementation incomplete.** Opened on 28 December. No session is named. The one here has the folder.

- **Implementation incomplete**: One below, at and one above the limit are right in the first and every later round. Nothing protected is lost without a word.
- **Implementation incomplete**: An unknown counter never passes as measured.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [402](https://github.com/Scenographist/model/issues/402) The shared limit in the real service and its workers

State: **Implementation incomplete.** Opened on 28 December. No session is named. The one here has the folder.

- **Implementation incomplete**: Two jobs that do not fit together never start together, with real processes.
- **Implementation incomplete**: Each resource is reserved and released once, and no process is left over.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [403](https://github.com/Scenographist/model/issues/403) A second ranking in the native worker

State: **Implementation incomplete.** Opened on 28 December. No session is named. The one here has the folder.

- **Implementation incomplete**: The worker and Python alone agree, and no refused row appears.
- **Implementation incomplete**: It stays off unless the limits of #240 are met.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [404](https://github.com/Scenographist/model/issues/404) Sizes in dispute, from the knowledge of the product

State: **Implementation incomplete.** Opened on 28 December. No session is named. The one here has the folder.

- **Implementation incomplete**: A size in dispute or only suggested never becomes a fixed limit, whichever way it is read.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [405](https://github.com/Scenographist/model/issues/405) New plans against the steps that the product keeps

State: **Implementation incomplete.** Opened on 28 December. No session is named. The one here has the folder.

- **Implementation incomplete**: No old result is used, nothing runs twice, and no step is ready while one before it is open.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [420](https://github.com/Scenographist/model/issues/420) A checkout that broke off can be taken up again

State: **Implementation incomplete.** Opened on 28 December for the launch. The repair itself belongs to the repository of the product.

- **Implementation incomplete**: It is right at 0 to 86,401 seconds, in two tabs, after a lost answer and a late message from the provider.
- **Implementation incomplete**: What was surely not bought is free again. There is at most one subscription for one purchase.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [421](https://github.com/Scenographist/model/issues/421) The price shown is the price accepted

State: **Implementation incomplete.** Opened on 28 December for the launch. The repair itself belongs to the repository of the product.

- **Implementation incomplete**: In every order of the catalogue, the shown and the accepted offer are the same. An unclear price starts no checkout.
- **Implementation incomplete**: It holds for 0 to 101 rows, expired prices, a missing catalogue and two tabs.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [422](https://github.com/Scenographist/model/issues/422) From the signed answer to the statement of the customer

State: **Implementation incomplete.** Opened on 28 December for the launch.

- **Implementation incomplete**: One receipt gives exactly one debit, also when it comes twice, the price changes or the permission ends.
- **Implementation incomplete**: What is only made up, or has no receipt, never costs a customer anything.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [423](https://github.com/Scenographist/model/issues/423) Queued work, refunds and access to results

State: **Implementation incomplete.** Opened on 28 December for the launch.

- **Implementation incomplete**: In at least 100 random series of events nothing is paid, given back or shown twice.
- **Implementation incomplete**: What was delivered stays open, and an unknown result stays held with a reference for support.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [424](https://github.com/Scenographist/model/issues/424) A whole project with the AI switched off

State: **Implementation incomplete.** Opened on 28 December for the launch. The repair itself belongs to the repository of the product.

- **Implementation incomplete**: Two whole projects survive a reload, with no call to a provider, no debit and no hold.
- **Implementation incomplete**: Steps, times and losses are measured. A browser test does not stand in for real users.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [425](https://github.com/Scenographist/model/issues/425) A paid result stays usable and lawful

State: **Implementation incomplete.** Opened on 28 December for the launch.

- **Implementation incomplete**: Each part is in the package or left out with permission. Without its rights nothing is handed over.
- **Implementation incomplete**: A real program opens each advertised format again.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [426](https://github.com/Scenographist/model/issues/426) A lost permission takes effect everywhere

State: **Implementation incomplete.** Opened on 28 December for the launch.

- **Implementation incomplete**: After the loss nothing new starts or is shown, and another valid account notices nothing.
- **Implementation incomplete**: The time to the refusal, every hold and the way back in are measured.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [427](https://github.com/Scenographist/model/issues/427) A restored backup brings nothing deleted back

State: **Implementation incomplete.** Opened on 28 December for the launch.

- **Implementation incomplete**: Nothing withdrawn appears again, and no debit happens twice.
- **Implementation incomplete**: Loss and time are measured per store and compared only with approved targets.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [428](https://github.com/Scenographist/model/issues/428) Does the offer promise what the product can do?

State: **Implementation incomplete.** Opened on 28 December for the launch.

- **Implementation incomplete**: A removed model, a changed price or an ended consent is found, and work by hand goes on.
- **Implementation incomplete**: Keyboard and screen readers reach price, action and way out. People review wording and law.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [429](https://github.com/Scenographist/model/issues/429) Following the case of a customer without private data

State: **Implementation incomplete.** Opened on 28 December for the launch.

- **Implementation incomplete**: Six permitted questions find the right operation and nothing from other projects.
- **Implementation incomplete**: Times, false links and leaks are measured.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [430](https://github.com/Scenographist/model/issues/430) Cost of one usable result

State: **Implementation incomplete.** Opened on 28 December for the launch.

- **Implementation incomplete**: Cost and time, share of finished work, idle time and open holds are reported by profile. Without a success there is no unit price, and not zero.
- **Implementation incomplete**: Small examples worked out elsewhere agree, and a missing rate never gives a positive advice.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [431](https://github.com/Scenographist/model/issues/431) Report on the readiness for launch, for three profiles

State: **Implementation incomplete.** Opened on 28 December for the launch. The decision itself belongs to the product.

- **Implementation incomplete**: Old commits, skipped jobs, old approvals and answers from a script are found, and work by hand never unlocks the AI.
- **Implementation incomplete**: It lists what is missing for each profile, in order and with who has to do it. It changes nothing.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [432](https://github.com/Scenographist/model/issues/432) The page with the plans when the catalogue is down

State: **Implementation incomplete.** Opened on 28 December for the launch. The repair itself belongs to the repository of the product. The live page answered 503 on 28 December, says the issue.

- **Implementation incomplete**: Whatever the catalogue answers, the text is true and no unconfirmed checkout starts.
- **Implementation incomplete**: A real release shows either a clear closed state or the approved catalogue.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |
