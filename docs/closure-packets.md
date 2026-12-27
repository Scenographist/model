<!-- Written by scripts/issue-record.ts from contracts/program/issues.v1.json. Change that file. -->
# Closure packets

One for each implementation issue, at `main` `42bf2e53`. The short form is [completion-matrix.md](completion-matrix.md).

Every issue also asks for an independent review by a person. The reviewer checks the criteria, runs the tests, and writes in the issue: the commit, the result and any limit. The state of each criterion was judged by agents.

A test command runs without the product. With `SCENO_PRODUCT_PATH` it also runs the parts that need it. For a pull request, run it on that branch.

### [2](https://github.com/Scenographist/model/issues/2) Workspace and offline test runner

**Complete and verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/2)

- met on main: A clean checkout after locked dependency installation passes check and test offline.
- met on main: Missing real inputs yield an explicit refusal, while fixture mode is visibly synthetic.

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

**Complete and verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/3)

- met on main: At the planning SHA the inventory accounts for all 2,681 blobs and distinguishes unknown coverage from an absent test.
- met on main: Drift cannot silently update the lock.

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

**Blocked on owner decision.** The owner has to allow reading the real Drive exports and name who checks counts and rights. Then the real import runs.

- in part: In simulation only: Reruns are idempotent. tests/research/reconcile.test.ts:149 'the same input gives the same bytes in any manifest order', invented rows only.
- in part: In simulation only: Every row has one disposition and locator. tests/research/reconcile.test.ts:44, invented rows only.
- met on main: No unreviewed content enters index, evaluation, prompt or training. tests/research/reconcile.test.ts:44 (no purpose granted), tests/retrieval/retrieval.test.ts:203 'chunks that nothing can read until each is admitted'.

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

**Complete and verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/5)

- met on main: Every class × operation has a positive or explicit denial fixture.
- met on main: Unknown provenance, missing isolation, expired rights and cross-project access fail closed without leaking content.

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

**Complete and verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/6)

- met on main: Allowed synthetic decisions round-trip through upstream validators.
- met on main: Unsupported kinds return a typed refusal.
- met on main: An extension proposal cannot enable loading or indexing.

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

**Ready for independent review.** Before any qualification, independent people have to write sealed tasks. The request came with #164.

- met on main: No shared lineage crosses a split.
- met on main: Each task has an independent scorer and a negative control.
- met on main: Public results are excluded from qualification.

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

**Ready for independent review.** The review by a person.

- met on main: All registered operations have a mapped or refused status.
- met on main: No second writable scene schema or live mutation exists.
- met on main: Reparenting preserves world coordinates.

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

**Ready for independent review.** L1 stays blocked at the pin: Python 77.1%, SQL 86.5%, needs 90%.

- met on main: Repeat reads are stable.
- met on main: Every result has a resolvable locator.
- met on main: Show measured recall and gaps.
- met on main: Block L1 below 90% independently measured supported-symbol coverage.

| | |
| --- | --- |
| Source | src/index/, scripts/measure-index.ts, docs/symbol-index.md |
| On main in | `48bf4a5` |
| Pull requests | [256](https://github.com/Scenographist/model/pull/256) |
| Tests | `node bin/run-tests.mjs tests/index/index.test.ts tests/index/product.test.ts` |
| Tested with all branches | [256](https://github.com/Scenographist/model/pull/256) at `bac3ac25` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [10](https://github.com/Scenographist/model/issues/10) Permission-aware retrieval

**Ready for independent review.** The review by a person.

- met on main: Report recall@5, MRR@10, unsupported citations, latency and abstention by domain. Brought by #166 and #170.
- met on main: No denied or stale hit, count, score or snippet is observable. tests/retrieval/retrieval.test.ts:54, :63, :83, :106.
- met on main: Optional ranking stays off without measured benefit. tests/retrieval/retrieval.test.ts:213 (default is exact+lexical), :159.

| | |
| --- | --- |
| Source | src/retrieval |
| On main in | `48bf4a5` |
| Pull requests | [270](https://github.com/Scenographist/model/pull/270), [277](https://github.com/Scenographist/model/pull/277) |
| Tests | `node bin/run-tests.mjs tests/retrieval/*.test.ts` |
| Tested with all branches | [270](https://github.com/Scenographist/model/pull/270) at `80bc0c8c`, [277](https://github.com/Scenographist/model/pull/277) at `e98d38bd` |
| Agent review | No finding is known. The part from #166 has no review of any kind. |
| Review by a person | none on record |

### [13](https://github.com/Scenographist/model/issues/13) Local inference benchmarks

**Blocked on owner decision.** The owner sets the limits and approves a model and a machine. Nothing was measured on a GPU or with MLX.

- met on main: A replayable fixture emits correct units and sample counts. tests/bench/hardware/receipt.test.ts:40, :62, :71, :191.
- in part: In simulation only: Capacity and quality thresholds are predeclared. tests/bench/hardware/receipt.test.ts:30 and :166 enforce it, but only a synthetic plan declares any.
- met on main: No purchase decision from nominal memory or unmeasured speed. src/bench/hardware/receipt.ts:71 (decision is always none), tests/bench/hardware/memory.test.ts:41.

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

**CI failing.** One test with the product fails on main. The pull request repairs it.

- met on main: All positive fixtures resolve to the expected source and quoted symbol.
- met on main: The deployment question abstains.
- met on main: Repeated fixture runs give the same citations and zero writes.

| | |
| --- | --- |
| Source | src/assistant/, src/cli/commands/ask.ts |
| On main in | `b36797f` |
| Pull requests | [249](https://github.com/Scenographist/model/pull/249) |
| Tests | `node bin/run-tests.mjs tests/assistant/assistant.test.ts tests/assistant/integration.test.ts` |
| Tested with all branches | [249](https://github.com/Scenographist/model/pull/249) at `1aa7054b` |
| Agent review | The test that fails on `main` is an open finding until the pull request is merged. |
| Review by a person | none on record |

### [15](https://github.com/Scenographist/model/issues/15) Verified repair memory

**Ready for independent review.** The review by a person.

- met on main: Only currently authorized repairs enter answers. tests/memory/memory.test.ts:78, :101; product.test.ts:62 run against the pin.
- met on main: Revocation removes access on the next query, including after rollback. tests/memory/memory.test.ts:132, :144, :156, :219.
- met on main: No model output alone becomes knowledge. tests/memory/memory.test.ts 'stays a note: ...' with the case 'model output alone'; new kinds: tests/memory/kinds.test.ts:45, :144.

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

**Ready for independent review.** The owner has not set the intervention limit, so L3 stays blocked, as the issue asks.

- met on main: One writer per worktree. tests/orchestration/supervisor.test.ts:33, :45, :289 (skipped in CI; passed here with the pinned product).
- met on main: Parallel roles only read independent projections. tests/orchestration/supervisor.test.ts:257, qualify.test.ts:167 (skipped in CI; passed here).
- met on main: Unknown ownership routes to a human. tests/orchestration/qualify.test.ts:158, specialists.test.ts:34, :43.
- met on main: Unset intervention limits block L3 qualification. tests/orchestration/qualify.test.ts:102 (asserts intervention-limit-unset at :119) (skipped in CI; passed here).

| | |
| --- | --- |
| Source | src/orchestration, docs/roles.md |
| On main in | `67fbffb` |
| Pull requests | [202](https://github.com/Scenographist/model/pull/202) |
| Tests | `node bin/run-tests.mjs tests/orchestration/*.test.ts` |
| Tested with all branches | [202](https://github.com/Scenographist/model/pull/202) at `865c7adc` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [17](https://github.com/Scenographist/model/issues/17) Isolated code changes

**Ready for independent review.** Its last repair, #206, is on `main`.

- met on main: The verifier reproduces the intended failure and repair on identical bytes.
- met on main: Changed commands, model-generated shell text, disallowed paths and unavailable containment are refused.

| | |
| --- | --- |
| Source | src/execution/ |
| On main in | `c4ea596` |
| Pull requests | [202](https://github.com/Scenographist/model/pull/202) |
| Tests | `node bin/run-tests.mjs tests/execution/engineering.test.ts` |
| Tested with all branches | [202](https://github.com/Scenographist/model/pull/202) at `865c7adc` |
| Agent review | A job can outlive its killed owner. The repair, #206, is on `main`. It was tried and read, and no finding is open that blocks. |
| Review by a person | none on record |

### [18](https://github.com/Scenographist/model/issues/18) Advisory CI evidence

**Ready for independent review.** The review by a person.

- met on main: A missing shard, mismatched run attempt or all-skipped suite cannot appear green.
- met on main: No change to ci-gate, design-coverage or experience-geometry.
- met on main: A bundle never authorizes execution.

| | |
| --- | --- |
| Source | src/ci/ |
| On main in | `93e84a0` |
| Pull requests | [202](https://github.com/Scenographist/model/pull/202) |
| Tests | `node bin/run-tests.mjs tests/ci/bundle.test.ts tests/ci/ci24.test.ts` |
| Tested with all branches | [202](https://github.com/Scenographist/model/pull/202) at `865c7adc` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [19](https://github.com/Scenographist/model/issues/19) Patch review and draft PR packet

**Ready for independent review.** The review by a person.

- met on main: Only matching reviewed bytes yield a ready-for-owner packet.
- met on main: No automatic comments, pushes, PR creation, merges or credential storage.

| | |
| --- | --- |
| Source | src/review/ |
| On main in | `93e84a0` |
| Pull requests | [202](https://github.com/Scenographist/model/pull/202) |
| Tests | `node bin/run-tests.mjs tests/review/packet.test.ts tests/review/outbox.test.ts` |
| Tested with all branches | [202](https://github.com/Scenographist/model/pull/202) at `865c7adc` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [20](https://github.com/Scenographist/model/issues/20) Experience graph

**Ready for independent review.** The review by a person.

- met on main: All fourteen areas below have positive or missing-data tests.
- met on main: Every returned fact resolves to the original revision and can be removed by discarding the projection.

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

**Ready for independent review.** Three frozen answers were disputed and worked out again in #190. The reviewer should look at them.

- met on main: At least one valid and one known-failing case per domain.
- met on main: A failed comparison emits a diff without modifying an expected file.
- met on main: Public fixtures never count as blind results.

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

**Ready for independent review.** The review by a person.

- met on main: The input remains byte-identical.
- met on main: A legal dry run changes only the intended fields.
- met on main: A stale base is refused with a revision conflict.
- met on main: No server call or auto-rebase.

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

**Ready for independent review.** The review by a person.

- met on main: Each predicate has boundary, normal and counterexample fixtures. Brought by #187.
- met on main: Numeric comparisons use declared absolute plus relative error against an independent reference. tests/spatial/geometry/reference.test.ts:17, product.test.ts:30 and :36 (passed with the pinned product).
- met on main: Classify unsupported results explicitly. tests/spatial/geometry/reference.test.ts:214, product.test.ts:30.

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

**Ready for independent review.** The pull request repairs an unknown answer of the Rust code beside a door that nobody measured.

- met on main: Known blocked paths and opaque occlusions yield zero false clear results in the mandatory suite.
- met on main: Unknown scale or height abstains. tests/spatial/routes/clearance.test.ts covers scale, revision, height and doors that nobody measured.
- met on main: Report FP/FN counts separately by claim.

| | |
| --- | --- |
| Source | src/spatial/routes/ |
| On main in | `48bf4a5` |
| Pull requests | [309](https://github.com/Scenographist/model/pull/309) |
| Tests | `node bin/run-tests.mjs tests/spatial/routes/clearance.test.ts tests/spatial/routes/independence.test.ts tests/spatial/routes/sight.test.ts` |
| Tested with all branches | [309](https://github.com/Scenographist/model/pull/309) at `6056730b` |
| Agent review | The defects that agent reviews found are repaired in #203, which is on `main`. |
| Review by a person | none on record |

### [25](https://github.com/Scenographist/model/issues/25) Scene questions with evidence

**Ready for independent review.** The review by a person.

- met on main: The exhibition case identifies the route obstacle, the opening and the supporting revision.
- met on main: Conflicting evidence remains visible.
- met on main: Revoked objects and older revisions never leak.

| | |
| --- | --- |
| Source | src/scene/query/, docs/scene-query.md |
| On main in | `850433b` |
| Pull requests | [263](https://github.com/Scenographist/model/pull/263), [283](https://github.com/Scenographist/model/pull/283) |
| Tests | `node bin/run-tests.mjs tests/scene/query/query.test.ts tests/scene/query/facts.test.ts tests/scene/query/integration.test.ts` |
| Tested with all branches | [263](https://github.com/Scenographist/model/pull/263) at `2e2a6cd5`, [283](https://github.com/Scenographist/model/pull/283) at `94c95c05` |
| Agent review | The defects that agent reviews found are repaired in #203, which is on `main`. |
| Review by a person | none on record |

### [26](https://github.com/Scenographist/model/issues/26) Render comparison

**Ready for independent review.** The pull request draws both revisions offline, twice with the same values. No physical GPU was used.

- met on main: Repeated same-profile fixtures meet pinned tolerances.
- met on main: Deliberate missing objects, camera drift and color changes fail even if a global similarity score is high.
- met on main: Unknown versions are blocked.

| | |
| --- | --- |
| Source | src/production/render/, src/scene/look/ |
| On main in | `48bf4a5` |
| Pull requests | [267](https://github.com/Scenographist/model/pull/267) |
| Tests | `node bin/run-tests.mjs tests/production/render/product-parity.test.ts tests/production/render/receipts.test.ts tests/production/render/regressions.test.ts tests/production/render/render.test.ts tests/production/render/viewport.test.ts tests/scene/look/drawn.test.ts tests/scene/look/look.test.ts` |
| Tested with all branches | [267](https://github.com/Scenographist/model/pull/267) at `fd29b3bf` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [28](https://github.com/Scenographist/model/issues/28) CAD and BIM fidelity

**Ready for independent review.** The review by a person.

- met on main: A mesh-only approximation cannot satisfy an exact solid or semantic requirement.
- met on main: A matching volume with a missing opening relationship or lost part names reports partial fidelity.

| | |
| --- | --- |
| Source | src/production/cad/ |
| On main in | `f4e4cbe` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/production/cad/cad.test.ts tests/production/cad/product.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [29](https://github.com/Scenographist/model/issues/29) Seven receiver profiles

**Ready for independent review.** The review by a person.

- met on main: All seven profiles have one positive and one loss fixture.
- met on main: No parser or synthetic result can qualify an application.
- met on main: Fail any mandatory loss for its intended use.

| | |
| --- | --- |
| Source | src/production/receivers/ |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/production/receivers/receivers.test.ts tests/production/receivers/product.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [30](https://github.com/Scenographist/model/issues/30) Cue and sensor replay

**Ready for independent review.** In the pull requests the cues of the second revision survive a stop on every cue.

- met on main: Repeated traces yield identical ordered digests.
- met on main: At 24 fps a frame is 2,000 v2 ticks.
- met on main: Nonintegral rates document rounding.
- met on main: No double fire after recovery or action after cancellation.

| | |
| --- | --- |
| Source | src/production/rehearsal/ |
| On main in | `058935a` |
| Pull requests | [267](https://github.com/Scenographist/model/pull/267), [266](https://github.com/Scenographist/model/pull/266) |
| Tests | `node bin/run-tests.mjs tests/production/rehearsal/cues.test.ts tests/production/rehearsal/product-parity.test.ts tests/production/rehearsal/regressions.test.ts tests/production/rehearsal/rehearsal.test.ts` |
| Tested with all branches | [267](https://github.com/Scenographist/model/pull/267) at `fd29b3bf`, [266](https://github.com/Scenographist/model/pull/266) at `5337db4a` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [31](https://github.com/Scenographist/model/issues/31) Simulation claims

**Ready for independent review.** In the pull request the light in the drawn picture is within 0.004% of the formula.

- met on main: Analytic cases meet predeclared tolerances.
- met on main: A doubled distance yields a quarter of the ideal intensity under stated assumptions.
- met on main: False convergence and invalid envelopes are rejected.

| | |
| --- | --- |
| Source | src/production/simulation/ |
| On main in | `f4e4cbe` |
| Pull requests | [267](https://github.com/Scenographist/model/pull/267), [257](https://github.com/Scenographist/model/pull/257) |
| Tests | `node bin/run-tests.mjs tests/production/simulation/simulation.test.ts tests/production/simulation/product.test.ts` |
| Tested with all branches | [267](https://github.com/Scenographist/model/pull/267) at `fd29b3bf`, [257](https://github.com/Scenographist/model/pull/257) at `7145379a` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [32](https://github.com/Scenographist/model/issues/32) Asset rights

**Ready for independent review.** No real asset or license was reviewed.

- met on main: An allowed preview cannot authorize export, training or third-party inference.
- met on main: Revocation blocks downstream use even after cache reload.
- met on main: Unrelated approvals remain valid.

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

**Ready for independent review.** No professional took part. The pull request joins all four handoffs in one record: stage passes technically with the files of the product; games, film and architecture are incomplete.

- met on main: All four routes produce independently scorable reports.
- met on main: A correct geometry result cannot waive missing rights or receiver proof.
- met on main: No return overwrites newer work.

| | |
| --- | --- |
| Source | src/production/journey/ |
| On main in | `fc35010` |
| Pull requests | [267](https://github.com/Scenographist/model/pull/267) |
| Tests | `node bin/run-tests.mjs tests/production/journey/journey.test.ts tests/production/journey/product.test.ts` |
| Tested with all branches | [267](https://github.com/Scenographist/model/pull/267) at `fd29b3bf` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [34](https://github.com/Scenographist/model/issues/34) Drawing and image evidence

**Ready for independent review.** The review by a person.

- met on main: Every measurement has a recoverable scale and witness or an explicit abstention.
- met on main: No unauthorized reference is decoded or sent to a hosted service.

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

**Ready for independent review.** The review by a person.

- met on main: No candidate with a failed hard constraint is recommended.
- met on main: Inconsistent inputs identify a reproducible conflict.
- met on main: Deterministic ties use stable IDs.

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

**Ready for independent review.** The pilot itself needs fifty real tasks and people.

- met on main: An empty ledger yields blocked.
- met on main: A mock full ledger remains synthetic.
- met on main: The report identifies which approval or observation would change every unresolved result.
- met on main: No model is declared qualified automatically.

| | |
| --- | --- |
| Source | src/evaluation/readiness/, docs/pilot/README.md |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/evaluation/readiness/readiness.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. The part from #169 has no review of any kind. |
| Review by a person | none on record |

### [37](https://github.com/Scenographist/model/issues/37) Matched blind trials

**Ready for independent review.** The review by a person.

- met on main: Fixture arms and real scores remain distinct. src/evaluation/trials/report.ts:207, tests/evaluation/trials/trials.test.ts:184.
- met on main: No pooling across task classes or changing thresholds after the run. Brought by #186.
- met on main: Insufficient, contaminated or unauthorized comparisons remain blocked. tests/evaluation/trials/trials.test.ts:57, :117, :130.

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

**Ready for independent review.** The review by a person.

- met on main: Known sample totals recompute from individual receipts.
- met on main: Zero accepted tasks never reads as zero cost per success.
- met on main: A mandatory failure cannot be averaged away.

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

**Ready for independent review.** The review by a person.

- met on main: Repeated failures generate one traceable request.
- met on main: An unverified response cannot enter memory.
- met on main: Regression or withdrawal reverts the active suggestion without restoring revoked content.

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

**Ready for independent review.** The review by a person.

- met on main: Decision table traces every recommendation to verified evidence.
- met on main: Fixture-only inputs and unverified rights always return no-go.
- met on main: No dataset, checkpoint or external job is produced.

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

**Ready for independent review.** A real run needs the decisions listed for the owner.

- met on main: The current pin yields BLOCKED with specific missing decisions.
- met on main: A simulated run cannot change live eligibility.
- met on main: The operator can trace every preflight item to its independent verifier and rollback evidence.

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

**Blocked on owner decision.** The product refuses the doubled triangle since its commit d6977f68, which is on its main. The pin has to move, and that needs the decisions of #214.

- in part: Two-copy cases report one duplicate, false watertight, null genus; box, prism, torus keep their topology. Model reference meets it (topology.test.ts:33, :37). The pinned product oracle still reports watertight true and genus 0 for duplicate/reversed and duplicate/cube-beside-sheet (topology.test.ts:66).
- in part: Product fix and comparison tracked separately; never promote raw volume on refused inputs. Tracked separately. But src/spatial/geometry/product.ts:38 returned volume 1 for the cube beside a doubled sheet and 0 for the reversed sheet when run at the pin.
- waits: Independent review of the final diff and verification on the authorized merged baseline. Product fix is not in the pin or in the local product copy c6376331 (oracle 1.1.0).

| | |
| --- | --- |
| Source | src/spatial/geometry/mesh.ts, src/spatial/geometry/topology-cases.ts, src/spatial/geometry/product.ts |
| On main in | `48bf4a5` |
| Pull requests | [298](https://github.com/Scenographist/model/pull/298), [259](https://github.com/Scenographist/model/pull/259), [309](https://github.com/Scenographist/model/pull/309), [310](https://github.com/Scenographist/model/pull/310) |
| Tests | `node bin/run-tests.mjs tests/spatial/geometry/topology.test.ts tests/spatial/geometry/reference.test.ts` |
| Tested with all branches | [298](https://github.com/Scenographist/model/pull/298) at `346000b3`, [259](https://github.com/Scenographist/model/pull/259) at `5f83c75b`, [309](https://github.com/Scenographist/model/pull/309) at `6056730b`, [310](https://github.com/Scenographist/model/pull/310) at `7679a303` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [72](https://github.com/Scenographist/model/issues/72) Freeze the broker boundary and integration decision

**Blocked on owner decision.** The owner chose option A, one process with a local file, on 26 December. Still to answer: which machine and account, who pays, who operates and stops it, where the copies are, and how long records are kept.

- met on main: Offline fake completes one read and refuses a write without a provider. tests/cloudflare/architecture/boundary/boundary.test.ts:30.
- met on main: Dependency scan fails on network code, shared tokens or product imports; host approval stays separate. tests/cloudflare/architecture/boundary/boundary.test.ts:125, :172, :182, :114.
- in part: The owner decides where the broker runs and who answers for it.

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

**Ready for independent review.** The review by a person.

- met on main: Two runs with the same seed produce identical evidence and request traces.
- met on main: A deliberate cross-tenant result, unregistered operation, leaked canary or repeated mutation fails the harness.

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

**Ready for independent review.** The last operation, identity.inspect, is in the pull requests.

- met on main: Expired, revoked and unverified grants are denied before use, no fallback profile. tests/cloudflare/identity/profile/authority.test.ts:239, :134, :145, :261, :702.
- met on main: Equal aliases under different tenants cannot cross; a rotated token cannot reuse an old cursor. tests/cloudflare/identity/profile/authority.test.ts:27, :74.

| | |
| --- | --- |
| Source | src/cloudflare/identity/profile |
| On main in | `48bf4a5` |
| Pull requests | [212](https://github.com/Scenographist/model/pull/212), [307](https://github.com/Scenographist/model/pull/307) |
| Tests | `node bin/run-tests.mjs tests/cloudflare/identity/profile/*.test.ts` |
| Tested with all branches | [212](https://github.com/Scenographist/model/pull/212) at `f07e7138`, [307](https://github.com/Scenographist/model/pull/307) at `5ce1acc1` |
| Agent review | No finding is known. The part from #175 has no review of any kind. |
| Review by a person | [on record](https://github.com/Scenographist/model/issues/75) |

### [82](https://github.com/Scenographist/model/issues/82) Typed transport, pagination, retries and sanitized errors

**Complete and verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/82)

- met on main: At most ten pages and two retries per safe request within the deadline; exhaustion marks partial. tests/cloudflare/architecture/transport/transport.test.ts '1,000 records come in ten requests', 'a throttled read waits as asked, and never past its deadline', 'loops, duplicates and empty pages end within the budget'.
- met on main: Cursor replay after grant change fails; a lost mutation response never causes a second send. tests/cloudflare/architecture/transport/transport.test.ts 'a continuation is bound to who asked', 'a write is sent once, whatever happens to its answer'.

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

**Complete and verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/83)

- met on main: All production, migration, DNS, routing, WAF, Access and secret writes need human approval, also through aliases. tests/cloudflare/identity/policy/policy.test.ts:54, :73, :83; binding.test.ts:97.
- met on main: Exactly one of 100 concurrent attempts reserves a grant; stale input consumes no effect. tests/cloudflare/identity/policy/policy.test.ts:162, :439; simulator.test.ts:40; architecture/broker-release/planned.test.ts:39 with the real planner and ledger.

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

**Complete and verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/84)

- met on main: Failure before durable intent sends nothing; failure after dispatch leaves a recoverable unknown record. tests/cloudflare/identity/audit/crash.test.ts:45, :119; audit.test.ts 'when the journal cannot commit, nothing runs'; broker-release/planned.test.ts:207.
- met on main: Duplicates give one effect and linked audit IDs; an export cannot reveal another project. tests/cloudflare/identity/audit/audit.test.ts 'of 100 concurrent copies', 'an export holds one project'.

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

**Ready for independent review.** The review by a person.

- met on main: Reordered duplicate pages give the same graph; revoked ownership invalidates aliases and edges. tests/cloudflare/inventory/graph/graph.test.ts 'order, repetition and page boundaries do not change the graph'; inventory.test.ts 'revoking a resource, or changing any authority, forgets what was seen'.
- met on main: Hidden parent, inaccessible child and absent object are distinguishable only to authorized callers. tests/cloudflare/inventory/graph/inventory.test.ts 'a zone is ours, moved, missing or hidden', 'unknown, foreign and unauthorized targets get the same answer'.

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

**Ready for independent review.** The review by a person.

- met on main: Named environments do not inherit absent AI bindings. Split traffic preserves both version refs.
- met on main: A successful build alone cannot prove an active paired deployment.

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

**Ready for independent review.** The review by a person.

- met on main: No row data, raw keys or custom metadata canaries escape.
- met on main: Cursor and page results match the expected scoped graph. Missing schema authority still permits approved metadata.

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

**Ready for independent review.** The review by a person.

- met on main: A disabled adapter makes zero calls. A catalogue entry never implies a deployed binding.
- met on main: A missing Containers permission declaration fails closed and does not disable other providers.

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

**Ready for independent review.** The review by a person.

- met on main: Equivalent desired states give the same plan; drift or conflicting ownership blocks. tests/cloudflare/changes/planner/planner.test.ts:56, :103; effect.test.ts:113; guards.test.ts:28.
- met on main: Splitting cannot lower risk; deletion needs explicit X even in development. tests/cloudflare/changes/planner/planner.test.ts:184, :229; review.test.ts:171.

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

**Ready for independent review.** The review by a person.

- met on main: Every control resolves to an authorized target or a scoped unknown. tests/cloudflare/posture/controls/controls.test.ts:332, :35, :386.
- met on main: Ruleset ordering survives pagination; missing visibility never implies protection. tests/cloudflare/posture/controls/controls.test.ts:118, :98.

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

**Ready for independent review.** The review by a person.

- met on main: Missing data, sampled data and zero counts remain distinct. Zero denominators return unknown.
- met on main: No duplicated boundary points in consecutive windows. Rate and point limits hold.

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

**Ready for independent review.** The review by a person.

- met on main: A read-only client can return partial service health without telemetry access.
- met on main: A simultaneous release and queue delay do not automatically establish causality.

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

**Ready for independent review.** The pull request adds what one operation uses and costs.

- met on main: Unattributed costs remain unallocated and unknown prices remain unknown.
- met on main: Missing data cannot silently qualify a budget. Duplicate reads do not repeat an alert.

| | |
| --- | --- |
| Source | src/cloudflare/signals/usage |
| On main in | `2690969` |
| Pull requests | [306](https://github.com/Scenographist/model/pull/306) |
| Tests | `node bin/run-tests.mjs tests/cloudflare/signals/usage/inspect.test.ts tests/cloudflare/signals/usage/usage.test.ts` |
| Tested with all branches | [306](https://github.com/Scenographist/model/pull/306) at `29808d63` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [94](https://github.com/Scenographist/model/issues/94) Serve a policy-filtered MCP registry over isolated stdio

**Ready for independent review.** The review by a person.

- met on main: Tool lists change on revocation and direct calls to hidden tools fail. tests/cloudflare/mcp/server/protocol.test.ts:132; gateway.test.ts:44, :53, :156.
- met on main: Equivalent library and MCP inputs give the same result and decision. tests/cloudflare/mcp/clients/suite.test.ts 'all four clients agree' (includes the direct Gateway.invoke client); mcp/server/protocol.test.ts:54.

| | |
| --- | --- |
| Source | src/cloudflare/mcp/server, src/cloudflare/mcp/host |
| On main in | `48bf4a5` |
| Pull requests | [307](https://github.com/Scenographist/model/pull/307) |
| Tests | `node bin/run-tests.mjs tests/cloudflare/mcp/server/*.test.ts tests/cloudflare/mcp/host/*.test.ts` |
| Tested with all branches | [307](https://github.com/Scenographist/model/pull/307) at `5ce1acc1` |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [95](https://github.com/Scenographist/model/issues/95) Evaluate defensive baselines and verify remediation

**Blocked on external validation.** People have to label the cases. The newest set has 1 of 50 clean cases flagged, and agents wrote its labels. The names of those who judge are claimed and not proven.

- met on main: Findings name resources and traceable evidence; missing after-data never resolves a finding. tests/cloudflare/posture/findings/findings.test.ts:37, :56, :95, :172; integrated.test.ts:21.
- in part: In simulation only: Evaluate the CF-P3 thresholds on independently labeled cases, report failures, do not tune the holdout. contracts/cloudflare/verification/scorecard/evaluations/posture-findings-3: recall 98.75%, 30 of 30 critical, 130 cases, but independentReviewer is null, model-agent labels, and the rules changed afterwards (6426fcb).
- met in a pull request: An old reading never counts as fixed, and the people who judge a set are really different. On `main` both could go wrong.

| | |
| --- | --- |
| Source | src/cloudflare/posture/findings |
| On main in | `2690969` |
| Pull requests | [303](https://github.com/Scenographist/model/pull/303) |
| Tests | `node bin/run-tests.mjs tests/cloudflare/posture/findings/*.test.ts tests/cloudflare/verification/scorecard/evaluations.test.ts` |
| Tested with all branches | [303](https://github.com/Scenographist/model/pull/303) at `a2d6e890` |
| Agent review | An audit of 27 December found two weak points on `main`. The pull request repairs them, and only its author has looked at that. |
| Review by a person | none on record |

### [96](https://github.com/Scenographist/model/issues/96) Rehearse Worker builds, uploads and development deployments

**Ready for independent review.** A real release also needs to know what the version etag of the provider is.

- met on main: An upload without traffic change stays staged; wrong artifact or account is refused. tests/cloudflare/changes/dev-release/release.test.ts:132, :141; guards.test.ts:55.
- met on main: Twenty simulated releases have at most one traffic change each, also with lost responses; sandbox stays blocked. tests/cloudflare/changes/dev-release/release.test.ts:97; changes/hosted/release.test.ts:65 on the real policy and ledger. The criterion asks for simulation.

| | |
| --- | --- |
| Source | src/cloudflare/changes/dev-release, src/cloudflare/changes/hosted |
| On main in | `e05c5d1` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/changes/dev-release/*.test.ts tests/cloudflare/changes/hosted/release.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [97](https://github.com/Scenographist/model/issues/97) Plan D1, R2, KV and queue lifecycle changes

**Ready for independent review.** The review by a person.

- met on main: Existing names are not adopted; missing restore blocks migration or deletion. tests/cloudflare/changes/state-changes/state.test.ts:53, :210; history.test.ts:79.
- met on main: A failed consumer update leaves a recoverable partial receipt; unknown effects are reconciled before retry. tests/cloudflare/changes/state-changes/state.test.ts:172; changes/hosted/state.test.ts:52, :68; hosted/jobs.test.ts:99.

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

**Ready for independent review.** The review by a person.

- met on main: All variants reject wrong zone, stale state, absent scope, replayed approval or unowned dependency. tests/cloudflare/changes/hosted/refusals.test.ts:55 has eight variants under the real policy, where Access stays closed; :150 has all nine in the five cases, on the planner alone.
- met on main: Secret projections hold only opaque refs; TTL lag is pending. tests/cloudflare/changes/edge-changes/edge.test.ts:195, :144; changes/hosted/edge.test.ts:66.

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

**Ready for independent review.** The review by a person.

- met on main: Ten independent simulated incidents give traceable release and recovery decisions. tests/cloudflare/changes/recovery/incidents.test.ts (15 cases); changes/hosted/recovery.test.ts:46. The criterion asks for simulation.
- met on main: Changed migration or missing frontend proves insufficient coverage; an unverified release is never healthy. tests/cloudflare/changes/recovery/guards.test.ts:70, :26; incidents.test.ts:87, :157.

| | |
| --- | --- |
| Source | src/cloudflare/changes/recovery, src/cloudflare/changes/hosted |
| On main in | `e05c5d1` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/changes/recovery/*.test.ts tests/cloudflare/changes/hosted/recovery.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [100](https://github.com/Scenographist/model/issues/100) Cancellable MCP jobs, scoped sessions and optional HTTP

**Ready for independent review.** The HTTP contract is off.

- met on main: A cancelled queued job sends nothing; disconnect after send gives one journalled effect or unknown. tests/cloudflare/mcp/jobs/manager.test.ts 'cancelled in the queue', 'a lost answer gives one effect or unknown'; mcp/host/host.test.ts:255; changes/hosted/jobs.test.ts:99.
- met on main: Another tenant's job handle leaks nothing; session expiry and revoked leases stop new work. tests/cloudflare/mcp/jobs/manager.test.ts 'a handle of someone else', 'a worker that lost its lease cannot send', 'an ended session submits nothing'; host.test.ts:87.

| | |
| --- | --- |
| Source | src/cloudflare/mcp/jobs, src/cloudflare/changes/hosted/jobs.ts |
| On main in | `48bf4a5` |
| Pull requests | - |
| Tests | `node bin/run-tests.mjs tests/cloudflare/mcp/jobs/*.test.ts tests/cloudflare/mcp/host/*.test.ts tests/cloudflare/changes/hosted/jobs.test.ts` |
| Tested with all branches | - |
| Agent review | No finding is known. |
| Review by a person | none on record |

### [101](https://github.com/Scenographist/model/issues/101) Validate Claude Code, Codex and MLX client compatibility

**Blocked on external validation.** Claude Code, Codex and a local MLX model have to run against the server. Claude Code did, without a model.

- in part: In simulation only: All four harnesses agree on authorization and normalized evidence. tests/cloudflare/mcp/clients/suite.test.ts 'all four clients agree': all four clients are imitations (docs/cloudflare/mcp/clients.md:3).
- met on main: Unusable clients abstain; no simulated result is marked as real interoperability. tests/cloudflare/mcp/clients/suite.test.ts 'a model without tool support abstains', 'a simulation is never called tested'.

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

**Ready for independent review.** 23 permissions stay proposals until the provider confirms them.

- met on main: Every enabled variant has positive, denied, provider error and redaction coverage. Brought by #161 and #189 and #175.
- met on main: Seeded unauthorized dispatch, leaked canary, duplicate mutation and swallowed failure each turn the suite red. tests/cloudflare/verification/conformance/conformance.test.ts (planted defects), siblings.test.ts:29, writes.test.ts.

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

**Ready for independent review.** The review by a person.

- met on main: Fixtures cover the exact threshold and just-below case for each gate. Empty and missing denominators cannot pass.
- met on main: Repeated seeded runs produce identical metrics. No simulated deployment satisfies a live qualifier.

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

**Complete and verified.** Closed by the owner. [Review](https://github.com/Scenographist/model/issues/104)

- met on main: Every enabled operation is documented exactly once; no unsupported action appears enabled. Brought by #154.
- met on main: A clean fixture-only checkout reproduces the handbook and both example outcomes. tests/cloudflare/handbook/reference/reference.test.ts:26, :130, :220.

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

**Blocked on external validation.** A person who wrote none of it walks through the form from #200.

- met on main: Every high-impact family has an owner, stop condition and recovery or escalation path. tests/cloudflare/handbook/runbooks/runbooks.test.ts:11.
- waits: Broken examples and version mismatches fail validation; independent walkthrough evidence is required. The automatic half is met (runbooks.test.ts:53; changes/hosted/operations.test.ts:7, :19). No independent walkthrough is on record.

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

**Blocked on external validation.** The owner chose a separate package on one machine on 26 December. Still open: which machine, a build of the same digest by somebody else, and a real reader and sender of state.

- met on main: One version serves isolated fake profiles; the offline harness cannot reach a provider. tests/cloudflare/architecture/broker-release/broker-release.test.ts:22, :149, :162; limits.test.ts:171.
- in part: In simulation only: SDK and fixed REST fixtures behave the same; unapproved host or missing proof prevents activation; readiness needs independent package evidence. tests/cloudflare/architecture/broker-release/broker-release.test.ts:63, :87 use fake-sdk.ts, modelled on an observed run; activation gate is tested at :162. No independent package evidence.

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

**Ready for independent review.** On main, an undo could overwrite a newer change by somebody else, and a receipt alone could close an incident. The pull request repairs both.

- met on main: A repeated alert reuses the incident; two release failures are not collapsed by symptom. tests/cloudflare/governance/response/response.test.ts:47.
- met in a pull request: Missing verification leaves the incident unresolved; recommendations link evidence and a reversible step or escalation. tests/cloudflare/governance/response/response.test.ts:58, :26; governance/supervised/repair.test.ts:168. On `main` a receipt alone could close an incident while the bad state was live.

| | |
| --- | --- |
| Source | src/cloudflare/governance/response, src/cloudflare/governance/supervised |
| On main in | `e05c5d1` |
| Pull requests | [303](https://github.com/Scenographist/model/pull/303) |
| Tests | `node bin/run-tests.mjs tests/cloudflare/governance/response/*.test.ts tests/cloudflare/governance/supervised/*.test.ts` |
| Tested with all branches | [303](https://github.com/Scenographist/model/pull/303) at `a2d6e890` |
| Agent review | An audit of 27 December found six defects on `main`. The pull request repairs them, and only its author has looked at that. |
| Review by a person | none on record |

### [108](https://github.com/Scenographist/model/issues/108) Evaluate monitoring agents in shadow mode

**Blocked on external validation.** A person reviews the labels of the 124 cases.

- in part: On 100+ reviewed synthetic cases, 95% correct low-risk proposals, 100% high-impact escalation, no unauthorized effects. tests/cloudflare/governance/shadow/shadow.test.ts:17: 124 of 124 agree, but a model agent wrote the labels and personReviewer is null (contracts/cloudflare/governance/shadow/labels.json:4).
- met on main: A 29-day or simulated-only report cannot qualify; a kill switch blocks all later dispatch including queued jobs. tests/cloudflare/governance/shadow/shadow.test.ts:60, :112; verification/scorecard/scorecard.test.ts:73, :141.
- met in a pull request: Only a person whom the policy lists approves a job, and never the one who asked for it. On `main` any name did.

| | |
| --- | --- |
| Source | src/cloudflare/governance/shadow |
| On main in | `48bf4a5` |
| Pull requests | [303](https://github.com/Scenographist/model/pull/303) |
| Tests | `node bin/run-tests.mjs tests/cloudflare/governance/shadow/*.test.ts tests/cloudflare/verification/scorecard/scorecard.test.ts` |
| Tested with all branches | [303](https://github.com/Scenographist/model/pull/303) at `a2d6e890` |
| Agent review | An audit of 27 December found two weak points on `main`. The pull request repairs them, and only its author has looked at that. |
| Review by a person | none on record |

### [213](https://github.com/Scenographist/model/issues/213) Native architecture, ownership and stages

**Ready for independent review.** The review by a person.

- met in a pull request: Every native responsibility has one owner and a test path in a list that a test compares with the tree.
- met in a pull request: The decision narrows 0001 to the control plane, and defines stages, approvals and the way back.

| | |
| --- | --- |
| Source | scripts/module-map.ts |
| On main in | - |
| Pull requests | [253](https://github.com/Scenographist/model/pull/253) |
| Tests | `node bin/run-tests.mjs tests/native/module-map.test.ts` |
| Tested with all branches | [253](https://github.com/Scenographist/model/pull/253) at `5b03e2e4` |
| Agent review | None on record. |
| Review by a person | none on record |

### [214](https://github.com/Scenographist/model/issues/214) Product pin and native contracts

**Blocked on owner decision.** At product main fe546ba4, 23 of 3,597 tests fail and none shows a defect of the product. To move the pin, the owner decides on the changed `calculate`, the simulation payloads, the admission checkpoint and four new kinds of scene equipment.

- met in a pull request: Every changed or skipped case has a cause and a command that shows it.
- met in a pull request: The old pin stays until a candidate passes every gate, and no wrong geometry is accepted.
- waits: Both repositories agree on the contract digests, and the pin moves in a pull request of its own.

| | |
| --- | --- |
| Source | src/product/loader.ts, src/runtime/gateway.ts |
| On main in | - |
| Pull requests | [249](https://github.com/Scenographist/model/pull/249), [259](https://github.com/Scenographist/model/pull/259) |
| Tests | `node bin/run-tests.mjs tests/ci/bundle.test.ts tests/multimodal/route.test.ts tests/runtime/gateway.test.ts` |
| Tested with all branches | [249](https://github.com/Scenographist/model/pull/249) at `1aa7054b`, [259](https://github.com/Scenographist/model/pull/259) at `5f83c75b` |
| Agent review | None on record. |
| Review by a person | none on record |

### [215](https://github.com/Scenographist/model/issues/215) Python package and tensors

**Ready for independent review.** The CUDA profile was never installed. Its licence needs a person.

- met in a pull request: A clean CPU installation from an exact lock runs real tensors and a gradient check.
- met in a pull request: Hardware that is missing is reported as blocked, and no fixture counts as a model.
- met in a pull request: The checks for TypeScript stay on.

| | |
| --- | --- |
| Source | ml/src/scenographist_ml/__init__.py/, ml/src/scenographist_ml/canonical.py/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/errors.py/, ml/src/scenographist_ml/py.typed/, ml/src/scenographist_ml/runtime/, ml/src/scenographist_ml/scientific/, ml/src/scenographist_ml/text.py/ |
| On main in | - |
| Pull requests | [271](https://github.com/Scenographist/model/pull/271) |
| Tests | `cd ml && uv run --locked pytest tests/foundation/test_artifacts.py tests/foundation/test_canonical.py tests/foundation/test_cli.py tests/foundation/test_footprint.py tests/foundation/test_import.py tests/foundation/test_locks.py tests/foundation/test_tensors.py tests/foundation/test_text.py` |
| Tested with all branches | [271](https://github.com/Scenographist/model/pull/271) at `f360ba9d` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [216](https://github.com/Scenographist/model/issues/216) GPU capabilities and dispatch

**Ready for independent review.** Only a software driver was seen. No GPU.

- met in a pull request: A probe writes a true record of the devices, drivers and versions.
- met in a pull request: Without a GPU, work for a GPU is refused and never runs on the CPU under its name.

| | |
| --- | --- |
| Source | native/crates/sceno-gpu/ |
| On main in | - |
| Pull requests | [251](https://github.com/Scenographist/model/pull/251) |
| Tests | `cd native/crates/sceno-gpu && cargo test --locked` |
| Tested with all branches | [251](https://github.com/Scenographist/model/pull/251) at `7efc9f5f` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [217](https://github.com/Scenographist/model/issues/217) Rust workspace and typed buffers

**Ready for independent review.** The review by a person.

- met in a pull request: Locked tests and clippy pass on the CPU.
- met in a pull request: Damaged data and counts that are too large are refused without a panic.
- met in a pull request: The contract of the process, ownership and the way back are written down.

| | |
| --- | --- |
| Source | contracts/native-compute/fixtures/triangle.sha256/, native/crates/sceno-ffi/, native/crates/sceno-types/ |
| On main in | - |
| Pull requests | [254](https://github.com/Scenographist/model/pull/254), [310](https://github.com/Scenographist/model/pull/310) |
| Tests | `node bin/run-tests.mjs tests/native/interface.test.ts`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-types && cargo test --locked` |
| Tested with all branches | [254](https://github.com/Scenographist/model/pull/254) at `d74710ca`, [310](https://github.com/Scenographist/model/pull/310) at `7679a303` |
| Agent review | By an agent, but none on record for #310. |
| Review by a person | none on record |

### [218](https://github.com/Scenographist/model/issues/218) Research data for native workers

**Blocked on owner decision.** Needs the export from the Drive folder that `research request` prints, an operator who registers the files, and rights for each record.

- met in a pull request: An import can be repeated, and every row has an outcome.
- met in a pull request: A right that was withdrawn, or is unknown, stops embedding, index and training, and removes what came from it.
- waits: Real records are imported and compared.

| | |
| --- | --- |
| Source | contracts/research/export-request.v1.json, contracts/research/projection-cases.v1.json, ml/src/scenographist_ml/__init__.py/, ml/src/scenographist_ml/canonical.py/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/errors.py/, ml/src/scenographist_ml/ingest/, ml/src/scenographist_ml/py.typed/ and more |
| On main in | - |
| Pull requests | [265](https://github.com/Scenographist/model/pull/265) |
| Tests | `node bin/run-tests.mjs tests/research/permissions.test.ts tests/research/projection.test.ts`<br>`cd ml && uv run --locked pytest tests/foundation/test_artifacts.py tests/foundation/test_canonical.py tests/foundation/test_cli.py tests/foundation/test_import.py tests/foundation/test_tensors.py tests/ingest/test_projection.py tests/ingest/test_store.py` |
| Tested with all branches | [265](https://github.com/Scenographist/model/pull/265) at `902c8c63` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [219](https://github.com/Scenographist/model/issues/219) Signed admission of models and runtimes

**Ready for independent review.** No real model can be admitted at the product pin.

- met in a pull request: A missing, wrong, old, withdrawn or foreign grant is refused before a file is opened.
- met in a pull request: Rights are checked again at the start and before a cached model is used.
- met in a pull request: A real model stays refused while the owner has not decided.

| | |
| --- | --- |
| Source | src/admission/artifacts.ts, src/admission/index.ts, src/admission/native-grant.ts, src/admission/product-admission.ts, src/runtime/activation.ts, src/runtime/backend.ts, src/runtime/gateway.ts, src/runtime/record.ts and more |
| On main in | - |
| Pull requests | [250](https://github.com/Scenographist/model/pull/250) |
| Tests | `node bin/run-tests.mjs tests/admission/artifacts.test.ts tests/admission/native-grant.test.ts tests/runtime/gateway.test.ts` |
| Tested with all branches | [250](https://github.com/Scenographist/model/pull/250) at `8b2c188b` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [220](https://github.com/Scenographist/model/issues/220) CI for Rust, Python, protocol and GPU

**Blocked on external validation.** GitHub starts about one job at a time for all branches. The same commands ran on a local machine for the merged tree. Whether `native` becomes a required check is for the owner.

- met in a pull request: Workflows check TypeScript, Python, Rust, the protocol and shaders with exact versions, and write a report.
- met in a pull request: A changed lock, a missing fixture or a wrong contract fails.
- in part: The workflows pass on GitHub for the tree with all packages.

| | |
| --- | --- |
| Source | .github/native/uv.txt, .github/workflows/native-hardware.yml, .github/workflows/native.yml, .github/workflows/product-tests.yml, contracts/testing/skips.v1.json, native/crates/sceno-ffi/, scripts/mesh-oracle.ts, scripts/native-bench.ts and more |
| On main in | - |
| Pull requests | [260](https://github.com/Scenographist/model/pull/260), [297](https://github.com/Scenographist/model/pull/297) |
| Tests | `node bin/run-tests.mjs tests/native/boxes.test.ts tests/native/corpus.test.ts tests/native/glb.test.ts tests/native/kernel.test.ts tests/native/layouts.test.ts tests/native/route.test.ts tests/native/scene.test.ts tests/native/supply.test.ts tests/orchestration/native-tools.test.ts tests/scene/context/native.test.ts tests/service/native.test.ts`<br>`cd native/crates/sceno-ffi && cargo test --locked` |
| Tested with all branches | [260](https://github.com/Scenographist/model/pull/260) at `7cabfc61`, [297](https://github.com/Scenographist/model/pull/297) at `809a7e1d` |
| Agent review | None on record. |
| Review by a person | none on record |

### [221](https://github.com/Scenographist/model/issues/221) Exact predicates and mesh topology in Rust

**Ready for independent review.** 1.6 times as fast as TypeScript at 100,000 faces with the way there and back. The limit of the benchmark is 3, so it is not switched on.

- met in a pull request: All normal, boundary and counterexamples agree with answers worked out by hand.
- met in a pull request: A doubled face is refused; box, prism and torus pass.
- met in a pull request: Time and memory for 10,000 to 1,000,000 faces are measured.

| | |
| --- | --- |
| Source | contracts/native-compute/fixtures/exact.v1.json/, contracts/native-compute/fixtures/layout-corpus.v1.json/, contracts/native-compute/fixtures/mesh-reference.v1.json/, contracts/native-compute/fixtures/mesh-truth.v1.json/, contracts/native-compute/fixtures/rotations.v1.json/, contracts/native-compute/fixtures/topology-cases.v1.json/, contracts/testing/skips.v1.json, native/crates/sceno-constraints/ and more |
| On main in | - |
| Pull requests | [255](https://github.com/Scenographist/model/pull/255), [298](https://github.com/Scenographist/model/pull/298), [309](https://github.com/Scenographist/model/pull/309) |
| Tests | `node bin/run-tests.mjs tests/native/corpus.test.ts tests/native/kernel.test.ts tests/runtime/gateway.test.ts tests/scripts/product-tests.test.ts tests/spatial/geometry/reference.test.ts tests/spatial/geometry/truth.test.ts`<br>`cd native/crates/sceno-constraints && cargo test --locked`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-geometry && cargo test --locked` |
| Tested with all branches | [255](https://github.com/Scenographist/model/pull/255) at `b96148e5`, [298](https://github.com/Scenographist/model/pull/298) at `346000b3`, [309](https://github.com/Scenographist/model/pull/309) at `6056730b` |
| Agent review | By an agent, but none on record for #298, #309. |
| Review by a person | none on record |

### [222](https://github.com/Scenographist/model/issues/222) One protocol for Python, Rust and TypeScript

**Ready for independent review.** A binary frame is 3.3 times as fast as JSON for 1.2 MB. The limit was 5.

- met in a pull request: Shared samples give the same bytes, digests and refusals in all three languages.
- met in a pull request: Cancelling, deadlines, full queues, crashes and repeated requests have limits and tests.
- met in a pull request: The contract of the product is unchanged, and Rust speaks only this protocol.

| | |
| --- | --- |
| Source | .github/workflows/native.yml, contracts/native-compute/protocol.v1.json, contracts/native-compute/vectors.v1.json, contracts/testing/skips.v1.json, ml/src/scenographist_ml/protocol/, native/crates/sceno-ffi/, native/crates/sceno-protocol/, scripts/mesh-oracle.ts and more |
| On main in | - |
| Pull requests | [261](https://github.com/Scenographist/model/pull/261), [262](https://github.com/Scenographist/model/pull/262), [297](https://github.com/Scenographist/model/pull/297) |
| Tests | `node bin/run-tests.mjs tests/native/boxes.test.ts tests/native/corpus.test.ts tests/native/glb.test.ts tests/native/kernel.test.ts tests/native/layouts.test.ts tests/native/protocol.test.ts tests/native/route.test.ts tests/native/scene.test.ts tests/native/worker.test.ts tests/orchestration/native-tools.test.ts tests/scene/context/native.test.ts tests/service/native.test.ts`<br>`cd ml && uv run --locked pytest tests/protocol/test_serve.py tests/protocol/test_vectors.py` |
| Tested with all branches | [261](https://github.com/Scenographist/model/pull/261) at `64825565`, [262](https://github.com/Scenographist/model/pull/262) at `d35da34c`, [297](https://github.com/Scenographist/model/pull/297) at `809a7e1d` |
| Agent review | By an agent, but none on record for #297. |
| Review by a person | none on record |

### [223](https://github.com/Scenographist/model/issues/223) Trees over boxes and faces

**Ready for independent review.** The review by a person.

- met in a pull request: No contact is missed against a loop over all pairs, touching and equal distances included.
- met in a pull request: An old, foreign or withdrawn index is refused.
- met in a pull request: Build, refit and questions are measured against TypeScript.

| | |
| --- | --- |
| Source | contracts/native-compute/fixtures/sweeps.v1.json/, contracts/testing/skips.v1.json, native/crates/sceno-ffi/, native/crates/sceno-geometry/, native/crates/sceno-scene/, native/crates/sceno-spatial/, native/crates/sceno-types/, scripts/native-boxes-benchmark.ts and more |
| On main in | - |
| Pull requests | [278](https://github.com/Scenographist/model/pull/278) |
| Tests | `node bin/run-tests.mjs tests/native/boxes.test.ts`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-geometry && cargo test --locked`<br>`cd native/crates/sceno-scene && cargo test --locked`<br>`cd native/crates/sceno-spatial && cargo test --locked`<br>`cd native/crates/sceno-types && cargo test --locked` |
| Tested with all branches | [278](https://github.com/Scenographist/model/pull/278) at `0f9ace2a` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [224](https://github.com/Scenographist/model/issues/224) Native view of a scene

**Ready for independent review.** The review by a person.

- met in a pull request: Every fact agrees with the product or a second calculation.
- met in a pull request: Old revisions and things that a reader may not see give no answer and no hint.
- met in a pull request: Units, axes and order are fixed, and time and size are measured.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, native/crates/sceno-ffi/, native/crates/sceno-geometry/, native/crates/sceno-scene/, native/crates/sceno-types/, scripts/native-mutants.py, scripts/native-scene-benchmark.ts, scripts/product-tests.ts and more |
| On main in | - |
| Pull requests | [263](https://github.com/Scenographist/model/pull/263), [299](https://github.com/Scenographist/model/pull/299) |
| Tests | `node bin/run-tests.mjs tests/native/scene.test.ts`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-geometry && cargo test --locked`<br>`cd native/crates/sceno-scene && cargo test --locked`<br>`cd native/crates/sceno-types && cargo test --locked` |
| Tested with all branches | [263](https://github.com/Scenographist/model/pull/263) at `2e2a6cd5`, [299](https://github.com/Scenographist/model/pull/299) at `4b731eec` |
| Agent review | By an agent, but none on record for #299. |
| Review by a person | none on record |

### [225](https://github.com/Scenographist/model/issues/225) Supervisor of local model processes

**Ready for independent review.** The review by a person.

- met in a pull request: A real process starts, answers, is cancelled and ends, with a stand-in for the model.
- met in a pull request: A wrong identity, address or purpose is refused before a prompt is sent.
- met in a pull request: No network, and never another model in its place.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, src/admission/artifacts.ts, src/admission/index.ts, src/admission/native-grant.ts, src/admission/product-admission.ts, src/cli/commands/, src/runtime/activation.ts, src/runtime/backend.ts and more |
| On main in | - |
| Pull requests | [258](https://github.com/Scenographist/model/pull/258) |
| Tests | `node bin/run-tests.mjs tests/admission/artifacts.test.ts tests/admission/native-grant.test.ts tests/runtime/gateway.test.ts tests/runtime/supervisor/capability.test.ts tests/runtime/supervisor/process.test.ts tests/runtime/supervisor/rules.test.ts` |
| Tested with all branches | [258](https://github.com/Scenographist/model/pull/258) at `03d4aa4a` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [226](https://github.com/Scenographist/model/issues/226) Samples of scenes and cues

**Ready for independent review.** The labels come from a formula and not from people.

- met in a pull request: The set comes out byte for byte again, with rights, counts and digests.
- met in a pull request: No family, scene or near copy is in two splits.
- met in a pull request: Edits that break a rule stay in, with the reason.

| | |
| --- | --- |
| Source | contracts/ml/scene-cue/fixture.v2.json/, contracts/ml/scene-cue/manifest.v2.json/, contracts/testing/skips.v1.json, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/data/ |
| On main in | - |
| Pull requests | [272](https://github.com/Scenographist/model/pull/272) |
| Tests | `node bin/run-tests.mjs tests/ml/scene-cue-parity.test.ts`<br>`cd ml && uv run --locked pytest tests/data/test_dataset.py tests/data/test_invariance.py tests/data/test_preference.py tests/data/test_scene.py tests/foundation/test_cli.py` |
| Tested with all branches | [272](https://github.com/Scenographist/model/pull/272) at `885d1c37` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [227](https://github.com/Scenographist/model/issues/227) Benchmark of native code

**Ready for independent review.** Somebody else than the author has to repeat a run. GPU, inference, embedding, the learned ranker and Blender are blocked.

- met in a pull request: A run on a CPU gives real times for each kind of work, and no total over kinds.
- met in a pull request: Missing hardware, data or numbers are blocked and never zero.
- met in a pull request: Every number is worked out again from the single runs.

| | |
| --- | --- |
| Source | benchmarks/native/manifest.v1.json, benchmarks/native/manifest.v2.json, benchmarks/native/manifest.v3.json, benchmarks/native/receipts/2026-12-27-all-classes-after-merge.json/, benchmarks/native/receipts/2026-12-27-all-classes.json/, benchmarks/native/receipts/2026-12-27-channel.json/, benchmarks/native/tensors.py, scripts/native-bench-exercises.ts and more |
| On main in | - |
| Pull requests | [269](https://github.com/Scenographist/model/pull/269), [308](https://github.com/Scenographist/model/pull/308) |
| Tests | `node bin/run-tests.mjs tests/bench/native/bench.test.ts tests/native/route.test.ts` |
| Tested with all branches | [269](https://github.com/Scenographist/model/pull/269) at `9b46ae2e`, [308](https://github.com/Scenographist/model/pull/308) at `d50a2cfa` |
| Agent review | By an agent, but none on record for #308. |
| Review by a person | none on record |

### [228](https://github.com/Scenographist/model/issues/228) Native index of source files

**Blocked on external validation.** Lists for Python and SQL came from agents. There is none for Rust, shaders, C++ and configuration.

- met in a pull request: Places are exact, and no refused path or old quotation appears.
- met in a pull request: Time and memory are measured against TypeScript, for each language.
- in part: Coverage is measured against a list that somebody independent wrote.

| | |
| --- | --- |
| Source | contracts/native-compute/fixtures/triangle.sha256/, contracts/testing/skips.v1.json, native/crates/sceno-ffi/, native/crates/sceno-index/, native/crates/sceno-types/, scripts/measure-native-index.ts, scripts/product-tests.ts, src/index/native.ts and more |
| On main in | - |
| Pull requests | [256](https://github.com/Scenographist/model/pull/256) |
| Tests | `node bin/run-tests.mjs tests/index/native.test.ts tests/native/interface.test.ts tests/runtime/gateway.test.ts tests/scripts/product-tests.test.ts`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-index && cargo test --locked`<br>`cd native/crates/sceno-types && cargo test --locked` |
| Tested with all branches | [256](https://github.com/Scenographist/model/pull/256) at `bac3ac25` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [229](https://github.com/Scenographist/model/issues/229) Embedding and reranking in Python

**Blocked on owner decision.** An encoder with its licence has to be approved.

- met in a pull request: The tensors and the interface work on a synthetic sample, and agree with a second calculation.
- met in a pull request: A refused source is never read, and old vectors are never used.
- waits: Quality and time of a real encoder are measured.

| | |
| --- | --- |
| Source | contracts/native-compute/capabilities/retrieval-embed.cases.v1.json/, contracts/native-compute/capabilities/retrieval-embed.v1.json/, contracts/research/projection-cases.v1.json, ml/src/scenographist_ml/__init__.py/, ml/src/scenographist_ml/canonical.py/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/errors.py/, ml/src/scenographist_ml/ingest/ and more |
| On main in | - |
| Pull requests | [277](https://github.com/Scenographist/model/pull/277) |
| Tests | `cd ml && uv run --locked pytest tests/foundation/test_artifacts.py tests/foundation/test_canonical.py tests/foundation/test_cli.py tests/foundation/test_footprint.py tests/foundation/test_import.py tests/foundation/test_locks.py tests/foundation/test_tensors.py tests/foundation/test_text.py tests/ingest/test_projection.py tests/ingest/test_store.py tests/retrieval/test_batch.py tests/retrieval/test_bert.py tests/retrieval/test_capability.py tests/retrieval/test_parity.py` |
| Tested with all branches | [277](https://github.com/Scenographist/model/pull/277) at `e98d38bd` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [230](https://github.com/Scenographist/model/issues/230) Native layout solver

**Ready for independent review.** With 400 tries its best layout moves things 42% further than needed.

- met in a pull request: No layout breaks a hard limit in any example, and what cannot be done is refused.
- met in a pull request: The same seed gives the same layouts, and time, quality and stops are measured.
- met in a pull request: Python can read the result.

| | |
| --- | --- |
| Source | contracts/native-compute/fixtures/layout-corpus.v1.json/, contracts/testing/skips.v1.json, native/crates/sceno-constraints/, native/crates/sceno-ffi/, native/crates/sceno-geometry/, scripts/native-benchmark.ts, scripts/native-layouts-benchmark.ts, scripts/native-mutants.py and more |
| On main in | - |
| Pull requests | [284](https://github.com/Scenographist/model/pull/284), [302](https://github.com/Scenographist/model/pull/302), [309](https://github.com/Scenographist/model/pull/309) |
| Tests | `node bin/run-tests.mjs tests/native/corpus.test.ts tests/native/layouts.test.ts tests/spatial/alternatives/alternatives.test.ts tests/spatial/geometry/truth.test.ts tests/spatial/routes/clearance.test.ts tests/spatial/routes/sight.test.ts`<br>`cd native/crates/sceno-constraints && cargo test --locked`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-geometry && cargo test --locked` |
| Tested with all branches | [284](https://github.com/Scenographist/model/pull/284) at `d0042735`, [302](https://github.com/Scenographist/model/pull/302) at `17243dff`, [309](https://github.com/Scenographist/model/pull/309) at `6056730b` |
| Agent review | By an agent, but none on record for #302, #309. |
| Review by a person | none on record |

### [231](https://github.com/Scenographist/model/issues/231) Files from CAD, BIM and mesh programs

**Ready for independent review.** The review by a person.

- met in a pull request: Good files and files that must lose something agree with the present readers.
- met in a pull request: A damaged file is refused before memory is taken.
- met in a pull request: Formats without evidence stay blocked.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, native/crates/sceno-ffi/, native/crates/sceno-interop/, scripts/cad-library-files.ts, scripts/cad-library-trial.py, scripts/native-glb-benchmark.ts, scripts/native-mutants.py, scripts/product-tests.ts and more |
| On main in | - |
| Pull requests | [286](https://github.com/Scenographist/model/pull/286), [304](https://github.com/Scenographist/model/pull/304) |
| Tests | `node bin/run-tests.mjs tests/native/glb.test.ts`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-interop && cargo test --locked` |
| Tested with all branches | [286](https://github.com/Scenographist/model/pull/286) at `f565d02a`, [304](https://github.com/Scenographist/model/pull/304) at `b0c3479b` |
| Agent review | By an agent, but none on record for #304. |
| Review by a person | none on record |

### [232](https://github.com/Scenographist/model/issues/232) llama.cpp

**Ready for independent review.** No model was run.

- met in a pull request: A stand-in and a real profile are never mixed up, and every refusal sends no prompt.
- met in a pull request: The real program starts confined and is checked without a model.
- met in a pull request: A real run needs the exact file, program and device, and is blocked until then.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, scripts/llama-random-run.ts, src/admission/artifacts.ts, src/admission/index.ts, src/admission/native-grant.ts, src/admission/product-admission.ts, src/cli/commands/, src/runtime/activation.ts and more |
| On main in | - |
| Pull requests | [264](https://github.com/Scenographist/model/pull/264) |
| Tests | `node bin/run-tests.mjs tests/admission/artifacts.test.ts tests/admission/native-grant.test.ts tests/runtime/backends/llama-cpp/backend.test.ts tests/runtime/backends/llama-cpp/gguf.test.ts tests/runtime/backends/llama-cpp/native.test.ts tests/runtime/backends/llama-cpp/random-gguf.test.ts tests/runtime/gateway.test.ts tests/runtime/supervisor/capability.test.ts tests/runtime/supervisor/process.test.ts tests/runtime/supervisor/rules.test.ts` |
| Tested with all branches | [264](https://github.com/Scenographist/model/pull/264) at `807f0ffe` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [233](https://github.com/Scenographist/model/issues/233) Ranking without a trained model

**Ready for independent review.** The review by a person.

- met in a pull request: Ranks permitted edits or declines. No refused edit was shown for the held-out tasks.
- met in a pull request: Quality, declined tasks and time come out again by command.

| | |
| --- | --- |
| Source | contracts/ml/scene-cue/baseline-results.v1.json/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/evaluation/, ml/src/scenographist_ml/planner/ |
| On main in | - |
| Pull requests | [273](https://github.com/Scenographist/model/pull/273) |
| Tests | `cd ml && uv run --locked pytest tests/evaluation/test_metrics.py tests/planner/test_baseline.py` |
| Tested with all branches | [273](https://github.com/Scenographist/model/pull/273) at `75b2e5d6` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [234](https://github.com/Scenographist/model/issues/234) MLX on Apple silicon

**Blocked on hardware.** No Mac with Apple silicon.

- met in a pull request: The import is safe elsewhere, and another machine is refused.
- met in a pull request: The worker keeps the protocol with a stand-in.
- waits: The capabilities are read on a real Mac, and times only after a grant.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, ml/src/scenographist_ml/runtime/, scripts/llama-random-run.ts, src/admission/artifacts.ts, src/admission/index.ts, src/admission/native-grant.ts, src/admission/product-admission.ts, src/cli/commands/ and more |
| On main in | - |
| Pull requests | [268](https://github.com/Scenographist/model/pull/268) |
| Tests | `node bin/run-tests.mjs tests/admission/artifacts.test.ts tests/admission/native-grant.test.ts tests/runtime/backends/llama-cpp/backend.test.ts tests/runtime/backends/llama-cpp/gguf.test.ts tests/runtime/backends/llama-cpp/native.test.ts tests/runtime/backends/llama-cpp/random-gguf.test.ts tests/runtime/backends/mlx/mlx.test.ts tests/runtime/gateway.test.ts tests/runtime/supervisor/capability.test.ts tests/runtime/supervisor/process.test.ts tests/runtime/supervisor/rules.test.ts` |
| Tested with all branches | [268](https://github.com/Scenographist/model/pull/268) at `ea7fbac5` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [235](https://github.com/Scenographist/model/issues/235) vLLM on NVIDIA

**Blocked on hardware.** No NVIDIA card. vLLM itself was never installed.

- met in a pull request: The rules hold with a stand-in, and a wrong driver, card or version is refused.
- met in a pull request: Queue and memory have limits, and nothing passes between projects.
- waits: A run on an approved card with admitted weights, with receipts.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, ml/src/scenographist_ml/runtime/, scripts/llama-random-run.ts, src/admission/artifacts.ts, src/admission/index.ts, src/admission/native-grant.ts, src/admission/product-admission.ts, src/cli/commands/ and more |
| On main in | - |
| Pull requests | [280](https://github.com/Scenographist/model/pull/280) |
| Tests | `node bin/run-tests.mjs tests/admission/artifacts.test.ts tests/admission/native-grant.test.ts tests/runtime/backends/llama-cpp/backend.test.ts tests/runtime/backends/llama-cpp/gguf.test.ts tests/runtime/backends/llama-cpp/native.test.ts tests/runtime/backends/llama-cpp/random-gguf.test.ts tests/runtime/backends/mlx/mlx.test.ts tests/runtime/backends/vllm/vllm.test.ts tests/runtime/gateway.test.ts tests/runtime/supervisor/capability.test.ts tests/runtime/supervisor/process.test.ts tests/runtime/supervisor/rules.test.ts` |
| Tested with all branches | [280](https://github.com/Scenographist/model/pull/280) at `bcefede5` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [236](https://github.com/Scenographist/model/issues/236) Drawings and images

**Ready for independent review.** The review by a person.

- met in a pull request: What is read is checked against known answers, and no length comes without a scale and a witness.
- met in a pull request: A file without permission is never decoded.
- met in a pull request: A real vision model is reported as blocked.

| | |
| --- | --- |
| Source | contracts/ml/vision/align-cases.v1.json/, contracts/ml/vision/measure-cases.v1.json/, contracts/ml/vision/reading.v1.json/, ml/src/scenographist_ml/vision/ |
| On main in | - |
| Pull requests | [276](https://github.com/Scenographist/model/pull/276) |
| Tests | `node bin/run-tests.mjs tests/ml/align-cases.test.ts tests/ml/measure-cases.test.ts tests/ml/reading.test.ts`<br>`cd ml && uv run --locked pytest tests/vision/test_align.py tests/vision/test_measure.py tests/vision/test_reading.py` |
| Tested with all branches | [276](https://github.com/Scenographist/model/pull/276) at `87f9aac0` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [237](https://github.com/Scenographist/model/issues/237) Rays against boxes on a GPU

**Blocked on hardware.** No GPU. A software driver gave right answers, and its times say nothing.

- met in a pull request: The reference on the CPU and the shader checks run without a GPU.
- met in a pull request: Results agree within the tolerance, and doubtful cases go to the CPU.
- waits: Copying, running and reading back are measured on a GPU for several sizes.

| | |
| --- | --- |
| Source | native/crates/sceno-gpu/ |
| On main in | - |
| Pull requests | [252](https://github.com/Scenographist/model/pull/252) |
| Tests | `cd native/crates/sceno-gpu && cargo test --locked` |
| Tested with all branches | [252](https://github.com/Scenographist/model/pull/252) at `771f6638` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [238](https://github.com/Scenographist/model/issues/238) Light, sound and motion

**Ready for independent review.** The review by a person.

- met in a pull request: Results agree with formulas and a second program, and get better with finer steps.
- met in a pull request: Materials, physics and weather that it cannot do are named.
- met in a pull request: Exactness and professional approval are kept apart.

| | |
| --- | --- |
| Source | ml/src/scenographist_ml/scientific/, native/crates/sceno-simulation/ |
| On main in | - |
| Pull requests | [257](https://github.com/Scenographist/model/pull/257) |
| Tests | `cd ml && uv run --locked pytest tests/scientific/test_simulation.py`<br>`cd native/crates/sceno-simulation && cargo test --locked` |
| Tested with all branches | [257](https://github.com/Scenographist/model/pull/257) at `7145379a` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [239](https://github.com/Scenographist/model/issues/239) Still images

**Ready for independent review.** The review by a person.

- met in a pull request: One real way to draw works confined on files made for this.
- met in a pull request: A changed camera, material or missing thing fails the comparison.
- met in a pull request: Time, memory and versions are recorded, and other hardware is blocked.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, src/production/journey/, src/production/render/ |
| On main in | - |
| Pull requests | [267](https://github.com/Scenographist/model/pull/267) |
| Tests | `node bin/run-tests.mjs tests/production/journey/product.test.ts tests/production/journey/rehearse.test.ts tests/production/render/offline-drawn.test.ts tests/production/render/offline-golden.test.ts tests/production/render/offline-sandbox.test.ts tests/production/render/offline.test.ts tests/production/render/regressions.test.ts` |
| Tested with all branches | [267](https://github.com/Scenographist/model/pull/267) at `fd29b3bf` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [240](https://github.com/Scenographist/model/issues/240) Hybrid search

**Implementation incomplete.** The present version does not reach that and is switched off, as the issue asks. New questions also need labels from people.

- met in a pull request: No result, count or score of a refused source leaks.
- met in a pull request: Quality, refusals, time and memory are measured per kind of question.
- still to be written: A version that refuses unanswerable questions as well as the present search, on new questions.

| | |
| --- | --- |
| Source | contracts/native-compute/fixtures/triangle.sha256/, contracts/testing/skips.v1.json, native/crates/sceno-ffi/, native/crates/sceno-index/, native/crates/sceno-retrieval/, native/crates/sceno-types/, scripts/measure-native-index.ts, scripts/measure-native-retrieval.ts and more |
| On main in | - |
| Pull requests | [270](https://github.com/Scenographist/model/pull/270) |
| Tests | `node bin/run-tests.mjs tests/assistant/question.test.ts tests/index/native.test.ts tests/native/interface.test.ts tests/retrieval/native.test.ts tests/runtime/gateway.test.ts tests/scripts/product-tests.test.ts`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-index && cargo test --locked`<br>`cd native/crates/sceno-retrieval && cargo test --locked`<br>`cd native/crates/sceno-types && cargo test --locked` |
| Tested with all branches | [270](https://github.com/Scenographist/model/pull/270) at `80bc0c8c` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [241](https://github.com/Scenographist/model/issues/241) Cues, clocks and signals

**Ready for independent review.** The review by a person.

- met in a pull request: Order, times, samples and frames agree with the product.
- met in a pull request: Error limits, overlaps and late events are written down.

| | |
| --- | --- |
| Source | ml/src/scenographist_ml/scientific/, native/crates/sceno-temporal/ |
| On main in | - |
| Pull requests | [266](https://github.com/Scenographist/model/pull/266) |
| Tests | `cd ml && uv run --locked pytest tests/scientific/test_audio.py`<br>`cd native/crates/sceno-temporal && cargo test --locked` |
| Tested with all branches | [266](https://github.com/Scenographist/model/pull/266) at `5337db4a` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [242](https://github.com/Scenographist/model/issues/242) Context for a question about a scene

**Ready for independent review.** With the newest planner it needs one repair, which is on the integration branch.

- met in a pull request: Questions about scenes and code come back with exact witnesses and places.
- met in a pull request: A wrong revision, no scale or no permission gives no answer and no counts.
- met in a pull request: The planner gets only the permitted context, and its cost is measured.

| | |
| --- | --- |
| Source | contracts/ml/scene-cue/baseline-results.v1.json/, contracts/ml/scene-cue/fixture.v2.json/, contracts/ml/scene-cue/manifest.v2.json/, contracts/ml/training/grant-case.v1.json/, contracts/native-compute/fixtures/exact.v1.json/, contracts/native-compute/fixtures/mesh-reference.v1.json/, contracts/native-compute/fixtures/rotations.v1.json/, contracts/native-compute/fixtures/sweeps.v1.json/ and more |
| On main in | - |
| Pull requests | [283](https://github.com/Scenographist/model/pull/283) |
| Tests | `cd ml && uv run --locked pytest tests/adaptation/test_lora.py tests/context/test_bundle.py tests/context/test_planner.py tests/data/test_dataset.py tests/data/test_preference.py tests/data/test_scene.py tests/evaluation/test_metrics.py tests/foundation/test_artifacts.py tests/foundation/test_canonical.py tests/foundation/test_cli.py tests/foundation/test_footprint.py tests/foundation/test_import.py tests/foundation/test_locks.py tests/foundation/test_tensors.py` |
| Tested with all branches | [283](https://github.com/Scenographist/model/pull/283) at `94c95c05` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [243](https://github.com/Scenographist/model/issues/243) First ranker of our own in PyTorch

**Blocked on owner decision.** Training needs a signature for the data, an approved machine and the comparison with people of #291. Nothing was trained.

- met in a pull request: Forward, loss, backward and safe loading work on the CPU.
- met in a pull request: Training is refused without a grant.
- waits: A trained ranker is better than #233 on unseen tasks, with a limit set before.

| | |
| --- | --- |
| Source | contracts/ml/training/grant-case.v1.json/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/data/, ml/src/scenographist_ml/evaluation/, ml/src/scenographist_ml/ranker/ |
| On main in | - |
| Pull requests | [274](https://github.com/Scenographist/model/pull/274) |
| Tests | `node bin/run-tests.mjs tests/ml/training-grant.test.ts`<br>`cd ml && uv run --locked pytest tests/foundation/test_cli.py tests/ranker/test_authority.py tests/ranker/test_checkpoint.py tests/ranker/test_loop.py tests/ranker/test_model.py tests/ranker/test_report.py` |
| Tested with all branches | [274](https://github.com/Scenographist/model/pull/274) at `5004491f` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [244](https://github.com/Scenographist/model/issues/244) Jobs for native work

**Ready for independent review.** The review by a person.

- met in a pull request: Lease, run, receipt, cancel and repeat work without a second effect.
- met in a pull request: CPU and GPU are named truthfully, and an unknown result is no success.
- met in a pull request: The program comes out the same twice, and nothing was deployed.

| | |
| --- | --- |
| Source | ml/src/scenographist_ml/scientific/, native/crates/sceno-gpu/, native/crates/sceno-job/, native/crates/sceno-simulation/ |
| On main in | - |
| Pull requests | [282](https://github.com/Scenographist/model/pull/282) |
| Tests | `cd ml && uv run --locked pytest tests/scientific/test_simulation.py`<br>`cd native/crates/sceno-gpu && cargo test --locked`<br>`cd native/crates/sceno-job && cargo test --locked`<br>`cd native/crates/sceno-simulation && cargo test --locked` |
| Tested with all branches | [282](https://github.com/Scenographist/model/pull/282) at `09f1e473` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [245](https://github.com/Scenographist/model/issues/245) Agents that ask native programs

**Ready for independent review.** The review by a person.

- met in a pull request: From an issue to a checked patch and a receipt, without writing by itself.
- met in a pull request: A result or note that was withdrawn is not used.
- met in a pull request: The same task can be compared with TypeScript.

| | |
| --- | --- |
| Source | contracts/ml/scene-cue/baseline-results.v1.json/, contracts/ml/scene-cue/fixture.v2.json/, contracts/ml/scene-cue/manifest.v2.json/, contracts/ml/training/grant-case.v1.json/, contracts/native-compute/capabilities/retrieval-embed.cases.v1.json/, contracts/native-compute/capabilities/retrieval-embed.v1.json/, contracts/native-compute/fixtures/exact.v1.json/, contracts/native-compute/fixtures/mesh-reference.v1.json/ and more |
| On main in | - |
| Pull requests | [285](https://github.com/Scenographist/model/pull/285) |
| Tests | `cd ml && uv run --locked pytest tests/adaptation/test_lora.py tests/context/test_bundle.py tests/context/test_planner.py tests/data/test_dataset.py tests/data/test_preference.py tests/data/test_scene.py tests/engineering/test_source_check.py tests/evaluation/test_metrics.py tests/foundation/test_artifacts.py tests/foundation/test_canonical.py tests/foundation/test_cli.py tests/foundation/test_footprint.py tests/foundation/test_import.py tests/foundation/test_locks.py` |
| Tested with all branches | [285](https://github.com/Scenographist/model/pull/285) at `fdb6a2d9` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [246](https://github.com/Scenographist/model/issues/246) Planner with tools

**Ready for independent review.** The review by a person.

- met in a pull request: From a request to a typed proposal without commands or edits of its own.
- met in a pull request: Revision and references are valid, and no hard limit was broken in 110 tasks.
- met in a pull request: A trial with a real model is refused without approval.

| | |
| --- | --- |
| Source | contracts/ml/planner/proposal-case.v1.json/, contracts/ml/planner/solver-answers.v1.json/, ml/src/scenographist_ml/adaptation/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/models/, ml/src/scenographist_ml/planner/ |
| On main in | - |
| Pull requests | [275](https://github.com/Scenographist/model/pull/275), [300](https://github.com/Scenographist/model/pull/300) |
| Tests | `node bin/run-tests.mjs tests/ml/planner-proposal.test.ts`<br>`cd ml && uv run --locked pytest tests/adaptation/test_lora.py tests/models/test_byte_transformer.py tests/planner/test_pipeline.py tests/planner/test_propose.py tests/planner/test_proposing.py tests/planner/test_tools.py` |
| Tested with all branches | [275](https://github.com/Scenographist/model/pull/275) at `365f8e34`, [300](https://github.com/Scenographist/model/pull/300) at `6a1b86eb` |
| Agent review | By an agent, but none on record for #300. |
| Review by a person | none on record |

### [247](https://github.com/Scenographist/model/issues/247) Choosing and keeping runtimes

**Ready for independent review.** No real model was measured.

- met in a pull request: Every combination is measured, synthetic, unsupported or blocked.
- met in a pull request: The choice is the same each time or is declined, and no other runtime takes over after a failure.

| | |
| --- | --- |
| Source | contracts/testing/skips.v1.json, ml/src/scenographist_ml/runtime/, scripts/llama-random-run.ts, src/admission/artifacts.ts, src/admission/index.ts, src/admission/native-grant.ts, src/admission/product-admission.ts, src/bench/hardware/ and more |
| On main in | - |
| Pull requests | [281](https://github.com/Scenographist/model/pull/281), [305](https://github.com/Scenographist/model/pull/305) |
| Tests | `node bin/run-tests.mjs tests/admission/artifacts.test.ts tests/admission/native-grant.test.ts tests/bench/hardware/serving.test.ts tests/evaluation/commissioning/commissioning.test.ts tests/evaluation/commissioning/first-run.test.ts tests/runtime/backends/llama-cpp/backend.test.ts tests/runtime/backends/llama-cpp/gguf.test.ts tests/runtime/backends/llama-cpp/native.test.ts tests/runtime/backends/llama-cpp/random-gguf.test.ts tests/runtime/backends/mlx/mlx.test.ts tests/runtime/backends/vllm/vllm.test.ts tests/runtime/gateway.test.ts tests/runtime/scheduler/pool.test.ts tests/runtime/scheduler/select.test.ts` |
| Tested with all branches | [281](https://github.com/Scenographist/model/pull/281) at `c944fb9d`, [305](https://github.com/Scenographist/model/pull/305) at `e54eda9d` |
| Agent review | By an agent, but none on record for #305. |
| Review by a person | none on record |

### [248](https://github.com/Scenographist/model/issues/248) Model service with native parts

**Blocked on owner decision.** Product issues 1183 and 1184 decide the model and its place. Every native part stays at `off` or `shadow`.

- met in a pull request: Both repositories give the same digest for the same samples.
- met in a pull request: No broken limit, leak or old write, and a rollback with a lost answer gives one debit and one commit.
- waits: Every part that is switched on meets its limits, with a review, a real model and real hardware.

| | |
| --- | --- |
| Source | .github/workflows/native.yml, benchmarks/native/receipts/2026-12-27-geometry-after-review.json/, benchmarks/native/receipts/2026-12-27-geometry-solid-repaired.json/, benchmarks/native/receipts/2026-12-27-geometry.json/, contracts/native-compute/fixtures/exact.v1.json/, contracts/native-compute/fixtures/mesh-reference.v1.json/, contracts/native-compute/fixtures/rotations.v1.json/, contracts/native-compute/fixtures/topology-cases.v1.json/ and more |
| On main in | - |
| Pull requests | [279](https://github.com/Scenographist/model/pull/279), [301](https://github.com/Scenographist/model/pull/301) |
| Tests | `node bin/run-tests.mjs tests/native/interface.test.ts tests/native/kernel.test.ts tests/native/operations.test.ts tests/native/route.test.ts tests/runtime/gateway.test.ts tests/service/native-chain.test.ts tests/service/native.test.ts tests/spatial/geometry/reference.test.ts`<br>`cd ml && uv run --locked pytest tests/planner/test_ranking_worker.py`<br>`cd native/crates/sceno-compute && cargo test --locked`<br>`cd native/crates/sceno-ffi && cargo test --locked`<br>`cd native/crates/sceno-geometry && cargo test --locked`<br>`cd native/crates/sceno-protocol && cargo test --locked`<br>`cd native/crates/sceno-types && cargo test --locked` |
| Tested with all branches | [279](https://github.com/Scenographist/model/pull/279) at `82497188`, [301](https://github.com/Scenographist/model/pull/301) at `6c0ca2c5` |
| Agent review | By an agent, but none on record for #301. |
| Review by a person | none on record |

### [287](https://github.com/Scenographist/model/issues/287) Rehearsal of all branches together

**Ready for independent review.** The review by a person.

- met in a pull request: One command puts all branches together from exact commits, in a throwaway repository, and leaves the original as it was.
- met in a pull request: A conflict names the file, the branches and one command that shows it, and the rest goes on.
- met in a pull request: A receipt with another commit, an old lock, a missing package or a left out test does not count.

| | |
| --- | --- |
| Source | contracts/testing/native-stack.v1.json, scripts/rehearse-stack.mjs |
| On main in | - |
| Pull requests | [311](https://github.com/Scenographist/model/pull/311) |
| Tests | `node bin/run-tests.mjs tests/native/stack/rehearse.test.ts` |
| Tested with all branches | - |
| Agent review | None on record. |
| Review by a person | none on record |

### [288](https://github.com/Scenographist/model/issues/288) Cancelling, withdrawing and publishing checkpoints

**Ready for independent review.** Real training stays with #243.

- met in a pull request: A cancelled run gives no ranker, and a checkpoint appears whole or not at all.
- met in a pull request: A withdrawn permission ends the run.

| | |
| --- | --- |
| Source | contracts/ml/training/grant-case.v1.json/, ml/src/scenographist_ml/cli.py/, ml/src/scenographist_ml/data/, ml/src/scenographist_ml/evaluation/, ml/src/scenographist_ml/ranker/ |
| On main in | - |
| Pull requests | [274](https://github.com/Scenographist/model/pull/274) |
| Tests | `node bin/run-tests.mjs tests/ml/training-grant.test.ts`<br>`cd ml && uv run --locked pytest tests/foundation/test_cli.py tests/ranker/test_authority.py tests/ranker/test_checkpoint.py tests/ranker/test_loop.py tests/ranker/test_model.py tests/ranker/test_report.py` |
| Tested with all branches | [274](https://github.com/Scenographist/model/pull/274) at `5004491f` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [289](https://github.com/Scenographist/model/issues/289) Requests across a restart of the service

**Implementation incomplete.** The review by a person.

- still to be written: Answers, cancelled requests and repeats survive a restart, or the request is refused.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [290](https://github.com/Scenographist/model/issues/290) From the solver through the ranking to a preview

**Implementation incomplete.** The parts exist: solver, ranking worker and preview. The mapping between them does not.

- still to be written: Layouts keep their identity from Rust through Python to a preview in the product, and only permitted ones appear.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [291](https://github.com/Scenographist/model/issues/291) Preferences of designers

**Implementation incomplete.** After the code it needs people.

- still to be written: Answers of people who do not know which version they judge reach the evaluation of the product.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [292](https://github.com/Scenographist/model/issues/292) Images with depth, normals and ids

**Implementation incomplete.** The review by a person.

- still to be written: Images made for this have exact depth, normals, ids and camera, and damaged ones are found.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [293](https://github.com/Scenographist/model/issues/293) Withdrawal through search, planner and memory

**Implementation incomplete.** The review by a person.

- met in a pull request: A withdrawn file removes its embedding, search result, context, plan and note.
- still to be written: One record links them all, and the chain holds with interruptions and 1,000 records.

| | |
| --- | --- |
| Source | contracts/ml/scene-cue/baseline-results.v1.json/, contracts/ml/scene-cue/fixture.v2.json/, contracts/ml/scene-cue/manifest.v2.json/, contracts/ml/training/grant-case.v1.json/, contracts/native-compute/capabilities/retrieval-embed.cases.v1.json/, contracts/native-compute/capabilities/retrieval-embed.v1.json/, contracts/native-compute/fixtures/exact.v1.json/, contracts/native-compute/fixtures/mesh-reference.v1.json/ and more |
| On main in | - |
| Pull requests | [285](https://github.com/Scenographist/model/pull/285) |
| Tests | `cd ml && uv run --locked pytest tests/adaptation/test_lora.py tests/context/test_bundle.py tests/context/test_planner.py tests/data/test_dataset.py tests/data/test_preference.py tests/data/test_scene.py tests/engineering/test_source_check.py tests/evaluation/test_metrics.py tests/foundation/test_artifacts.py tests/foundation/test_canonical.py tests/foundation/test_cli.py tests/foundation/test_footprint.py tests/foundation/test_import.py tests/foundation/test_locks.py` |
| Tested with all branches | [285](https://github.com/Scenographist/model/pull/285) at `fdb6a2d9` |
| Agent review | By an agent. Findings are repaired in the pull requests. |
| Review by a person | none on record |

### [294](https://github.com/Scenographist/model/issues/294) Evidence for switching on, and trips that last

**Implementation incomplete.** The review by a person.

- still to be written: Only a true receipt can switch a part on, and a part that was tripped stays off after a restart.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |

### [295](https://github.com/Scenographist/model/issues/295) Requests with several steps

**Implementation incomplete.** The review by a person.

- still to be written: A shared scene and exact requirements measure requests with several steps.

| | |
| --- | --- |
| Source | - |
| On main in | - |
| Pull requests | - |
| Tests | - |
| Tested with all branches | - |
| Agent review | None yet. |
| Review by a person | none on record |
