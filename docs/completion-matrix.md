# Completion matrix

State of 26 December 2026, `main` at `84933b5`. 68 implementation issues and 11 epics are open.

**None can close today.** Every issue asks for an independent review before closure, and none has one by a person. Reviews by agents are useful. They are not that review.

| State | Issues |
| --- | ---: |
| COMPLETE AND VERIFIED | 0 |
| READY FOR AUTHORIZED MERGE | 12 |
| READY FOR INDEPENDENT REVIEW | 43 |
| BLOCKED ON TECHNICAL IMPLEMENTATION | 5 |
| BLOCKED ON OWNER DECISION | 3 |
| BLOCKED ON EXTERNAL VALIDATION | 5 |

- **Complete and verified** needs all criteria on `main` and the review by a person.
- **Ready for authorized merge**: a pull request without an open finding brings what is missing.
- **Ready for independent review**: all own criteria are met on `main`. Open pull requests only add to it.
- **Blocked on technical implementation**: a criterion or a reproduced defect still needs code.
- **Blocked on owner decision** and **external validation**: code alone cannot do it.

[closure-packets.md](closure-packets.md) has the criteria, source, commit, test command and evidence of each issue. Most evidence is synthetic, as the issues allow. "On main" is the merge that brought the latest part.

## Issues

| Issue | Session | State | Criteria met | On main | Open | What is missing |
| --- | --- | --- | --- | --- | --- | --- |
| #2 Workspace and offline test runner | 01 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `fbe1ae8` | [163](https://github.com/Scenographist/model/pull/163) | Only the review by a person. |
| #3 Product lock and source map | 01 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `b36797f` | [159](https://github.com/Scenographist/model/pull/159), [163](https://github.com/Scenographist/model/pull/163) | Only the review by a person. CI has no product, so its product tests run only by hand. |
| #4 Research reconciliation | 04 | BLOCKED ON OWNER DECISION | 1 of 3 | `3f3c47e` | [182](https://github.com/Scenographist/model/pull/182), [195](https://github.com/Scenographist/model/pull/195) | #182 repairs a conflict that a missing License column hides. The owner has to allow reading the real Drive exports and name who checks counts and rights. Then the real import runs. |
| #5 Quarantine and zero-egress policy | 01 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `93e84a0` | [163](https://github.com/Scenographist/model/pull/163), [195](https://github.com/Scenographist/model/pull/195) | Only the review by a person. |
| #6 Signed admissions | 01 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `93e84a0` | [158](https://github.com/Scenographist/model/pull/158), [163](https://github.com/Scenographist/model/pull/163) | Only the review by a person. |
| #7 Blind evaluation contracts | 06 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `058935a` | [164](https://github.com/Scenographist/model/pull/164) | Only the review by a person. Before any qualification, independent people have to write sealed tasks. The request is in #164. |
| #8 Scene contract binding | 04 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `b36797f` | - | Only the review by a person. |
| #9 Symbol index and coverage | 04 | READY FOR INDEPENDENT REVIEW | 4 of 4 | `b36797f` | [170](https://github.com/Scenographist/model/pull/170) | Only the review by a person. L1 stays blocked at the pin: Python 77.1%, SQL 86.5%, needs 90%. |
| #10 Permission-aware retrieval | 04 | READY FOR AUTHORIZED MERGE | 2 of 3 | `3f3c47e` | [166](https://github.com/Scenographist/model/pull/166), [170](https://github.com/Scenographist/model/pull/170) | Merge #170, which measures latency by domain. Then the review. |
| #13 Local inference benchmarks | 06 | BLOCKED ON OWNER DECISION | 2 of 3 | `3b3f5ca` | [166](https://github.com/Scenographist/model/pull/166) | The owner sets the limits and approves a model and a machine. Nothing was measured on a GPU or with MLX. |
| #14 Read-only repository assistant | 04 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `b36797f` | - | Only the review by a person. Answers come from a script and not from a model. |
| #15 Verified repair memory | 04 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `84933b5` | - | Only the review by a person. |
| #16 Routing and fenced worktrees | 04 | READY FOR INDEPENDENT REVIEW | 4 of 4 | `67fbffb` | [202](https://github.com/Scenographist/model/pull/202) | Only the review by a person. The owner has not set the intervention limit, so L3 stays blocked, as the issue asks. |
| #17 Isolated code changes | 04 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `93e84a0` | - | Only the review by a person. |
| #18 Advisory CI evidence | 04 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `93e84a0` | - | Only the review by a person. |
| #19 Patch review and draft PR packet | 04 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `93e84a0` | - | Only the review by a person. |
| #20 Experience graph | 05 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `b36797f` | - | Only the review by a person. |
| #21 Frozen scene fixtures | 05 | BLOCKED ON TECHNICAL IMPLEMENTATION | 3 of 3 | `058935a` | [190](https://github.com/Scenographist/model/pull/190), [203](https://github.com/Scenographist/model/pull/203) | A door in front of its wall, or turned by 90 degrees, is accepted. #203 mends that, and has to be repaired in another part before it can be merged. Three frozen answers are disputed and wait for the same person. |
| #22 Typed edit proposals and undo | 05 | READY FOR INDEPENDENT REVIEW | 4 of 4 | `b36797f` | [190](https://github.com/Scenographist/model/pull/190) | Only the review by a person. |
| #23 Geometry verification | 05 | READY FOR AUTHORIZED MERGE | 2 of 3 | `058935a` | [187](https://github.com/Scenographist/model/pull/187) | Merge #187: 12 of 20 operations lack a kind of case, and a volume is given for some meshes that are not solids. Then the review. |
| #24 Clearance, sight and routes | 05 | BLOCKED ON TECHNICAL IMPLEMENTATION | 2 of 3 | `f4e4cbe` | [190](https://github.com/Scenographist/model/pull/190), [203](https://github.com/Scenographist/model/pull/203) | Merge #203 after its repair: it mends four wrong answers and brings one new false no. |
| #25 Scene questions with evidence | 05 | BLOCKED ON TECHNICAL IMPLEMENTATION | 3 of 3 | `058935a` | [203](https://github.com/Scenographist/model/pull/203) | #203 mends the comparison of a turned scene, and has to be repaired in another part before it can be merged. |
| #26 Render comparison | 05 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `058935a` | [191](https://github.com/Scenographist/model/pull/191) | Only the review by a person. No physical GPU was used. |
| #28 CAD and BIM fidelity | 05 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `f4e4cbe` | - | Only the review by a person. |
| #29 Seven receiver profiles | 05 | READY FOR AUTHORIZED MERGE | 2 of 3 | `f4e4cbe` | [197](https://github.com/Scenographist/model/pull/197) | Merge #197: a returned file with problems counts as a passed round trip. Then the review. |
| #30 Cue and sensor replay | 05 | READY FOR INDEPENDENT REVIEW | 4 of 4 | `058935a` | - | Only the review by a person. |
| #31 Simulation claims | 05 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `f4e4cbe` | - | Only the review by a person. |
| #32 Asset rights | 04 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `3f3c47e` | [199](https://github.com/Scenographist/model/pull/199) | Only the review by a person. No real asset or license was reviewed. |
| #33 Second revision, four handoffs | 05 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `fc35010` | - | Only the review by a person. No professional took part. |
| #34 Drawing and image evidence | 04 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `3f3c47e` | [177](https://github.com/Scenographist/model/pull/177) | Only the review by a person. |
| #35 Layout alternatives | 05 | BLOCKED ON TECHNICAL IMPLEMENTATION | 3 of 3 | `f4e4cbe` | [203](https://github.com/Scenographist/model/pull/203) | #203 mends the false infeasible, and has to be repaired in another part before it can be merged. |
| #36 Fifty-task pilot readiness | 06 | READY FOR INDEPENDENT REVIEW | 4 of 4 | `058935a` | [169](https://github.com/Scenographist/model/pull/169) | Only the review by a person. The pilot itself needs fifty real tasks and people. |
| #37 Matched blind trials | 06 | READY FOR AUTHORIZED MERGE | 2 of 3 | `058935a` | [186](https://github.com/Scenographist/model/pull/186) | Merge #186, which stops adding work classes together. Then the review. |
| #38 Local evaluation dashboard | 06 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `058935a` | [186](https://github.com/Scenographist/model/pull/186) | Only the review by a person. |
| #39 Research gap queue | 04 | READY FOR AUTHORIZED MERGE | 3 of 3 | `3f3c47e` | [183](https://github.com/Scenographist/model/pull/183) | Merge #183: the queue loses the second issue of a repeated receipt and accepts a failure from the future. Then the review. |
| #40 Adaptation decision | 04 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `3f3c47e` | - | Only the review by a person. |
| #42 First local run rehearsal | 06 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `8eec3f2` | [169](https://github.com/Scenographist/model/pull/169) | Only the review by a person. A real run also needs seven decisions of the owner. |
| #61 Reject repeated indexed triangles before trusting mesh volume or genus | 05 | BLOCKED ON TECHNICAL IMPLEMENTATION | 0 of 3 | `058935a` | [187](https://github.com/Scenographist/model/pull/187) | The product has to refuse a doubled triangle, and the pin has to move. #187 closes the way through the model adapter only in part. |
| #72 Freeze the broker boundary and integration decision | 01 | BLOCKED ON OWNER DECISION | 2 of 2 | `82f8bf3` | [162](https://github.com/Scenographist/model/pull/162) | The owner chooses where the broker runs. Then the review. |
| #74 Deterministic two-tenant transport and fault simulator | 06 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `040886b` | [161](https://github.com/Scenographist/model/pull/161), [189](https://github.com/Scenographist/model/pull/189) | Only the review by a person. |
| #75 Trusted project profiles, scoped handles and credential lifetimes | 01 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `e05c5d1` | [175](https://github.com/Scenographist/model/pull/175) | Only the review by a person. The operation `identity.inspect` waits for it too. |
| #82 Typed transport, pagination, retries and sanitized errors | 01 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `040886b` | [162](https://github.com/Scenographist/model/pull/162), [173](https://github.com/Scenographist/model/pull/173) | Only the review by a person. |
| #83 Operation policy and one-use human approvals | 01 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `e05c5d1` | - | Only the review by a person. |
| #84 Redacted decisions, dispatch intents and recovery receipts | 01 | READY FOR AUTHORIZED MERGE | 2 of 2 | `e05c5d1` | [193](https://github.com/Scenographist/model/pull/193) | Merge #193, so that no write leaves after its time. Then the review. The owner has not chosen the deployed store. |
| #85 List accounts and zones and build the resource graph | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `040886b` | [150](https://github.com/Scenographist/model/pull/150), [171](https://github.com/Scenographist/model/pull/171), [196](https://github.com/Scenographist/model/pull/196) | Only the review by a person. |
| #86 Reconcile Worker versions, source, bindings, routes, builds and Pages | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `d6bff39` | [150](https://github.com/Scenographist/model/pull/150), [196](https://github.com/Scenographist/model/pull/196) | Only the review by a person. |
| #87 Inspect D1, R2, KV, queue consumers and Durable Objects | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `d6bff39` | [196](https://github.com/Scenographist/model/pull/196) | Only the review by a person. |
| #88 Discover optional AI, Vectorize, Workflow and Container capabilities | 02 | READY FOR AUTHORIZED MERGE | 2 of 2 | `d6bff39` | [173](https://github.com/Scenographist/model/pull/173), [198](https://github.com/Scenographist/model/pull/198) | Merge #198, which stops counting versions of other workflows. Then the review. |
| #89 Compile validated change plans from scoped intent and ownership | 03 | READY FOR AUTHORIZED MERGE | 2 of 2 | `e05c5d1` | [188](https://github.com/Scenographist/model/pull/188), [193](https://github.com/Scenographist/model/pull/193) | Merge #193, so that no write leaves after its time. Then the review. |
| #90 Collect DNS, TLS, WAF, Access and API Shield evidence | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `d6bff39` | [171](https://github.com/Scenographist/model/pull/171), [173](https://github.com/Scenographist/model/pull/173) | Only the review by a person. |
| #91 Query Worker analytics, queue health and security events | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `040886b` | [171](https://github.com/Scenographist/model/pull/171), [201](https://github.com/Scenographist/model/pull/201) | Only the review by a person. |
| #92 Correlate logs and traces with build, deployment and service health | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `040886b` | [171](https://github.com/Scenographist/model/pull/171), [201](https://github.com/Scenographist/model/pull/201) | Only the review by a person. |
| #93 Estimate per-operation costs and detect usage anomalies | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `040886b` | [201](https://github.com/Scenographist/model/pull/201) | Only the review by a person. |
| #94 Serve a policy-filtered MCP registry over isolated stdio | 03 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `040886b` | [198](https://github.com/Scenographist/model/pull/198) | Only the review by a person. |
| #95 Evaluate defensive baselines and verify remediation | 02 | BLOCKED ON EXTERNAL VALIDATION | 1 of 2 | `d6bff39` | [172](https://github.com/Scenographist/model/pull/172) | People have to label the cases. The newest set meets the numbers of CF-P3, but agents wrote its labels. #172. |
| #96 Rehearse Worker builds, uploads and development deployments | 03 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `e05c5d1` | - | Only the review by a person. A real release also needs to know what the version etag of the provider is. |
| #97 Plan D1, R2, KV and queue lifecycle changes | 03 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `e05c5d1` | - | Only the review by a person. |
| #98 Gate DNS, route, TLS, WAF, Access and secret recipes | 03 | READY FOR AUTHORIZED MERGE | 1 of 2 | `e05c5d1` | [188](https://github.com/Scenographist/model/pull/188), [193](https://github.com/Scenographist/model/pull/193) | Merge #193 and #188, which has the tests for all nine variants. Then the review. |
| #99 Verify paired releases and rehearse compatible rollback | 03 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `e05c5d1` | - | Only the review by a person. |
| #100 Cancellable MCP jobs, scoped sessions and optional HTTP | 03 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `e05c5d1` | [192](https://github.com/Scenographist/model/pull/192), [198](https://github.com/Scenographist/model/pull/198) | Only the review by a person. The HTTP contract, which is off, refuses a renewed token until #198. |
| #101 Validate Claude Code, Codex and MLX client compatibility | 03 | BLOCKED ON EXTERNAL VALIDATION | 1 of 2 | `040886b` | [157](https://github.com/Scenographist/model/pull/157) | Claude Code, Codex and a local MLX model have to run against the server. #157 has the first, without a model. |
| #102 Per-operation contract, redaction and isolation conformance | 06 | READY FOR AUTHORIZED MERGE | 1 of 2 | `d6bff39` | [161](https://github.com/Scenographist/model/pull/161), [189](https://github.com/Scenographist/model/pull/189), [175](https://github.com/Scenographist/model/pull/175) | Merge #161, then #189, which judges the planner and the optional services. 23 permissions stay proposals until the provider confirms them. |
| #103 Score five phase gates, reliability, retrieval quality and cost | 06 | READY FOR AUTHORIZED MERGE | 2 of 2 | `448e911` | [169](https://github.com/Scenographist/model/pull/169) | Merge #169 for the first scored runs. Then the review. |
| #104 Generate the operation handbook and offline quickstart | 01 | READY FOR AUTHORIZED MERGE | 1 of 2 | `d6bff39` | [154](https://github.com/Scenographist/model/pull/154) | Merge #154. The committed handbook covers 6 of 157 operations. |
| #105 Rehearse onboarding, rotation, incident recovery and upgrades | 06 | BLOCKED ON EXTERNAL VALIDATION | 1 of 2 | `e05c5d1` | [175](https://github.com/Scenographist/model/pull/175), [200](https://github.com/Scenographist/model/pull/200) | A person who wrote none of it walks through the form in #200. |
| #106 Package the broker behind a locked provider adapter | 01 | BLOCKED ON EXTERNAL VALIDATION | 1 of 2 | `e05c5d1` | - | Somebody independent checks the package, the owner chooses a host, and the real SDK runs in place of the imitation. |
| #107 Connect incident investigation to a human-reviewed repair packet | 03 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `e05c5d1` | - | Only the review by a person. GitHub is a fake in all runs. |
| #108 Evaluate monitoring agents in shadow mode | 03 | BLOCKED ON EXTERNAL VALIDATION | 1 of 2 | `448e911` | [194](https://github.com/Scenographist/model/pull/194) | A person reviews the labels of the 124 cases. |

## Epics

None can close. An epic closes after its last child and its own exit criteria.

| Epic | Children open | State |
| --- | --- | --- |
| #1 Local engineering intelligence | 37 of 41 | No milestone names a person as reviewer. All five stages are not qualified, 0 of 25 gates. |
| #62 Architecture and contracts | 3 of 4 (#72, #82, #106) | The owner has not chosen a host. #73 was closed without a review by a person. |
| #63 Identity, approval and audit | 3 of 3 (#75, #83, #84) | Works offline. No reviewed evidence. |
| #64 Resources and deployment graph | 4 of 4 (#85 to #88) | Every family has a fixture. The count of versions in #88 waits for #198. |
| #65 Changes, deployment and rollback | 5 of 5 (#89, #96 to #99) | One write each in simulation. A late write, and a write beside an unknown one, need #193 and #188. |
| #66 Defensive security | 2 of 2 (#90, #95) | Findings carry evidence and nothing is probed. No case was judged by a person. |
| #67 Telemetry, incidents and cost | 3 of 3 (#91 to #93) | Unknown stays unknown in the tests. No reviewed evidence. |
| #68 MCP tools for agents | 3 of 3 (#94, #100, #101) | Claude Code ran without a model, Codex and MLX not at all. |
| #69 Simulator, tests and gates | 3 of 3 (#74, #102, #103) | Every phase has a report that can be repeated, once #169 is merged. None passes. |
| #70 Contracts, setup and runbooks | 2 of 2 (#104, #105) | The full handbook waits for #154. Nobody independent has walked through the runbooks. |
| #71 From response to bounded autonomy | 2 of 2 (#107, #108) | Human gates and the kill switch hold in simulation. CF-P4 and CF-P5 have no real evidence. |

## Open pull requests

Reviews here are by agents. They are not approvals.

| Pull request | Head | What | Agent review |
| --- | --- | --- | --- |
| [150](https://github.com/Scenographist/model/pull/150) | `d977fd0` | Public exposure of Workers and buckets | No finding open |
| [154](https://github.com/Scenographist/model/pull/154) | `8811135` | Handbook of all 157 operations | No finding open |
| [157](https://github.com/Scenographist/model/pull/157) | `0cf7351` | Claude Code against the fixture server | No finding open (brief look) |
| [158](https://github.com/Scenographist/model/pull/158) | `df340c2` | Terms, receipts and withdrawal of a model | No finding open (brief look) |
| [159](https://github.com/Scenographist/model/pull/159) | `0127777` | Product tests with one command | Own work, not reviewed |
| [161](https://github.com/Scenographist/model/pull/161) | `89c3adb` | Conformance of the connector | Own work, not reviewed |
| [162](https://github.com/Scenographist/model/pull/162) | `33418b6` | Hostile provider data | No finding open (brief look) |
| [163](https://github.com/Scenographist/model/pull/163) | `4d341e0` | Foundation gaps, and the product at main | No finding open (brief look) |
| [164](https://github.com/Scenographist/model/pull/164) | `8c1b5f9` | Public regression set | Own work, not reviewed |
| [166](https://github.com/Scenographist/model/pull/166) | `e849441` | Account of whole runs | Own work, not reviewed |
| [169](https://github.com/Scenographist/model/pull/169) | `b0c47e6` | Five stages and their gates | Own work, not reviewed |
| [170](https://github.com/Scenographist/model/pull/170) | `31f7fd2` | Code search | No finding open that blocks |
| [171](https://github.com/Scenographist/model/pull/171) | `2e823c1` | One posture report | Fix first: an approved address can change without a word |
| [172](https://github.com/Scenographist/model/pull/172) | `bef1756` | Exceptions, and the rules evaluated again | No finding open |
| [173](https://github.com/Scenographist/model/pull/173) | `23e18e8` | Calls compared with the API description | No finding open |
| [175](https://github.com/Scenographist/model/pull/175) | `c610e49` | Expected answers of `identity.inspect` | Own work, not reviewed |
| [177](https://github.com/Scenographist/model/pull/177) | `862f6e1` | The schema of the product on suggestions | No finding open that blocks |
| [179](https://github.com/Scenographist/model/pull/179) | `ce4ab22` | This matrix | Own work, not reviewed |
| [182](https://github.com/Scenographist/model/pull/182) | `4256052` | List of research records | No finding open |
| [183](https://github.com/Scenographist/model/pull/183) | `342d296` | Requests for research | No finding open |
| [186](https://github.com/Scenographist/model/pull/186) | `aa44f9e` | Each area per work class | Own work, not reviewed |
| [187](https://github.com/Scenographist/model/pull/187) | `d1337ea` | All 20 geometry operations | No finding open |
| [188](https://github.com/Scenographist/model/pull/188) | `5969eb4` | Edge and state variants on the merged host | No finding open. Conflicts with #193 |
| [189](https://github.com/Scenographist/model/pull/189) | `3460e61` | Planner and optional services in the conformance suite | Own work, not reviewed |
| [190](https://github.com/Scenographist/model/pull/190) | `8eac4c0` | Three disputed golden answers | No finding open |
| [191](https://github.com/Scenographist/model/pull/191) | `e3f92d4` | Render receipt | No finding open that blocks |
| [192](https://github.com/Scenographist/model/pull/192) | `4655714` | Audit record of each step of a job | No finding open |
| [193](https://github.com/Scenographist/model/pull/193) | `90e49ad` | No write after its time | No finding open |
| [194](https://github.com/Scenographist/model/pull/194) | `95f7d34` | Rehearsal of the incident path | No finding open that blocks |
| [195](https://github.com/Scenographist/model/pull/195) | `75e3db1` | Reading of research files | No finding open |
| [196](https://github.com/Scenographist/model/pull/196) | `cc8831c` | No absence without proof | Fix first: false absence, one level deeper |
| [197](https://github.com/Scenographist/model/pull/197) | `c0bf7d1` | Exchange files in the pinned applications | No finding open that blocks |
| [198](https://github.com/Scenographist/model/pull/198) | `2603b2d` | Renewed tokens, and versions of a workflow | No finding open |
| [199](https://github.com/Scenographist/model/pull/199) | `3be7602` | Withdrawn rights in handoffs | No finding open. Its text says more than the code does |
| [200](https://github.com/Scenographist/model/pull/200) | `b997947` | Runbooks replayed, form for the walkthrough | Own work, not reviewed |
| [201](https://github.com/Scenographist/model/pull/201) | `c77ad93` | Incomplete evidence in signals | No finding open that blocks |
| [202](https://github.com/Scenographist/model/pull/202) | `d775d40` | Routing at the edges | No finding open that blocks. Some ordinary questions about logins go to a person |
| [203](https://github.com/Scenographist/model/pull/203) | `676d8e3` | Routes, sight, doors and alternatives | Fix first: a false no beside an L-shaped wall with a short leg |

### Order

Nothing is merged without the owner. All pull requests together were tried in a throwaway tree, with the product at its pin: 3,510 tests, 3,505 pass, none fails, 5 are skipped and explained. The connector conformance there: 4,097 checks per composition, none fails, 67 blocked. #203 was at `d5e88d1` and #197 at `ce33626` in that run.

1. #193, then #188. They conflict in `hosted.ts`. Whoever comes second keeps both checks before the bytes leave. A test fails if either is lost.
2. #192, #194, #198, #157, #162.
3. #150, #172. Then #171 after its repair, #201 (it contains #171), #173, and #196 after its repair.
4. #161, #175, then #189. After #198 the last known failure is taken off the list. After #150 a small conflict in `world.ts` is resolved. With #173, `NOT_SIMULATED` in its matrix test becomes empty and the capability matrix is printed again.
5. #182, then #195. Then #183, #199, #170, #177 and #202.
6. #187, #190, #191, #197. #203 after its repair.
7. #163, #158, #164, #166, #186, #200.
8. #154, then print the handbook again.
9. #169, then `node bin/run.mjs scripts/assess-stages.ts --write`, because #172 brings a newer security set.
10. #159, then `node bin/run.mjs scripts/skips.ts --write`, because the others add tests that need the product. Last this matrix.

## For the owner

- **#73 is closed**, and only agent reviews are on record for it. Accept that or reopen it.
- **Name one person as reviewer** who wrote none of it. Start with #75, #83 and #84, because the rest of the connector rests on them.
- **Decide**: the host of the broker (#72, #106), access to the Drive exports (#4), and limits, model and machine for a first run (#13, #42).
- **Find people** for the labels of #95 and #108, the walkthrough of #105 and sealed tasks for #7.
