# Completion matrix

State of 26 December 2026, `main` at `48bf4a5`. 68 implementation issues and 11 epics are open.

**None can close today.** Every issue asks for an independent review before closure, and none has one by a person. Reviews by agents are useful. They are not that review.

| State | Issues |
| --- | ---: |
| COMPLETE AND VERIFIED | 0 |
| READY FOR AUTHORIZED MERGE | 5 |
| READY FOR INDEPENDENT REVIEW | 54 |
| BLOCKED ON TECHNICAL IMPLEMENTATION | 1 |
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
| #2 Workspace and offline test runner | 01 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | - | Only the review by a person. |
| #3 Product lock and source map | 01 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | - | Only the review by a person. CI has no product, so its product tests run only by hand. |
| #4 Research reconciliation | 04 | BLOCKED ON OWNER DECISION | 1 of 3 | `48bf4a5` | - | The owner has to allow reading the real Drive exports and name who checks counts and rights. Then the real import runs. |
| #5 Quarantine and zero-egress policy | 01 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | - | Only the review by a person. |
| #6 Signed admissions | 01 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `48bf4a5` | - | Only the review by a person. |
| #7 Blind evaluation contracts | 06 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `48bf4a5` | - | Only the review by a person. Before any qualification, independent people have to write sealed tasks. The request came with #164. |
| #8 Scene contract binding | 04 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `b36797f` | - | Only the review by a person. |
| #9 Symbol index and coverage | 04 | READY FOR INDEPENDENT REVIEW | 4 of 4 | `48bf4a5` | - | Only the review by a person. L1 stays blocked at the pin: Python 77.1%, SQL 86.5%, needs 90%. |
| #10 Permission-aware retrieval | 04 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `48bf4a5` | - | Only the review by a person. |
| #13 Local inference benchmarks | 06 | BLOCKED ON OWNER DECISION | 2 of 3 | `48bf4a5` | - | The owner sets the limits and approves a model and a machine. Nothing was measured on a GPU or with MLX. |
| #14 Read-only repository assistant | 04 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `b36797f` | - | Only the review by a person. Answers come from a script and not from a model. |
| #15 Verified repair memory | 04 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `84933b5` | - | Only the review by a person. |
| #16 Routing and fenced worktrees | 04 | READY FOR INDEPENDENT REVIEW | 4 of 4 | `67fbffb` | [202](https://github.com/Scenographist/model/pull/202) | Only the review by a person. The owner has not set the intervention limit, so L3 stays blocked, as the issue asks. |
| #17 Isolated code changes | 04 | READY FOR AUTHORIZED MERGE | 2 of 2 | `93e84a0` | [206](https://github.com/Scenographist/model/pull/206) | Merge #206: a sandboxed job can outlive an owner that is killed in the first milliseconds (reproduced on `main`). Then the review. |
| #18 Advisory CI evidence | 04 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `93e84a0` | - | Only the review by a person. |
| #19 Patch review and draft PR packet | 04 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `93e84a0` | - | Only the review by a person. |
| #20 Experience graph | 05 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `b36797f` | - | Only the review by a person. |
| #21 Frozen scene fixtures | 05 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `48bf4a5` | - | Only the review by a person. Three frozen answers were disputed and worked out again in #190. The reviewer should look at them. |
| #22 Typed edit proposals and undo | 05 | READY FOR INDEPENDENT REVIEW | 4 of 4 | `48bf4a5` | - | Only the review by a person. |
| #23 Geometry verification | 05 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `48bf4a5` | - | Only the review by a person. |
| #24 Clearance, sight and routes | 05 | READY FOR INDEPENDENT REVIEW | 2 of 3 | `48bf4a5` | - | Only the review by a person. |
| #25 Scene questions with evidence | 05 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `850433b` | - | Only the review by a person. |
| #26 Render comparison | 05 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `48bf4a5` | - | Only the review by a person. No physical GPU was used. |
| #28 CAD and BIM fidelity | 05 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `f4e4cbe` | - | Only the review by a person. |
| #29 Seven receiver profiles | 05 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `48bf4a5` | - | Only the review by a person. |
| #30 Cue and sensor replay | 05 | READY FOR INDEPENDENT REVIEW | 4 of 4 | `058935a` | - | Only the review by a person. |
| #31 Simulation claims | 05 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `f4e4cbe` | - | Only the review by a person. |
| #32 Asset rights | 04 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `48bf4a5` | - | Only the review by a person. No real asset or license was reviewed. |
| #33 Second revision, four handoffs | 05 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `fc35010` | - | Only the review by a person. No professional took part. |
| #34 Drawing and image evidence | 04 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | - | Only the review by a person. |
| #35 Layout alternatives | 05 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `850433b` | - | Only the review by a person. |
| #36 Fifty-task pilot readiness | 06 | READY FOR INDEPENDENT REVIEW | 4 of 4 | `48bf4a5` | - | Only the review by a person. The pilot itself needs fifty real tasks and people. |
| #37 Matched blind trials | 06 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `48bf4a5` | - | Only the review by a person. |
| #38 Local evaluation dashboard | 06 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `48bf4a5` | - | Only the review by a person. |
| #39 Research gap queue | 04 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `48bf4a5` | - | Only the review by a person. |
| #40 Adaptation decision | 04 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `3f3c47e` | - | Only the review by a person. |
| #42 First local run rehearsal | 06 | READY FOR INDEPENDENT REVIEW | 3 of 3 | `48bf4a5` | - | Only the review by a person. A real run also needs seven decisions of the owner. |
| #61 Reject repeated indexed triangles before trusting mesh volume or genus | 05 | BLOCKED ON TECHNICAL IMPLEMENTATION | 0 of 3 | `48bf4a5` | - | The product has to refuse a doubled triangle, and the pin has to move. The model adapter closes the way only in part. |
| #72 Freeze the broker boundary and integration decision | 01 | BLOCKED ON OWNER DECISION | 2 of 2 | `48bf4a5` | - | The owner chooses where the broker runs. Then the review. |
| #74 Deterministic two-tenant transport and fault simulator | 06 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | [189](https://github.com/Scenographist/model/pull/189) | Only the review by a person. |
| #75 Trusted project profiles, scoped handles and credential lifetimes | 01 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | - | Only the review by a person. |
| #82 Typed transport, pagination, retries and sanitized errors | 01 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | - | Only the review by a person. |
| #83 Operation policy and one-use human approvals | 01 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `e05c5d1` | - | Only the review by a person. |
| #84 Redacted decisions, dispatch intents and recovery receipts | 01 | READY FOR AUTHORIZED MERGE | 2 of 2 | `e05c5d1` | [193](https://github.com/Scenographist/model/pull/193) | Merge #193, so that no write leaves after its time. Then the review. The owner has not chosen the deployed store. |
| #85 List accounts and zones and build the resource graph | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | [171](https://github.com/Scenographist/model/pull/171) | Only the review by a person. |
| #86 Reconcile Worker versions, source, bindings, routes, builds and Pages | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | - | Only the review by a person. |
| #87 Inspect D1, R2, KV, queue consumers and Durable Objects | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | - | Only the review by a person. |
| #88 Discover optional AI, Vectorize, Workflow and Container capabilities | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | - | Only the review by a person. |
| #89 Compile validated change plans from scoped intent and ownership | 03 | READY FOR AUTHORIZED MERGE | 2 of 2 | `48bf4a5` | [193](https://github.com/Scenographist/model/pull/193) | Merge #193, so that no write leaves after its time. Then the review. |
| #90 Collect DNS, TLS, WAF, Access and API Shield evidence | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | [171](https://github.com/Scenographist/model/pull/171) | Only the review by a person. |
| #91 Query Worker analytics, queue health and security events | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `040886b` | [171](https://github.com/Scenographist/model/pull/171), [201](https://github.com/Scenographist/model/pull/201) | Only the review by a person. |
| #92 Correlate logs and traces with build, deployment and service health | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `040886b` | [171](https://github.com/Scenographist/model/pull/171), [201](https://github.com/Scenographist/model/pull/201) | Only the review by a person. |
| #93 Estimate per-operation costs and detect usage anomalies | 02 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `040886b` | [201](https://github.com/Scenographist/model/pull/201) | Only the review by a person. |
| #94 Serve a policy-filtered MCP registry over isolated stdio | 03 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | - | Only the review by a person. |
| #95 Evaluate defensive baselines and verify remediation | 02 | BLOCKED ON EXTERNAL VALIDATION | 1 of 2 | `d6bff39` | [172](https://github.com/Scenographist/model/pull/172) | People have to label the cases. The newest set meets the numbers of CF-P3, but agents wrote its labels. #172. |
| #96 Rehearse Worker builds, uploads and development deployments | 03 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `e05c5d1` | - | Only the review by a person. A real release also needs to know what the version etag of the provider is. |
| #97 Plan D1, R2, KV and queue lifecycle changes | 03 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `e05c5d1` | - | Only the review by a person. |
| #98 Gate DNS, route, TLS, WAF, Access and secret recipes | 03 | READY FOR AUTHORIZED MERGE | 2 of 2 | `48bf4a5` | [193](https://github.com/Scenographist/model/pull/193) | Merge #193. Then the review. |
| #99 Verify paired releases and rehearse compatible rollback | 03 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `e05c5d1` | - | Only the review by a person. |
| #100 Cancellable MCP jobs, scoped sessions and optional HTTP | 03 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | - | Only the review by a person. The HTTP contract is off. |
| #101 Validate Claude Code, Codex and MLX client compatibility | 03 | BLOCKED ON EXTERNAL VALIDATION | 1 of 2 | `48bf4a5` | - | Claude Code, Codex and a local MLX model have to run against the server. Claude Code did, without a model. |
| #102 Per-operation contract, redaction and isolation conformance | 06 | READY FOR AUTHORIZED MERGE | 1 of 2 | `48bf4a5` | [189](https://github.com/Scenographist/model/pull/189) | Merge #189, which judges the planner and the optional services. 23 permissions stay proposals until the provider confirms them. |
| #103 Score five phase gates, reliability, retrieval quality and cost | 06 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | - | Only the review by a person. |
| #104 Generate the operation handbook and offline quickstart | 01 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `48bf4a5` | - | Only the review by a person. The handbook has to be printed again after each change of the catalogue. |
| #105 Rehearse onboarding, rotation, incident recovery and upgrades | 06 | BLOCKED ON EXTERNAL VALIDATION | 1 of 2 | `48bf4a5` | - | A person who wrote none of it walks through the form from #200. |
| #106 Package the broker behind a locked provider adapter | 01 | BLOCKED ON EXTERNAL VALIDATION | 1 of 2 | `e05c5d1` | - | Somebody independent checks the package, the owner chooses a host, and the real SDK runs in place of the imitation. |
| #107 Connect incident investigation to a human-reviewed repair packet | 03 | READY FOR INDEPENDENT REVIEW | 2 of 2 | `e05c5d1` | - | Only the review by a person. GitHub is a fake in all runs. |
| #108 Evaluate monitoring agents in shadow mode | 03 | BLOCKED ON EXTERNAL VALIDATION | 1 of 2 | `48bf4a5` | - | A person reviews the labels of the 124 cases. |

## Epics

None can close. An epic closes after its last child and its own exit criteria.

| Epic | Children open | State |
| --- | --- | --- |
| #1 Local engineering intelligence | 37 of 41 | No milestone names a person as reviewer. All five stages are not qualified, 0 of 25 gates. |
| #62 Architecture and contracts | 3 of 4 (#72, #82, #106) | The owner has not chosen a host. #73 was closed without a review by a person. |
| #63 Identity, approval and audit | 3 of 3 (#75, #83, #84) | Works offline. No reviewed evidence. |
| #64 Resources and deployment graph | 4 of 4 (#85 to #88) | Every family has a fixture. The answers are checked in simulation only. |
| #65 Changes, deployment and rollback | 5 of 5 (#89, #96 to #99) | One write each in simulation. A late write, and a write beside an unknown one, need #193. |
| #66 Defensive security | 2 of 2 (#90, #95) | Findings carry evidence and nothing is probed. No case was judged by a person. |
| #67 Telemetry, incidents and cost | 3 of 3 (#91 to #93) | Unknown stays unknown in the tests. No reviewed evidence. |
| #68 MCP tools for agents | 3 of 3 (#94, #100, #101) | Claude Code ran without a model, Codex and MLX not at all. |
| #69 Simulator, tests and gates | 3 of 3 (#74, #102, #103) | Every phase has a report that can be repeated. None passes. |
| #70 Contracts, setup and runbooks | 2 of 2 (#104, #105) | The handbook covers every operation. Nobody independent has walked through the runbooks. |
| #71 From response to bounded autonomy | 2 of 2 (#107, #108) | Human gates and the kill switch hold in simulation. CF-P4 and CF-P5 have no real evidence. |

## Open pull requests

Reviews here are by agents. They are not approvals.

| Pull request | Head | What | Agent review |
| --- | --- | --- | --- |
| [171](https://github.com/Scenographist/model/pull/171) | `649f448` | One posture report | No finding open that blocks |
| [172](https://github.com/Scenographist/model/pull/172) | `6e8d2f3` | Exceptions, and the rules evaluated again | No finding open |
| [189](https://github.com/Scenographist/model/pull/189) | `032198f` | Planner and optional services in the conformance suite | Own work, not reviewed |
| [193](https://github.com/Scenographist/model/pull/193) | `fe33804` | No write after its time | No finding open |
| [201](https://github.com/Scenographist/model/pull/201) | `cf9f32d` | Incomplete evidence in signals | No finding open that blocks |
| [202](https://github.com/Scenographist/model/pull/202) | `8227c17` | Routing at the edges | No finding open that blocks. Some ordinary questions about logins go to a person |
| [205](https://github.com/Scenographist/model/pull/205) | `79b47f9` | This matrix, the list of skips and the stages | Own work, not reviewed |
| [206](https://github.com/Scenographist/model/pull/206) | `90a109c` | A job ends with its owner | No finding open that blocks |

### Order

Nothing is merged without the owner. Main at `48bf4a5` holds everything up to #200 except the ones below. They merge in this order without a conflict. All together, `scripts/product-tests.ts` ends with 0: 3,534 tests, 3,525 pass, 0 fail, 9 are skipped, each for a listed reason.

1. #193 and #206.
2. #172, #171, #201.
3. #189.
4. #205 with this matrix and the list of skips, then #202, whose product check needs that list.
5. Then `node bin/run.mjs scripts/assess-stages.ts --write`, because #172 brings a newer security set. No stage changes.

## For the owner

- **#73 is closed**, and only agent reviews are on record for it. Accept that or reopen it.
- **Name one person as reviewer** who wrote none of it. Start with #75, #83 and #84, because the rest of the connector rests on them.
- **Decide**: the host of the broker (#72, #106), access to the Drive exports (#4), and limits, model and machine for a first run (#13, #42).
- **Find people** for the labels of #95 and #108, the walkthrough of #105 and sealed tasks for #7.
