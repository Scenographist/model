# Completion matrix

State of 25 December 2026, `main` at `ff63b10`. 68 implementation issues and 11 epics are open.

**None can be closed today.** Every issue asks for an independent review before closure, and no pull request in this repository has a review by a person. Reviews by agents are useful. They are not that review.

48 of the 68 meet all their own criteria on `main`. For those the review is what is left, together with the outside steps named in the last column. Most of the evidence is synthetic, as the issues allow.

## How to read it

Two agents compared each criterion with the code and tests on `main` and ran the tests that belong to it. Of 170 criteria 132 are met, 6 only in simulation, 8 in part, 23 not on `main` yet and 1 waits for a person. There is no column for the review, because the answer is the same for all: none on record.

- **Session** is the one that owns the issue in this wave. All sessions confirmed their lists.
- **On main** is the latest merge that brought it.
- **Open** lists pull requests that continue it. They do not count as met.
- The tests of an issue are in the folder named like its code.

An entry changes when its issue, code or a review changes. Whoever closes an issue adds the reviewer and the receipt there.

## Issues

| Issue | Session | Criteria met | On main | Open | What is missing besides the review |
| --- | --- | --- | --- | --- | --- |
| #2 Workspace and offline test runner | 01 | 2 of 2 | `fbe1ae8` | [163](https://github.com/Scenographist/model/pull/163) | Only the review |
| #3 Product lock and source map | 01 | 2 of 2 | `b36797f` | [159](https://github.com/Scenographist/model/pull/159), [163](https://github.com/Scenographist/model/pull/163) | CI has no product checkout, so the 2,681-blob test is skipped there. |
| #4 Research reconciliation | 04 | 1 of 3 (2 simulated only) | `3f3c47e` | [182](https://github.com/Scenographist/model/pull/182) | The real Drive exports have never been read, and somebody else has to compare the counts and review rights. |
| #5 Quarantine and zero-egress policy | 01 | 2 of 2 | `93e84a0` | [163](https://github.com/Scenographist/model/pull/163) | Research intake does not use the quarantine yet. |
| #6 Signed admissions | 01 | 3 of 3 | `93e84a0` | [158](https://github.com/Scenographist/model/pull/158), [163](https://github.com/Scenographist/model/pull/163) | CI skips most of these tests because it has no product checkout. |
| #7 Blind evaluation contracts | 06 | 0 of 3 (3 not on main) | none | [151](https://github.com/Scenographist/model/pull/151), [164](https://github.com/Scenographist/model/pull/164) | PR 151 must be merged; PR 43 is still open. |
| #8 Scene contract binding | 04 | 3 of 3 | `b36797f` | - | CI skips the test because it has no product checkout. |
| #9 Symbol index and coverage | 04 | 4 of 4 | `b36797f` | [170](https://github.com/Scenographist/model/pull/170) | The coverage reference has no independent reviewer, and L1 stays blocked by Python (77.1%) and SQL (86.5%). |
| #10 Permission-aware retrieval | 04 | 2 of 3 (1 in part) | `3f3c47e` | [166](https://github.com/Scenographist/model/pull/166), [170](https://github.com/Scenographist/model/pull/170) | Metrics rest on 21 invented queries over 15 chunks, and latency is reported overall only. |
| #13 Local inference benchmarks | 06 | 2 of 3 (1 simulated only) | `3b3f5ca` | [166](https://github.com/Scenographist/model/pull/166) | A real plan needs an approved model, a machine and thresholds set by the owner. |
| #14 Read-only repository assistant | 04 | 3 of 3 | `b36797f` | [170](https://github.com/Scenographist/model/pull/170) | Answers come from a script and not from a model. |
| #15 Verified repair memory | 04 | 3 of 3 | `3f3c47e` | [180](https://github.com/Scenographist/model/pull/180) | All repairs are synthetic. |
| #16 Routing and fenced worktrees | 04 | 4 of 4 | `93e84a0` | [181](https://github.com/Scenographist/model/pull/181) | The owner has not set the intervention limit, so L3 stays blocked. |
| #17 Isolated code changes | 04 | 2 of 2 | `93e84a0` | [181](https://github.com/Scenographist/model/pull/181) | CI skips the sandbox tests, which need Bubblewrap and a product checkout. |
| #18 Advisory CI evidence | 04 | 3 of 3 | `93e84a0` | - | CI skips these tests because it has no product checkout. |
| #19 Patch review and draft PR packet | 04 | 2 of 2 | `93e84a0` | - | Only the review |
| #20 Experience graph | 05 | 2 of 2 | `b36797f` | [160](https://github.com/Scenographist/model/pull/160) | Only synthetic scenes were used. |
| #21 Frozen scene fixtures | 05 | 0 of 3 (3 not on main) | none | [151](https://github.com/Scenographist/model/pull/151), [185](https://github.com/Scenographist/model/pull/185) | PR 151 must be merged; PR 44 was merged into the branch of PR 43 and never reached main. |
| #22 Typed edit proposals and undo | 05 | 4 of 4 | `b36797f` | - | Only the review |
| #23 Geometry verification | 05 | 2 of 3 (1 in part) | `f4e4cbe` | [152](https://github.com/Scenographist/model/pull/152) | Twelve of the 20 operations in the case set lack a normal, boundary or counterexample case. |
| #24 Clearance, sight and routes | 05 | 3 of 3 | `f4e4cbe` | - | Only the review |
| #25 Scene questions with evidence | 05 | 2 of 3 (1 in part) | `b36797f` | [160](https://github.com/Scenographist/model/pull/160), [185](https://github.com/Scenographist/model/pull/185) | The three-room exhibition test needs src/scene/fixtures, which is only in open PR 151. |
| #26 Render comparison | 05 | 0 of 3 (3 not on main) | none | [151](https://github.com/Scenographist/model/pull/151), [168](https://github.com/Scenographist/model/pull/168), [185](https://github.com/Scenographist/model/pull/185) | PR 151 must be merged; PR 45 was merged into the branch of PR 43 and never reached main. |
| #28 CAD and BIM fidelity | 05 | 2 of 2 | `f4e4cbe` | [167](https://github.com/Scenographist/model/pull/167) | Only the review |
| #29 Seven receiver profiles | 05 | 3 of 3 | `f4e4cbe` | [167](https://github.com/Scenographist/model/pull/167) | No receiving application was run. |
| #30 Cue and sensor replay | 05 | 0 of 4 (4 not on main) | none | [151](https://github.com/Scenographist/model/pull/151) | PR 151 must be merged; PR 49 was merged into the branch of PR 43 and never reached main. |
| #31 Simulation claims | 05 | 3 of 3 | `f4e4cbe` | - | Only the review |
| #32 Asset rights | 04 | 3 of 3 | `3f3c47e` | - | No real asset or license was reviewed. |
| #33 Second revision, four handoffs | 05 | 3 of 3 | `fc35010` | [165](https://github.com/Scenographist/model/pull/165), [185](https://github.com/Scenographist/model/pull/185) | No professional and no receiving application took part. |
| #34 Drawing and image evidence | 04 | 2 of 2 | `3f3c47e` | [177](https://github.com/Scenographist/model/pull/177) | All readers are mocks. |
| #35 Layout alternatives | 05 | 3 of 3 | `f4e4cbe` | - | Only the review |
| #36 Fifty-task pilot readiness | 06 | 0 of 4 (4 not on main) | none | [151](https://github.com/Scenographist/model/pull/151) | PR 151 must be merged; PR 51 was merged into the branch of PR 43 and never reached main. |
| #37 Matched blind trials | 06 | 0 of 3 (3 not on main) | none | [151](https://github.com/Scenographist/model/pull/151), [169](https://github.com/Scenographist/model/pull/169) | PR 151 must be merged; PR 52 was merged into the branch of PR 43 and never reached main. |
| #38 Local evaluation dashboard | 06 | 0 of 3 (3 not on main) | none | [151](https://github.com/Scenographist/model/pull/151) | PR 151 must be merged; PR 55 was merged into the branch of PR 43 and never reached main. |
| #39 Research gap queue | 04 | 3 of 3 | `3f3c47e` | [183](https://github.com/Scenographist/model/pull/183) | All gaps are synthetic. |
| #40 Adaptation decision | 04 | 3 of 3 | `3f3c47e` | [183](https://github.com/Scenographist/model/pull/183) | Only the review |
| #42 First local run rehearsal | 06 | 3 of 3 | `8eec3f2` | - | A real run also needs seven owner decisions and product changes. |
| #61 Reject repeated indexed triangles before trusting mesh volume or genus | 05 | 0 of 2 (2 in part) | `f4e4cbe` | [152](https://github.com/Scenographist/model/pull/152) | The product oracle still calls the doubled triangle watertight with genus 0, at the pin 0c376906 and in the local copy of c6376331; the product fix named in #152 is not merged. |
| #72 Freeze the broker boundary and integration decision | 01 | 2 of 2 | `82f8bf3` | [162](https://github.com/Scenographist/model/pull/162), [163](https://github.com/Scenographist/model/pull/163) | The owner has not decided where the broker runs, and no person has reviewed the boundary. |
| #74 Deterministic two-tenant transport and fault simulator | 06 | 2 of 2 | `040886b` | [150](https://github.com/Scenographist/model/pull/150) | Only the review |
| #75 Trusted project profiles, scoped handles and credential lifetimes | 01 | 2 of 2 | `040886b` | [153](https://github.com/Scenographist/model/pull/153), [163](https://github.com/Scenographist/model/pull/163), [175](https://github.com/Scenographist/model/pull/175) | identity.inspect is also not registered in the catalogue on main. |
| #82 Typed transport, pagination, retries and sanitized errors | 01 | 2 of 2 | `040886b` | [162](https://github.com/Scenographist/model/pull/162), [163](https://github.com/Scenographist/model/pull/163) | Only the review |
| #83 Operation policy and one-use human approvals | 01 | 2 of 2 | `040886b` | [153](https://github.com/Scenographist/model/pull/153), [163](https://github.com/Scenographist/model/pull/163) | On main the change planner does not run on this engine yet (#153). |
| #84 Redacted decisions, dispatch intents and recovery receipts | 01 | 2 of 2 | `040886b` | [153](https://github.com/Scenographist/model/pull/153), [156](https://github.com/Scenographist/model/pull/156), [163](https://github.com/Scenographist/model/pull/163) | On main the change planner does not use this ledger yet (#153 and #156, which conflict). |
| #85 List accounts and zones and build the resource graph | 02 | 2 of 2 | `040886b` | [171](https://github.com/Scenographist/model/pull/171), [173](https://github.com/Scenographist/model/pull/173) | Only the review |
| #86 Reconcile Worker versions, source, bindings, routes, builds and Pages | 02 | 2 of 2 | `d6bff39` | [150](https://github.com/Scenographist/model/pull/150), [171](https://github.com/Scenographist/model/pull/171), [173](https://github.com/Scenographist/model/pull/173) | Only the review |
| #87 Inspect D1, R2, KV, queue consumers and Durable Objects | 02 | 2 of 2 | `d6bff39` | [150](https://github.com/Scenographist/model/pull/150), [171](https://github.com/Scenographist/model/pull/171), [173](https://github.com/Scenographist/model/pull/173) | Only the review |
| #88 Discover optional AI, Vectorize, Workflow and Container capabilities | 02 | 2 of 2 | `d6bff39` | [173](https://github.com/Scenographist/model/pull/173) | The simulator has none of these services, so only fakes were used. |
| #89 Compile validated change plans from scoped intent and ownership | 03 | 2 of 2 | `d6bff39` | [148](https://github.com/Scenographist/model/pull/148), [156](https://github.com/Scenographist/model/pull/156), [174](https://github.com/Scenographist/model/pull/174) | Approvals and the ledger behind the planner are stand-ins on main. |
| #90 Collect DNS, TLS, WAF, Access and API Shield evidence | 02 | 2 of 2 | `d6bff39` | [171](https://github.com/Scenographist/model/pull/171), [173](https://github.com/Scenographist/model/pull/173) | Only the review |
| #91 Query Worker analytics, queue health and security events | 02 | 2 of 2 | `040886b` | [171](https://github.com/Scenographist/model/pull/171), [173](https://github.com/Scenographist/model/pull/173) | Only the review |
| #92 Correlate logs and traces with build, deployment and service health | 02 | 2 of 2 | `040886b` | [171](https://github.com/Scenographist/model/pull/171), [173](https://github.com/Scenographist/model/pull/173) | Only the review |
| #93 Estimate per-operation costs and detect usage anomalies | 02 | 2 of 2 | `040886b` | [173](https://github.com/Scenographist/model/pull/173) | Only the review |
| #94 Serve a policy-filtered MCP registry over isolated stdio | 03 | 2 of 2 | `040886b` | [157](https://github.com/Scenographist/model/pull/157), [184](https://github.com/Scenographist/model/pull/184) | Only the review |
| #95 Evaluate defensive baselines and verify remediation | 02 | 1 of 2 (1 simulated only) | `d6bff39` | [150](https://github.com/Scenographist/model/pull/150), [171](https://github.com/Scenographist/model/pull/171), [172](https://github.com/Scenographist/model/pull/172) | The security cases need labels by people, because all independent labels come from model agents, and the rules changed after the last blind set. |
| #96 Rehearse Worker builds, uploads and development deployments | 03 | 2 of 2 | `d6bff39` | [156](https://github.com/Scenographist/model/pull/156), [174](https://github.com/Scenographist/model/pull/174) | A real release also stays blocked until it is known what Cloudflare's version etag is. |
| #97 Plan D1, R2, KV and queue lifecycle changes | 03 | 2 of 2 | `d6bff39` | [174](https://github.com/Scenographist/model/pull/174), [184](https://github.com/Scenographist/model/pull/184) | Only the review |
| #98 Gate DNS, route, TLS, WAF, Access and secret recipes | 03 | 2 of 2 | `d6bff39` | [174](https://github.com/Scenographist/model/pull/174) | The committed tests try missing and foreign scope on only some of the nine variants; a separate probe in this audit saw all nine refuse. |
| #99 Verify paired releases and rehearse compatible rollback | 03 | 2 of 2 | `d6bff39` | [149](https://github.com/Scenographist/model/pull/149), [155](https://github.com/Scenographist/model/pull/155), [174](https://github.com/Scenographist/model/pull/174) | Only the review |
| #100 Cancellable MCP jobs, scoped sessions and optional HTTP | 03 | 2 of 2 | `040886b` | [149](https://github.com/Scenographist/model/pull/149), [155](https://github.com/Scenographist/model/pull/155), [184](https://github.com/Scenographist/model/pull/184) | A crash between job start and reservation needs a person until #149 lands. |
| #101 Validate Claude Code, Codex and MLX client compatibility | 03 | 1 of 2 (1 simulated only) | `040886b` | [157](https://github.com/Scenographist/model/pull/157) | Claude Code, Codex and a local MLX model have never been run against the server on main. |
| #102 Per-operation contract, redaction and isolation conformance | 06 | 1 of 2 (1 in part) | `040886b` | [161](https://github.com/Scenographist/model/pull/161), [175](https://github.com/Scenographist/model/pull/175) | The planner's 12 variants and the enabled optional services are not covered, 23 permissions rest on proposals, and no person has reviewed the expected answers. |
| #103 Score five phase gates, reliability, retrieval quality and cost | 06 | 2 of 2 | `448e911` | - | No connector run has been scored yet. |
| #104 Generate the operation handbook and offline quickstart | 01 | 1 of 2 (1 in part) | `d6bff39` | [154](https://github.com/Scenographist/model/pull/154), [163](https://github.com/Scenographist/model/pull/163) | The committed handbook covers 6 of the 157 registered operations until #154 is merged, and no person has reviewed it. |
| #105 Rehearse onboarding, rotation, incident recovery and upgrades | 06 | 1 of 2 (1 needs a person) | `448e911` | [175](https://github.com/Scenographist/model/pull/175) | A person who did not write the runbooks has to walk through them. |
| #106 Package the broker behind a locked provider adapter | 01 | 1 of 2 (1 simulated only) | `040886b` | [153](https://github.com/Scenographist/model/pull/153), [163](https://github.com/Scenographist/model/pull/163), [174](https://github.com/Scenographist/model/pull/174) | The owner has to choose a host, and somebody independent has to provide the package evidence. |
| #107 Connect incident investigation to a human-reviewed repair packet | 03 | 2 of 2 | `448e911` | [176](https://github.com/Scenographist/model/pull/176) | GitHub is a fake in all runs. |
| #108 Evaluate monitoring agents in shadow mode | 03 | 1 of 2 (1 in part) | `448e911` | - | A person has to review the labels of the 124 cases, which a model agent wrote. |

## Epics

| Epic | Children open | State |
| --- | --- | --- |
| #1 Programme: local engineering intelligence | 37 of 41 | Neither criterion can be shown: 37 of 41 listed tickets are open and no milestone names an independent human reviewer. |
| #62 Architecture, API contracts and delivery milestones | 3 of 4 | The architecture code is on main and simulated, but the host decision, independent review and phase evidence are missing; #73 was closed without a human review on record. |
| #63 Authentication, resource ownership, approval and audit | 3 of 3 | The checks for identity, approval and audit pass offline, but the children have no reviewed evidence. |
| #64 Discover resources and reconstruct the deployment graph | 4 of 4 | All resource families have deterministic fixtures, but the children have no reviewed evidence. |
| #65 Plan changes, deploy Workers and verify rollback | 5 of 5 | Preflight, receipts and single effects are shown on a simulator, but the children have no reviewed evidence. |
| #66 Assess defensive security configuration | 2 of 2 | Findings carry their evidence and nothing is probed, but independent adjudication by people is missing. |
| #67 Correlate telemetry, health, incidents and cost | 3 of 3 | Unknown data stays unknown in the tests, but the children have no reviewed evidence. |
| #68 Expose typed MCP tools to agents | 3 of 3 | Tools map to typed operations and tested policy, but real clients have not been run and the children have no reviewed evidence. |
| #69 Offline simulator, reliability tests and release gates | 3 of 3 | The gates work on made-up data, but no phase has a scored report from a connector run and coverage has gaps. |
| #70 Connector contracts, agent setup and operator runbooks | 2 of 2 | The runbooks exist, but the committed handbook covers 6 of 157 operations and nobody independent has walked through the runbooks. |
| #71 From supervised response to bounded autonomy | 2 of 2 | Human gates and the kill switch hold in simulation, but CF-P4 and CF-P5 need real evidence and people. |

An epic closes after its last child and its own exit criteria. A finished local implementation does not stand in for a qualification that needs a live account, a device or a person.

## Two things to settle

- #73 is closed as completed, and only agent reviews are on record for it. The owner may accept that or reopen it.
- Pull request 43 is replaced by 151. The seven issues that show nothing on `main` (#7, #21, #26, #30, #36, #37, #38) wait for 151.

## Shortest way to closing issues

1. Merge 151, so that the seven get to `main`.
2. Name one person as reviewer who wrote none of it.
3. Let them review by area, starting with identity and policy (#75, #83, #84), because the rest of the connector rests on them. Then the geometry (#24, #28, #29, #31, #35).
4. Close each issue with a link to that review and to the tests.
