# Closure packets

One for each of the 68 open implementation issues, at `main` `84933b5`. The short form is [completion-matrix.md](completion-matrix.md).

**No issue can close now**, because none has an independent review by a person. The reviewer checks the criteria, runs the tests, and writes in the issue: their name, the commit, the result and any limit. Then the issue can close.

The state of each criterion was judged by agents that did not write the code. A test command runs without the product. With `SCENO_PRODUCT_PATH` it also runs the parts that need it.

### #2 Workspace and offline test runner

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: A clean checkout after locked dependency installation passes check and test offline.
- met: Missing real inputs yield an explicit refusal, while fixture mode is visibly synthetic.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | bin/, src/core/, src/cli/, src/net/guard.ts, src/testing/, docs/decisions/0001-workspace.md |
| On main in | `fbe1ae8` |
| Tests | `node bin/run-tests.mjs tests/smoke/doctor.test.ts tests/smoke/network.test.ts tests/smoke/repository.test.ts tests/core/clock.test.ts tests/core/json-schema.test.ts` |
| Agent review | No finding is known. |
| Continues in | [163](https://github.com/Scenographist/model/pull/163) |
| Can close | No |

### #3 Product lock and source map

**READY FOR INDEPENDENT REVIEW.** Only the review by a person. CI has no product, so its product tests run only by hand.

- met: At the planning SHA the inventory accounts for all 2,681 blobs and distinguishes unknown coverage from an absent test.
- met: Drift cannot silently update the lock.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/product/, contracts/product-lock.json |
| On main in | `b36797f` |
| Tests | `node bin/run-tests.mjs tests/product/inventory.test.ts tests/product/reader.test.ts` |
| Agent review | No finding is known on `main`, but the open part of the work has no review yet. |
| Continues in | [159](https://github.com/Scenographist/model/pull/159), [163](https://github.com/Scenographist/model/pull/163) |
| Can close | No |

### #4 Research reconciliation

**BLOCKED ON OWNER DECISION.** #182 repairs a conflict that a missing License column hides. The owner has to allow reading the real Drive exports and name who checks counts and rights. Then the real import runs.

- met in simulation only: Reruns are idempotent. tests/research/reconcile.test.ts:149 'the same input gives the same bytes in any manifest order', invented rows only.
- met in simulation only: Every row has one disposition and locator. tests/research/reconcile.test.ts:44, invented rows only.
- met: No unreviewed content enters index, evaluation, prompt or training. tests/research/reconcile.test.ts:44 (no purpose granted), tests/retrieval/retrieval.test.ts:203 'chunks that nothing can read until each is admitted'.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/research |
| On main in | `3f3c47e` |
| Tests | `node bin/run-tests.mjs tests/research/*.test.ts` |
| Agent review | No finding is known. |
| Continues in | [182](https://github.com/Scenographist/model/pull/182), [195](https://github.com/Scenographist/model/pull/195) |
| Can close | No |

### #5 Quarantine and zero-egress policy

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Every class × operation has a positive or explicit denial fixture.
- met: Unknown provenance, missing isolation, expired rights and cross-project access fail closed without leaking content.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/policy/ |
| On main in | `93e84a0` |
| Tests | `node bin/run-tests.mjs tests/policy/engine.test.ts tests/policy/quarantine.test.ts` |
| Agent review | No finding is known. |
| Continues in | [163](https://github.com/Scenographist/model/pull/163), [195](https://github.com/Scenographist/model/pull/195) |
| Can close | No |

### #6 Signed admissions

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Allowed synthetic decisions round-trip through upstream validators.
- met: Unsupported kinds return a typed refusal.
- met: An extension proposal cannot enable loading or indexing.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/admission/, docs/decisions/admission-gap.md |
| On main in | `93e84a0` |
| Tests | `node bin/run-tests.mjs tests/admission/admission.test.ts` |
| Agent review | No finding is known. |
| Continues in | [158](https://github.com/Scenographist/model/pull/158), [163](https://github.com/Scenographist/model/pull/163) |
| Can close | No |

### #7 Blind evaluation contracts

**READY FOR INDEPENDENT REVIEW.** Only the review by a person. Before any qualification, independent people have to write sealed tasks. The request is in #164.

- met: No shared lineage crosses a split.
- met: Each task has an independent scorer and a negative control.
- met: Public results are excluded from qualification.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/evaluation/contracts/, docs/evaluation.md |
| On main in | `058935a` |
| Tests | `node bin/run-tests.mjs tests/evaluation/contracts/oracle.test.ts tests/evaluation/contracts/product-parity.test.ts tests/evaluation/contracts/regressions.test.ts tests/evaluation/contracts/splits.test.ts tests/evaluation/contracts/trial.test.ts` |
| Agent review | No finding is known on `main`, but the open part of the work has no review yet. |
| Continues in | [164](https://github.com/Scenographist/model/pull/164) |
| Can close | No |

### #8 Scene contract binding

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: All registered operations have a mapped or refused status.
- met: No second writable scene schema or live mutation exists.
- met: Reparenting preserves world coordinates.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/scene/contract/, contracts/scene-compatibility.json |
| On main in | `b36797f` |
| Tests | `node bin/run-tests.mjs tests/scene/contract/contract.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #9 Symbol index and coverage

**READY FOR INDEPENDENT REVIEW.** Only the review by a person. L1 stays blocked at the pin: Python 77.1%, SQL 86.5%, needs 90%.

- met: Repeat reads are stable.
- met: Every result has a resolvable locator.
- met: Show measured recall and gaps.
- met: Block L1 below 90% independently measured supported-symbol coverage.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/index/, scripts/measure-index.ts, docs/symbol-index.md |
| On main in | `b36797f` |
| Tests | `node bin/run-tests.mjs tests/index/index.test.ts tests/index/product.test.ts` |
| Agent review | No finding is known. |
| Continues in | [170](https://github.com/Scenographist/model/pull/170) |
| Can close | No |

### #10 Permission-aware retrieval

**READY FOR AUTHORIZED MERGE.** Merge #170, which measures latency by domain. Then the review.

- in part: Report recall@5, MRR@10, unsupported citations, latency and abstention by domain. src/retrieval/evaluate.ts:54 gives all by domain except latencyMs, which is overall only; 21 invented queries.
- met: No denied or stale hit, count, score or snippet is observable. tests/retrieval/retrieval.test.ts:54, :63, :83, :106.
- met: Optional ranking stays off without measured benefit. tests/retrieval/retrieval.test.ts:213 (default is exact+lexical), :159.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/retrieval |
| On main in | `3f3c47e` |
| Tests | `node bin/run-tests.mjs tests/retrieval/*.test.ts` |
| Agent review | No finding is known on `main`, but the open part of the work has no review yet. |
| Continues in | [166](https://github.com/Scenographist/model/pull/166), [170](https://github.com/Scenographist/model/pull/170) |
| Can close | No |

### #13 Local inference benchmarks

**BLOCKED ON OWNER DECISION.** The owner sets the limits and approves a model and a machine. Nothing was measured on a GPU or with MLX.

- met: A replayable fixture emits correct units and sample counts. tests/bench/hardware/receipt.test.ts:40, :62, :71, :191.
- met in simulation only: Capacity and quality thresholds are predeclared. tests/bench/hardware/receipt.test.ts:30 and :166 enforce it, but only a synthetic plan declares any.
- met: No purchase decision from nominal memory or unmeasured speed. src/bench/hardware/receipt.ts:71 (decision is always none), tests/bench/hardware/memory.test.ts:41.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/bench/hardware |
| On main in | `3b3f5ca` |
| Tests | `node bin/run-tests.mjs tests/bench/hardware/*.test.ts` |
| Agent review | No finding is known on `main`, but the open part of the work has no review yet. |
| Continues in | [166](https://github.com/Scenographist/model/pull/166) |
| Can close | No |

### #14 Read-only repository assistant

**READY FOR INDEPENDENT REVIEW.** Only the review by a person. Answers come from a script and not from a model.

- met: All positive fixtures resolve to the expected source and quoted symbol.
- met: The deployment question abstains.
- met: Repeated fixture runs give the same citations and zero writes.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/assistant/, src/cli/commands/ask.ts |
| On main in | `b36797f` |
| Tests | `node bin/run-tests.mjs tests/assistant/assistant.test.ts tests/assistant/integration.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #15 Verified repair memory

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Only currently authorized repairs enter answers. tests/memory/memory.test.ts:78, :101; product.test.ts:62 run against the pin.
- met: Revocation removes access on the next query, including after rollback. tests/memory/memory.test.ts:132, :144, :156, :219.
- met: No model output alone becomes knowledge. tests/memory/memory.test.ts 'stays a note: ...' with the case 'model output alone'; new kinds: tests/memory/kinds.test.ts:45, :144.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/memory |
| On main in | `84933b5` |
| Tests | `node bin/run-tests.mjs tests/memory/*.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #16 Routing and fenced worktrees

**READY FOR INDEPENDENT REVIEW.** Only the review by a person. The owner has not set the intervention limit, so L3 stays blocked, as the issue asks.

- met: One writer per worktree. tests/orchestration/supervisor.test.ts:33, :45, :289 (skipped in CI; passed here with the pinned product).
- met: Parallel roles only read independent projections. tests/orchestration/supervisor.test.ts:257, qualify.test.ts:167 (skipped in CI; passed here).
- met: Unknown ownership routes to a human. tests/orchestration/qualify.test.ts:158, specialists.test.ts:34, :43.
- met: Unset intervention limits block L3 qualification. tests/orchestration/qualify.test.ts:102 (asserts intervention-limit-unset at :119) (skipped in CI; passed here).
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/orchestration, docs/roles.md |
| On main in | `67fbffb` |
| Tests | `node bin/run-tests.mjs tests/orchestration/*.test.ts` |
| Agent review | No finding is known. |
| Continues in | [202](https://github.com/Scenographist/model/pull/202) |
| Can close | No |

### #17 Isolated code changes

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: The verifier reproduces the intended failure and repair on identical bytes.
- met: Changed commands, model-generated shell text, disallowed paths and unavailable containment are refused.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/execution/ |
| On main in | `93e84a0` |
| Tests | `node bin/run-tests.mjs tests/execution/engineering.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #18 Advisory CI evidence

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: A missing shard, mismatched run attempt or all-skipped suite cannot appear green.
- met: No change to ci-gate, design-coverage or experience-geometry.
- met: A bundle never authorizes execution.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/ci/ |
| On main in | `93e84a0` |
| Tests | `node bin/run-tests.mjs tests/ci/bundle.test.ts tests/ci/ci24.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #19 Patch review and draft PR packet

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Only matching reviewed bytes yield a ready-for-owner packet.
- met: No automatic comments, pushes, PR creation, merges or credential storage.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/review/ |
| On main in | `93e84a0` |
| Tests | `node bin/run-tests.mjs tests/review/packet.test.ts tests/review/outbox.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #20 Experience graph

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: All fourteen areas below have positive or missing-data tests.
- met: Every returned fact resolves to the original revision and can be removed by discarding the projection.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/scene/graph/ |
| On main in | `b36797f` |
| Tests | `node bin/run-tests.mjs tests/scene/graph/graph.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #21 Frozen scene fixtures

**BLOCKED ON TECHNICAL IMPLEMENTATION.** A door in front of its wall, or turned by 90 degrees, is accepted. #203 mends that, and has to be repaired in another part before it can be merged. Three frozen answers are disputed and wait for the same person.

- met: At least one valid and one known-failing case per domain.
- met: A failed comparison emits a diff without modifying an expected file.
- met: Public fixtures never count as blind results.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/scene/fixtures/ |
| On main in | `058935a` |
| Tests | `node bin/run-tests.mjs tests/scene/fixtures/fixtures.test.ts tests/scene/fixtures/product-parity.test.ts tests/scene/fixtures/regressions.test.ts tests/scene/golden.test.ts` |
| Agent review | Open on `main`: `src/scene/fixtures/measure.ts:145-149`. Mended in #203. Open in #203: a false no beside an L-shaped wall with a short leg. |
| Continues in | [190](https://github.com/Scenographist/model/pull/190), [203](https://github.com/Scenographist/model/pull/203) |
| Can close | No |

### #22 Typed edit proposals and undo

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: The input remains byte-identical.
- met: A legal dry run changes only the intended fields.
- met: A stale base is refused with a revision conflict.
- met: No server call or auto-rebase.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/scene/proposals/ |
| On main in | `b36797f` |
| Tests | `node bin/run-tests.mjs tests/scene/proposals/proposals.test.ts` |
| Agent review | No finding is known. |
| Continues in | [190](https://github.com/Scenographist/model/pull/190) |
| Can close | No |

### #23 Geometry verification

**READY FOR AUTHORIZED MERGE.** Merge #187: 12 of 20 operations lack a kind of case, and a volume is given for some meshes that are not solids. Then the review.

- in part: Each predicate has boundary, normal and counterexample fixtures. Counted from src/spatial/geometry/cases.ts: 8 of 20 operations have all three. reference.test.ts:23 is named 'every predicate' but lists only those 8.
- met: Numeric comparisons use declared absolute plus relative error against an independent reference. tests/spatial/geometry/reference.test.ts:17, product.test.ts:30 and :36 (passed with the pinned product).
- met: Classify unsupported results explicitly. tests/spatial/geometry/reference.test.ts:214, product.test.ts:30.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/spatial/geometry |
| On main in | `058935a` |
| Tests | `node bin/run-tests.mjs tests/spatial/geometry/*.test.ts` |
| Agent review | No finding is known. |
| Continues in | [187](https://github.com/Scenographist/model/pull/187) |
| Can close | No |

### #24 Clearance, sight and routes

**BLOCKED ON TECHNICAL IMPLEMENTATION.** Merge #203 after its repair: it mends four wrong answers and brings one new false no.

- met: Known blocked paths and opaque occlusions yield zero false clear results in the mandatory suite.
- in part: Unknown scale or height abstains.
- met: Report FP/FN counts separately by claim.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/spatial/routes/ |
| On main in | `f4e4cbe` |
| Tests | `node bin/run-tests.mjs tests/spatial/routes/clearance.test.ts tests/spatial/routes/independence.test.ts tests/spatial/routes/sight.test.ts` |
| Agent review | Open on `main`: `routes/graph.ts:34` gives a false no; `routes/visibility.ts:99-101` and sight through a door that was not measured; `routes/clearance.ts:19-26`. Open in #203: a false no beside an L-shaped wall with a short leg. |
| Continues in | [190](https://github.com/Scenographist/model/pull/190), [203](https://github.com/Scenographist/model/pull/203) |
| Can close | No |

### #25 Scene questions with evidence

**BLOCKED ON TECHNICAL IMPLEMENTATION.** #203 mends the comparison of a turned scene, and has to be repaired in another part before it can be merged.

- met: The exhibition case identifies the route obstacle, the opening and the supporting revision.
- met: Conflicting evidence remains visible.
- met: Revoked objects and older revisions never leak.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/scene/query/, docs/scene-query.md |
| On main in | `058935a` |
| Tests | `node bin/run-tests.mjs tests/scene/query/query.test.ts tests/scene/query/facts.test.ts tests/scene/query/integration.test.ts` |
| Agent review | Open on `main`: `src/scene/query/plan.ts:49`. Mended in #203. Open in #203: a false no beside an L-shaped wall with a short leg. |
| Continues in | [203](https://github.com/Scenographist/model/pull/203) |
| Can close | No |

### #26 Render comparison

**READY FOR INDEPENDENT REVIEW.** Only the review by a person. No physical GPU was used.

- met: Repeated same-profile fixtures meet pinned tolerances.
- met: Deliberate missing objects, camera drift and color changes fail even if a global similarity score is high.
- met: Unknown versions are blocked.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/production/render/, src/scene/look/ |
| On main in | `058935a` |
| Tests | `node bin/run-tests.mjs tests/production/render/product-parity.test.ts tests/production/render/regressions.test.ts tests/production/render/render.test.ts tests/production/render/viewport.test.ts tests/scene/look/drawn.test.ts tests/scene/look/look.test.ts` |
| Agent review | No finding is known. |
| Continues in | [191](https://github.com/Scenographist/model/pull/191) |
| Can close | No |

### #28 CAD and BIM fidelity

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: A mesh-only approximation cannot satisfy an exact solid or semantic requirement.
- met: A matching volume with a missing opening relationship or lost part names reports partial fidelity.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/production/cad/ |
| On main in | `f4e4cbe` |
| Tests | `node bin/run-tests.mjs tests/production/cad/cad.test.ts tests/production/cad/product.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #29 Seven receiver profiles

**READY FOR AUTHORIZED MERGE.** Merge #197: a returned file with problems counts as a passed round trip. Then the review.

- met: All seven profiles have one positive and one loss fixture.
- met: No parser or synthetic result can qualify an application.
- in part: Fail any mandatory loss for its intended use.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/production/receivers/ |
| On main in | `f4e4cbe` |
| Tests | `node bin/run-tests.mjs tests/production/receivers/receivers.test.ts tests/production/receivers/product.test.ts` |
| Agent review | No finding is known. |
| Continues in | [197](https://github.com/Scenographist/model/pull/197) |
| Can close | No |

### #30 Cue and sensor replay

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Repeated traces yield identical ordered digests.
- met: At 24 fps a frame is 2,000 v2 ticks.
- met: Nonintegral rates document rounding.
- met: No double fire after recovery or action after cancellation.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/production/rehearsal/ |
| On main in | `058935a` |
| Tests | `node bin/run-tests.mjs tests/production/rehearsal/product-parity.test.ts tests/production/rehearsal/regressions.test.ts tests/production/rehearsal/rehearsal.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #31 Simulation claims

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Analytic cases meet predeclared tolerances.
- met: A doubled distance yields a quarter of the ideal intensity under stated assumptions.
- met: False convergence and invalid envelopes are rejected.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/production/simulation/ |
| On main in | `f4e4cbe` |
| Tests | `node bin/run-tests.mjs tests/production/simulation/simulation.test.ts tests/production/simulation/product.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #32 Asset rights

**READY FOR INDEPENDENT REVIEW.** Only the review by a person. No real asset or license was reviewed.

- met: An allowed preview cannot authorize export, training or third-party inference.
- met: Revocation blocks downstream use even after cache reload.
- met: Unrelated approvals remain valid.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/production/rights/ |
| On main in | `3f3c47e` |
| Tests | `node bin/run-tests.mjs tests/production/rights/rights.test.ts` |
| Agent review | No finding is known. |
| Continues in | [199](https://github.com/Scenographist/model/pull/199) |
| Can close | No |

### #33 Second revision, four handoffs

**READY FOR INDEPENDENT REVIEW.** Only the review by a person. No professional took part.

- met: All four routes produce independently scorable reports.
- met: A correct geometry result cannot waive missing rights or receiver proof.
- met: No return overwrites newer work.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/production/journey/ |
| On main in | `fc35010` |
| Tests | `node bin/run-tests.mjs tests/production/journey/journey.test.ts tests/production/journey/product.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #34 Drawing and image evidence

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Every measurement has a recoverable scale and witness or an explicit abstention.
- met: No unauthorized reference is decoded or sent to a hosted service.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/multimodal/ |
| On main in | `3f3c47e` |
| Tests | `node bin/run-tests.mjs tests/multimodal/multimodal.test.ts` |
| Agent review | No finding is known. |
| Continues in | [177](https://github.com/Scenographist/model/pull/177) |
| Can close | No |

### #35 Layout alternatives

**BLOCKED ON TECHNICAL IMPLEMENTATION.** #203 mends the false infeasible, and has to be repaired in another part before it can be merged.

- met: No candidate with a failed hard constraint is recommended.
- met: Inconsistent inputs identify a reproducible conflict.
- met: Deterministic ties use stable IDs.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/spatial/alternatives/ |
| On main in | `f4e4cbe` |
| Tests | `node bin/run-tests.mjs tests/spatial/alternatives/alternatives.test.ts tests/spatial/alternatives/product.test.ts` |
| Agent review | Open on `main`: `alternatives/prove.ts:26` gives a false infeasible. Mended in #203. Open in #203: a false no beside an L-shaped wall with a short leg. |
| Continues in | [203](https://github.com/Scenographist/model/pull/203) |
| Can close | No |

### #36 Fifty-task pilot readiness

**READY FOR INDEPENDENT REVIEW.** Only the review by a person. The pilot itself needs fifty real tasks and people.

- met: An empty ledger yields blocked.
- met: A mock full ledger remains synthetic.
- met: The report identifies which approval or observation would change every unresolved result.
- met: No model is declared qualified automatically.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/evaluation/readiness/, docs/pilot/README.md |
| On main in | `058935a` |
| Tests | `node bin/run-tests.mjs tests/evaluation/readiness/readiness.test.ts` |
| Agent review | No finding is known on `main`, but the open part of the work has no review yet. |
| Continues in | [169](https://github.com/Scenographist/model/pull/169) |
| Can close | No |

### #37 Matched blind trials

**READY FOR AUTHORIZED MERGE.** Merge #186, which stops adding work classes together. Then the review.

- met: Fixture arms and real scores remain distinct. src/evaluation/trials/report.ts:207, tests/evaluation/trials/trials.test.ts:184.
- in part: No pooling across task classes or changing thresholds after the run. Thresholds: trials.test.ts:81. Pooling remains: report.ts:208 gives one rate per area over several classes. PR #186 changes it.
- met: Insufficient, contaminated or unauthorized comparisons remain blocked. tests/evaluation/trials/trials.test.ts:57, :117, :130.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/evaluation/trials |
| On main in | `058935a` |
| Tests | `node bin/run-tests.mjs tests/evaluation/trials/*.test.ts` |
| Agent review | No finding is known on `main`, but the open part of the work has no review yet. |
| Continues in | [186](https://github.com/Scenographist/model/pull/186) |
| Can close | No |

### #38 Local evaluation dashboard

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Known sample totals recompute from individual receipts.
- met: Zero accepted tasks never reads as zero cost per success.
- met: A mandatory failure cannot be averaged away.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/reporting/ |
| On main in | `058935a` |
| Tests | `node bin/run-tests.mjs tests/reporting/reporting.test.ts` |
| Agent review | No finding is known on `main`, but the open part of the work has no review yet. |
| Continues in | [186](https://github.com/Scenographist/model/pull/186) |
| Can close | No |

### #39 Research gap queue

**READY FOR AUTHORIZED MERGE.** Merge #183: the queue loses the second issue of a repeated receipt and accepts a failure from the future. Then the review.

- met: Repeated failures generate one traceable request.
- met: An unverified response cannot enter memory.
- met: Regression or withdrawal reverts the active suggestion without restoring revoked content.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/research/gaps/ |
| On main in | `3f3c47e` |
| Tests | `node bin/run-tests.mjs tests/research/gaps/gaps.test.ts` |
| Agent review | No finding is known. |
| Continues in | [183](https://github.com/Scenographist/model/pull/183) |
| Can close | No |

### #40 Adaptation decision

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Decision table traces every recommendation to verified evidence.
- met: Fixture-only inputs and unverified rights always return no-go.
- met: No dataset, checkpoint or external job is produced.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/evaluation/adaptation/, docs/decisions/adaptation.md |
| On main in | `3f3c47e` |
| Tests | `node bin/run-tests.mjs tests/evaluation/adaptation/decision.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #42 First local run rehearsal

**READY FOR INDEPENDENT REVIEW.** Only the review by a person. A real run also needs seven decisions of the owner.

- met: The current pin yields BLOCKED with specific missing decisions.
- met: A simulated run cannot change live eligibility.
- met: The operator can trace every preflight item to its independent verifier and rollback evidence.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/evaluation/commissioning/, src/cli/commands/commissioning.ts |
| On main in | `8eec3f2` |
| Tests | `node bin/run-tests.mjs tests/evaluation/commissioning/commissioning.test.ts` |
| Agent review | No finding is known on `main`, but the open part of the work has no review yet. |
| Continues in | [169](https://github.com/Scenographist/model/pull/169) |
| Can close | No |

### #61 Reject repeated indexed triangles before trusting mesh volume or genus

**BLOCKED ON TECHNICAL IMPLEMENTATION.** The product has to refuse a doubled triangle, and the pin has to move. #187 closes the way through the model adapter only in part.

- in part: Two-copy cases report one duplicate, false watertight, null genus; box, prism, torus keep their topology. Model reference meets it (topology.test.ts:33, :37). The pinned product oracle still reports watertight true and genus 0 for duplicate/reversed and duplicate/cube-beside-sheet (topology.test.ts:66).
- in part: Product fix and comparison tracked separately; never promote raw volume on refused inputs. Tracked separately. But src/spatial/geometry/product.ts:38 returned volume 1 for the cube beside a doubled sheet and 0 for the reversed sheet when run at the pin.
- waits for a person: Independent review of the final diff and verification on the authorized merged baseline. Product fix is not in the pin or in the local product copy c6376331 (oracle 1.1.0).
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/spatial/geometry/mesh.ts, src/spatial/geometry/topology-cases.ts, src/spatial/geometry/product.ts |
| On main in | `058935a` |
| Tests | `node bin/run-tests.mjs tests/spatial/geometry/topology.test.ts tests/spatial/geometry/reference.test.ts` |
| Agent review | No finding is known. |
| Continues in | [187](https://github.com/Scenographist/model/pull/187) |
| Can close | No |

### #72 Freeze the broker boundary and integration decision

**BLOCKED ON OWNER DECISION.** The owner chooses where the broker runs. Then the review.

- met: Offline fake completes one read and refuses a write without a provider. tests/cloudflare/architecture/boundary/boundary.test.ts:30.
- met: Dependency scan fails on network code, shared tokens or product imports; host approval stays separate. tests/cloudflare/architecture/boundary/boundary.test.ts:125, :172, :182, :114.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/architecture/boundary |
| On main in | `82f8bf3` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/architecture/boundary/*.test.ts` |
| Agent review | No finding is known. |
| Continues in | [162](https://github.com/Scenographist/model/pull/162) |
| Can close | No |

### #74 Deterministic two-tenant transport and fault simulator

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Two runs with the same seed produce identical evidence and request traces.
- met: A deliberate cross-tenant result, unregistered operation, leaked canary or repeated mutation fails the harness.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/verification/simulator |
| On main in | `040886b` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/verification/simulator/simulator.test.ts` |
| Agent review | No finding is known on `main`, but the open part of the work has no review yet. |
| Continues in | [161](https://github.com/Scenographist/model/pull/161), [189](https://github.com/Scenographist/model/pull/189) |
| Can close | No |

### #75 Trusted project profiles, scoped handles and credential lifetimes

**READY FOR INDEPENDENT REVIEW.** Only the review by a person. The operation `identity.inspect` waits for it too.

- met: Expired, revoked and unverified grants are denied before use, no fallback profile. tests/cloudflare/identity/profile/authority.test.ts:239, :134, :145, :261, :702.
- met: Equal aliases under different tenants cannot cross; a rotated token cannot reuse an old cursor. tests/cloudflare/identity/profile/authority.test.ts:27, :74.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/identity/profile |
| On main in | `e05c5d1` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/identity/profile/*.test.ts` |
| Agent review | No finding is known on `main`, but the open part of the work has no review yet. |
| Continues in | [175](https://github.com/Scenographist/model/pull/175) |
| Can close | No |

### #82 Typed transport, pagination, retries and sanitized errors

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: At most ten pages and two retries per safe request within the deadline; exhaustion marks partial. tests/cloudflare/architecture/transport/transport.test.ts '1,000 records come in ten requests', 'a throttled read waits as asked, and never past its deadline', 'loops, duplicates and empty pages end within the budget'.
- met: Cursor replay after grant change fails; a lost mutation response never causes a second send. tests/cloudflare/architecture/transport/transport.test.ts 'a continuation is bound to who asked', 'a write is sent once, whatever happens to its answer'.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/architecture/transport |
| On main in | `040886b` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/architecture/transport/*.test.ts` |
| Agent review | No finding is known. |
| Continues in | [162](https://github.com/Scenographist/model/pull/162), [173](https://github.com/Scenographist/model/pull/173) |
| Can close | No |

### #83 Operation policy and one-use human approvals

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: All production, migration, DNS, routing, WAF, Access and secret writes need human approval, also through aliases. tests/cloudflare/identity/policy/policy.test.ts:54, :73, :83; binding.test.ts:97.
- met: Exactly one of 100 concurrent attempts reserves a grant; stale input consumes no effect. tests/cloudflare/identity/policy/policy.test.ts:162, :439; simulator.test.ts:40; architecture/broker-release/planned.test.ts:39 with the real planner and ledger.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/identity/policy |
| On main in | `e05c5d1` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/identity/policy/*.test.ts tests/cloudflare/architecture/broker-release/planned.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #84 Redacted decisions, dispatch intents and recovery receipts

**READY FOR AUTHORIZED MERGE.** Merge #193, so that no write leaves after its time. Then the review. The owner has not chosen the deployed store.

- met: Failure before durable intent sends nothing; failure after dispatch leaves a recoverable unknown record. tests/cloudflare/identity/audit/crash.test.ts:45, :119; audit.test.ts 'when the journal cannot commit, nothing runs'; broker-release/planned.test.ts:207.
- met: Duplicates give one effect and linked audit IDs; an export cannot reveal another project. tests/cloudflare/identity/audit/audit.test.ts 'of 100 concurrent copies', 'an export holds one project'.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/identity/audit, src/cloudflare/changes/reconcile |
| On main in | `e05c5d1` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/identity/audit/*.test.ts tests/cloudflare/changes/reconcile/*.test.ts` |
| Agent review | No finding is known. |
| Continues in | [193](https://github.com/Scenographist/model/pull/193) |
| Can close | No |

### #85 List accounts and zones and build the resource graph

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Reordered duplicate pages give the same graph; revoked ownership invalidates aliases and edges. tests/cloudflare/inventory/graph/graph.test.ts 'order, repetition and page boundaries do not change the graph'; inventory.test.ts 'revoking a resource, or changing any authority, forgets what was seen'.
- met: Hidden parent, inaccessible child and absent object are distinguishable only to authorized callers. tests/cloudflare/inventory/graph/inventory.test.ts 'a zone is ours, moved, missing or hidden', 'unknown, foreign and unauthorized targets get the same answer'.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/inventory/graph |
| On main in | `040886b` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/inventory/graph/*.test.ts` |
| Agent review | Open in #171: an approved address can change without a word. Open in #196: false absence, one level deeper. |
| Continues in | [150](https://github.com/Scenographist/model/pull/150), [171](https://github.com/Scenographist/model/pull/171), [196](https://github.com/Scenographist/model/pull/196) |
| Can close | No |

### #86 Reconcile Worker versions, source, bindings, routes, builds and Pages

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Named environments do not inherit absent AI bindings. Split traffic preserves both version refs.
- met: A successful build alone cannot prove an active paired deployment.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/inventory/worker-map |
| On main in | `d6bff39` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/inventory/worker-map/config.test.ts tests/cloudflare/inventory/worker-map/inspect.test.ts tests/cloudflare/inventory/worker-map/integrated.test.ts` |
| Agent review | Open in #196: false absence, one level deeper. |
| Continues in | [150](https://github.com/Scenographist/model/pull/150), [196](https://github.com/Scenographist/model/pull/196) |
| Can close | No |

### #87 Inspect D1, R2, KV, queue consumers and Durable Objects

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: No row data, raw keys or custom metadata canaries escape.
- met: Cursor and page results match the expected scoped graph. Missing schema authority still permits approved metadata.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/inventory/state-map |
| On main in | `d6bff39` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/inventory/state-map/inspect.test.ts tests/cloudflare/inventory/state-map/integrated.test.ts tests/cloudflare/inventory/state-map/schema.test.ts` |
| Agent review | Open in #196: false absence, one level deeper. |
| Continues in | [196](https://github.com/Scenographist/model/pull/196) |
| Can close | No |

### #88 Discover optional AI, Vectorize, Workflow and Container capabilities

**READY FOR AUTHORIZED MERGE.** Merge #198, which stops counting versions of other workflows. Then the review.

- met: A disabled adapter makes zero calls. A catalogue entry never implies a deployed binding.
- met: A missing Containers permission declaration fails closed and does not disable other providers.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/inventory/optional-services |
| On main in | `d6bff39` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/inventory/optional-services/capabilities.test.ts` |
| Agent review | No finding is known. |
| Continues in | [173](https://github.com/Scenographist/model/pull/173), [198](https://github.com/Scenographist/model/pull/198) |
| Can close | No |

### #89 Compile validated change plans from scoped intent and ownership

**READY FOR AUTHORIZED MERGE.** Merge #193, so that no write leaves after its time. Then the review.

- met: Equivalent desired states give the same plan; drift or conflicting ownership blocks. tests/cloudflare/changes/planner/planner.test.ts:56, :103; effect.test.ts:113; guards.test.ts:28.
- met: Splitting cannot lower risk; deletion needs explicit X even in development. tests/cloudflare/changes/planner/planner.test.ts:184, :229; review.test.ts:171.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/changes/planner, src/cloudflare/architecture/broker-release/host |
| On main in | `e05c5d1` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/changes/planner/*.test.ts tests/cloudflare/architecture/broker-release/planned.test.ts` |
| Agent review | No finding is known. |
| Continues in | [188](https://github.com/Scenographist/model/pull/188), [193](https://github.com/Scenographist/model/pull/193) |
| Can close | No |

### #90 Collect DNS, TLS, WAF, Access and API Shield evidence

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Every control resolves to an authorized target or a scoped unknown. tests/cloudflare/posture/controls/controls.test.ts:332, :35, :386.
- met: Ruleset ordering survives pagination; missing visibility never implies protection. tests/cloudflare/posture/controls/controls.test.ts:118, :98.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/posture/controls |
| On main in | `d6bff39` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/posture/controls/*.test.ts` |
| Agent review | Open in #171: an approved address can change without a word. |
| Continues in | [171](https://github.com/Scenographist/model/pull/171), [173](https://github.com/Scenographist/model/pull/173) |
| Can close | No |

### #91 Query Worker analytics, queue health and security events

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Missing data, sampled data and zero counts remain distinct. Zero denominators return unknown.
- met: No duplicated boundary points in consecutive windows. Rate and point limits hold.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/signals/analytics |
| On main in | `040886b` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/signals/analytics/integrated.test.ts tests/cloudflare/signals/analytics/metrics.test.ts` |
| Agent review | Open in #171: an approved address can change without a word. |
| Continues in | [171](https://github.com/Scenographist/model/pull/171), [201](https://github.com/Scenographist/model/pull/201) |
| Can close | No |

### #92 Correlate logs and traces with build, deployment and service health

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: A read-only client can return partial service health without telemetry access.
- met: A simultaneous release and queue delay do not automatically establish causality.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/signals/incident-evidence |
| On main in | `040886b` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/signals/incident-evidence/investigate.test.ts tests/cloudflare/signals/incident-evidence/logs.test.ts` |
| Agent review | Open in #171: an approved address can change without a word. |
| Continues in | [171](https://github.com/Scenographist/model/pull/171), [201](https://github.com/Scenographist/model/pull/201) |
| Can close | No |

### #93 Estimate per-operation costs and detect usage anomalies

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Unattributed costs remain unallocated and unknown prices remain unknown.
- met: Missing data cannot silently qualify a budget. Duplicate reads do not repeat an alert.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/signals/usage |
| On main in | `040886b` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/signals/usage/inspect.test.ts tests/cloudflare/signals/usage/usage.test.ts` |
| Agent review | No finding is known. |
| Continues in | [201](https://github.com/Scenographist/model/pull/201) |
| Can close | No |

### #94 Serve a policy-filtered MCP registry over isolated stdio

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Tool lists change on revocation and direct calls to hidden tools fail. tests/cloudflare/mcp/server/protocol.test.ts:132; gateway.test.ts:44, :53, :156.
- met: Equivalent library and MCP inputs give the same result and decision. tests/cloudflare/mcp/clients/suite.test.ts 'all four clients agree' (includes the direct Gateway.invoke client); mcp/server/protocol.test.ts:54.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/mcp/server, src/cloudflare/mcp/host |
| On main in | `040886b` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/mcp/server/*.test.ts tests/cloudflare/mcp/host/*.test.ts` |
| Agent review | No finding is known. |
| Continues in | [198](https://github.com/Scenographist/model/pull/198) |
| Can close | No |

### #95 Evaluate defensive baselines and verify remediation

**BLOCKED ON EXTERNAL VALIDATION.** People have to label the cases. The newest set meets the numbers of CF-P3, but agents wrote its labels. #172.

- met: Findings name resources and traceable evidence; missing after-data never resolves a finding. tests/cloudflare/posture/findings/findings.test.ts:37, :56, :95, :172; integrated.test.ts:21.
- met in simulation only: Evaluate the CF-P3 thresholds on independently labeled cases, report failures, do not tune the holdout. contracts/cloudflare/verification/scorecard/evaluations/posture-findings-3: recall 98.75%, 30 of 30 critical, 130 cases, but independentReviewer is null, model-agent labels, and the rules changed afterwards (6426fcb).
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/posture/findings |
| On main in | `d6bff39` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/posture/findings/*.test.ts tests/cloudflare/verification/scorecard/evaluations.test.ts` |
| Agent review | No finding is known. |
| Continues in | [172](https://github.com/Scenographist/model/pull/172) |
| Can close | No |

### #96 Rehearse Worker builds, uploads and development deployments

**READY FOR INDEPENDENT REVIEW.** Only the review by a person. A real release also needs to know what the version etag of the provider is.

- met: An upload without traffic change stays staged; wrong artifact or account is refused. tests/cloudflare/changes/dev-release/release.test.ts:132, :141; guards.test.ts:55.
- met: Twenty simulated releases have at most one traffic change each, also with lost responses; sandbox stays blocked. tests/cloudflare/changes/dev-release/release.test.ts:97; changes/hosted/release.test.ts:65 on the real policy and ledger. The criterion asks for simulation.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/changes/dev-release, src/cloudflare/changes/hosted |
| On main in | `e05c5d1` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/changes/dev-release/*.test.ts tests/cloudflare/changes/hosted/release.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #97 Plan D1, R2, KV and queue lifecycle changes

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Existing names are not adopted; missing restore blocks migration or deletion. tests/cloudflare/changes/state-changes/state.test.ts:53, :210; history.test.ts:79.
- met: A failed consumer update leaves a recoverable partial receipt; unknown effects are reconciled before retry. tests/cloudflare/changes/state-changes/state.test.ts:172; changes/hosted/state.test.ts:52, :68; hosted/jobs.test.ts:99.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/changes/state-changes, src/cloudflare/changes/hosted |
| On main in | `e05c5d1` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/changes/state-changes/*.test.ts tests/cloudflare/changes/hosted/state.test.ts tests/cloudflare/changes/hosted/jobs.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #98 Gate DNS, route, TLS, WAF, Access and secret recipes

**READY FOR AUTHORIZED MERGE.** Merge #193 and #188, which has the tests for all nine variants. Then the review.

- in part: All variants reject wrong zone, stale state, absent scope, replayed approval or unowned dependency. Stale state is tested for all nine variants (edge.test.ts:109). Absent scope and wrong zone are tested for DNS edit only (edge.test.ts:67), replay for TLS only (:97). A temporary probe in this audit saw all nine refuse with no write; that proof is not in the repository.
- met: Secret projections hold only opaque refs; TTL lag is pending. tests/cloudflare/changes/edge-changes/edge.test.ts:195, :144; changes/hosted/edge.test.ts:66.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/changes/edge-changes, src/cloudflare/changes/hosted |
| On main in | `e05c5d1` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/changes/edge-changes/*.test.ts tests/cloudflare/changes/hosted/edge.test.ts` |
| Agent review | No finding is known. |
| Continues in | [188](https://github.com/Scenographist/model/pull/188), [193](https://github.com/Scenographist/model/pull/193) |
| Can close | No |

### #99 Verify paired releases and rehearse compatible rollback

**READY FOR INDEPENDENT REVIEW.** Only the review by a person.

- met: Ten independent simulated incidents give traceable release and recovery decisions. tests/cloudflare/changes/recovery/incidents.test.ts (15 cases); changes/hosted/recovery.test.ts:46. The criterion asks for simulation.
- met: Changed migration or missing frontend proves insufficient coverage; an unverified release is never healthy. tests/cloudflare/changes/recovery/guards.test.ts:70, :26; incidents.test.ts:87, :157.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/changes/recovery, src/cloudflare/changes/hosted |
| On main in | `e05c5d1` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/changes/recovery/*.test.ts tests/cloudflare/changes/hosted/recovery.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #100 Cancellable MCP jobs, scoped sessions and optional HTTP

**READY FOR INDEPENDENT REVIEW.** Only the review by a person. The HTTP contract, which is off, refuses a renewed token until #198.

- met: A cancelled queued job sends nothing; disconnect after send gives one journalled effect or unknown. tests/cloudflare/mcp/jobs/manager.test.ts 'cancelled in the queue', 'a lost answer gives one effect or unknown'; mcp/host/host.test.ts:255; changes/hosted/jobs.test.ts:99.
- met: Another tenant's job handle leaks nothing; session expiry and revoked leases stop new work. tests/cloudflare/mcp/jobs/manager.test.ts 'a handle of someone else', 'a worker that lost its lease cannot send', 'an ended session submits nothing'; host.test.ts:87.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/mcp/jobs, src/cloudflare/changes/hosted/jobs.ts |
| On main in | `e05c5d1` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/mcp/jobs/*.test.ts tests/cloudflare/mcp/host/*.test.ts tests/cloudflare/changes/hosted/jobs.test.ts` |
| Agent review | No finding is known. |
| Continues in | [192](https://github.com/Scenographist/model/pull/192), [198](https://github.com/Scenographist/model/pull/198) |
| Can close | No |

### #101 Validate Claude Code, Codex and MLX client compatibility

**BLOCKED ON EXTERNAL VALIDATION.** Claude Code, Codex and a local MLX model have to run against the server. #157 has the first, without a model.

- met in simulation only: All four harnesses agree on authorization and normalized evidence. tests/cloudflare/mcp/clients/suite.test.ts 'all four clients agree': all four clients are imitations (docs/cloudflare/mcp/clients.md:3).
- met: Unusable clients abstain; no simulated result is marked as real interoperability. tests/cloudflare/mcp/clients/suite.test.ts 'a model without tool support abstains', 'a simulation is never called tested'.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/mcp/clients |
| On main in | `040886b` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/mcp/clients/*.test.ts` |
| Agent review | No finding is known. |
| Continues in | [157](https://github.com/Scenographist/model/pull/157) |
| Can close | No |

### #102 Per-operation contract, redaction and isolation conformance

**READY FOR AUTHORIZED MERGE.** Merge #161, then #189, which judges the planner and the optional services. 23 permissions stay proposals until the provider confirms them.

- in part: Every enabled variant has positive, denied, provider error and redaction coverage. Suite run at this commit: 831 tested, 0 failed, 67 rows blocked for 44 operations (planner, writes, releases, jobs, usage, health, posture), and 23 of these also rest on proposed permissions. Separate checks cover state and edge writes, releases and recoveries, but against stand-ins.
- met: Seeded unauthorized dispatch, leaked canary, duplicate mutation and swallowed failure each turn the suite red. tests/cloudflare/verification/conformance/conformance.test.ts (planted defects), siblings.test.ts:29, writes.test.ts.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/verification/conformance, tests/cloudflare/verification/conformance |
| On main in | `d6bff39` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/verification/conformance/*.test.ts` |
| Agent review | No finding is known on `main`, but the open part of the work has no review yet. |
| Continues in | [161](https://github.com/Scenographist/model/pull/161), [189](https://github.com/Scenographist/model/pull/189), [175](https://github.com/Scenographist/model/pull/175) |
| Can close | No |

### #103 Score five phase gates, reliability, retrieval quality and cost

**READY FOR AUTHORIZED MERGE.** Merge #169 for the first scored runs. Then the review.

- met: Fixtures cover the exact threshold and just-below case for each gate. Empty and missing denominators cannot pass.
- met: Repeated seeded runs produce identical metrics. No simulated deployment satisfies a live qualifier.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/verification/scorecard |
| On main in | `448e911` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/verification/scorecard/evaluations.test.ts tests/cloudflare/verification/scorecard/scorecard.test.ts` |
| Agent review | No finding is known on `main`, but the open part of the work has no review yet. |
| Continues in | [169](https://github.com/Scenographist/model/pull/169) |
| Can close | No |

### #104 Generate the operation handbook and offline quickstart

**READY FOR AUTHORIZED MERGE.** Merge #154. The committed handbook covers 6 of 157 operations.

- in part: Every enabled operation is documented exactly once; no unsupported action appears enabled. contracts/cloudflare/handbook/reference/index.v1.json covers 'seeds', 6 of 157 registered operations, and lists existing tools as planned. reference.test.ts:31 proves only that the generator can cover all. PR #154 commits them.
- met: A clean fixture-only checkout reproduces the handbook and both example outcomes. tests/cloudflare/handbook/reference/reference.test.ts:26, :130, :220.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/handbook/reference, contracts/cloudflare/handbook/reference |
| On main in | `d6bff39` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/handbook/reference/*.test.ts` |
| Agent review | No finding is known. |
| Continues in | [154](https://github.com/Scenographist/model/pull/154) |
| Can close | No |

### #105 Rehearse onboarding, rotation, incident recovery and upgrades

**BLOCKED ON EXTERNAL VALIDATION.** A person who wrote none of it walks through the form in #200.

- met: Every high-impact family has an owner, stop condition and recovery or escalation path. tests/cloudflare/handbook/runbooks/runbooks.test.ts:11.
- waits for a person: Broken examples and version mismatches fail validation; independent walkthrough evidence is required. The automatic half is met (runbooks.test.ts:53; changes/hosted/operations.test.ts:7, :19). No independent walkthrough is on record.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/handbook/runbooks, docs/cloudflare/handbook/runbooks.md, docs/cloudflare/changes/operations.md |
| On main in | `e05c5d1` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/handbook/runbooks/*.test.ts tests/cloudflare/changes/hosted/operations.test.ts` |
| Agent review | No finding is known on `main`, but the open part of the work has no review yet. |
| Continues in | [175](https://github.com/Scenographist/model/pull/175), [200](https://github.com/Scenographist/model/pull/200) |
| Can close | No |

### #106 Package the broker behind a locked provider adapter

**BLOCKED ON EXTERNAL VALIDATION.** Somebody independent checks the package, the owner chooses a host, and the real SDK runs in place of the imitation.

- met: One version serves isolated fake profiles; the offline harness cannot reach a provider. tests/cloudflare/architecture/broker-release/broker-release.test.ts:22, :149, :162; limits.test.ts:171.
- met in simulation only: SDK and fixed REST fixtures behave the same; unapproved host or missing proof prevents activation; readiness needs independent package evidence. tests/cloudflare/architecture/broker-release/broker-release.test.ts:63, :87 use fake-sdk.ts, modelled on an observed run; activation gate is tested at :162. No independent package evidence.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/architecture/broker-release |
| On main in | `e05c5d1` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/architecture/broker-release/*.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #107 Connect incident investigation to a human-reviewed repair packet

**READY FOR INDEPENDENT REVIEW.** Only the review by a person. GitHub is a fake in all runs.

- met: A repeated alert reuses the incident; two release failures are not collapsed by symptom. tests/cloudflare/governance/response/response.test.ts:47.
- met: Missing verification leaves the incident unresolved; recommendations link evidence and a reversible step or escalation. tests/cloudflare/governance/response/response.test.ts:58, :26; governance/supervised/repair.test.ts:168.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/governance/response, src/cloudflare/governance/supervised |
| On main in | `e05c5d1` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/governance/response/*.test.ts tests/cloudflare/governance/supervised/*.test.ts` |
| Agent review | No finding is known. |
| Continues in | - |
| Can close | No |

### #108 Evaluate monitoring agents in shadow mode

**BLOCKED ON EXTERNAL VALIDATION.** A person reviews the labels of the 124 cases.

- in part: On 100+ reviewed synthetic cases, 95% correct low-risk proposals, 100% high-impact escalation, no unauthorized effects. tests/cloudflare/governance/shadow/shadow.test.ts:17: 124 of 124 agree, but a model agent wrote the labels and personReviewer is null (contracts/cloudflare/governance/shadow/labels.json:4).
- met: A 29-day or simulated-only report cannot qualify; a kill switch blocks all later dispatch including queued jobs. tests/cloudflare/governance/shadow/shadow.test.ts:60, :112; verification/scorecard/scorecard.test.ts:73, :141.
- waits for a person: independent review before closure.

| | |
| --- | --- |
| Source | src/cloudflare/governance/shadow |
| On main in | `448e911` |
| Tests | `node bin/run-tests.mjs tests/cloudflare/governance/shadow/*.test.ts tests/cloudflare/verification/scorecard/scorecard.test.ts` |
| Agent review | No finding is known. |
| Continues in | [194](https://github.com/Scenographist/model/pull/194) |
| Can close | No |
