<!-- Written by scripts/issue-record.ts from contracts/program/issues.v1.json. Change that file. -->
# Completion matrix

State of 2026-12-27 13:54 UTC, `main` at `42bf2e53`. 105 implementation issues and 12 epics are open.

| State | Issues |
| --- | ---: |
| Complete and verified | 8 |
| Ready for authorized merge | 0 |
| Ready for independent review | 77 |
| CI failing | 1 |
| Implementation incomplete | 8 |
| Blocked on owner decision | 9 |
| Blocked on hardware | 3 |
| Blocked on external validation | 7 |

- **Complete and verified:** closed by the owner, with a review on record.
- **Ready for authorized merge:** a person has reviewed it and every check on GitHub passes.
- **Ready for independent review:** every criterion is met on `main` or in the named pull request. A review by an agent is not that review.
- **CI failing:** a test fails, on `main` or in a pull request.
- **Implementation incomplete:** a criterion still needs code.
- **Blocked:** code alone cannot meet a criterion. The last column says what can.

[closure-packets.md](closure-packets.md) has each criterion, the source, the tests and the evidence.

## What was tested

- **Main:** 3,597 tests ran with the product at the pin: 1 failed and 5 were skipped, each for a listed reason. Commit `42bf2e533b61aeea62765c919a43f06a724b6461`, product `0c3769060f444938eb1e9a7a3e7d8a85b444665f`.
- **All branches together:** 3,608 TypeScript tests, 4,113 with the product at the pin, 890 Rust tests and about 770 Python tests pass, and none fails. [What ran and what did not](https://github.com/Scenographist/model/blob/s06/stack-rehearsal/docs/native-migration/integration.md). Commit `d50a2cfa13202f83f7cbbd2ef152cea8ea97410a`. This says nothing about `main`.
- **Stages:** 0 of 25 gates of the five stages are met. That is judged on its own, in [stage-gates.md](stage-gates.md), and never from the number of merged pull requests.
- **Moved since that run:** [311](https://github.com/Scenographist/model/pull/311).

## Issues of the native programme

| Issue | Session | State | Criteria met | Pull requests | What is missing |
| --- | --- | --- | --- | --- | --- |
| [213](https://github.com/Scenographist/model/issues/213) Native architecture, ownership and stages | 06 | Ready for independent review | 2 in pull requests, of 2 | [253](https://github.com/Scenographist/model/pull/253) | The review by a person. |
| [214](https://github.com/Scenographist/model/issues/214) Product pin and native contracts | 06 | Blocked on owner decision | 2 in pull requests, of 3 | [249](https://github.com/Scenographist/model/pull/249), [259](https://github.com/Scenographist/model/pull/259) | At product main fe546ba4, 23 of 3,597 tests fail and none shows a defect of the product. To move the pin, the owner decides on the changed `calculate`, the simulation payloads, the admission checkpoint and four new kinds of scene equipment. |
| [215](https://github.com/Scenographist/model/issues/215) Python package and tensors | 01 | Ready for independent review | 3 in pull requests, of 3 | [271](https://github.com/Scenographist/model/pull/271) | The CUDA profile was never installed. Its licence needs a person. |
| [216](https://github.com/Scenographist/model/issues/216) GPU capabilities and dispatch | 04 | Ready for independent review | 2 in pull requests, of 2 | [251](https://github.com/Scenographist/model/pull/251) | Only a software driver was seen. No GPU. |
| [217](https://github.com/Scenographist/model/issues/217) Rust workspace and typed buffers | 02 | Ready for independent review | 3 in pull requests, of 3 | [254](https://github.com/Scenographist/model/pull/254), [310](https://github.com/Scenographist/model/pull/310) | The review by a person. |
| [218](https://github.com/Scenographist/model/issues/218) Research data for native workers | 05 | Blocked on owner decision | 2 in pull requests, of 3 | [265](https://github.com/Scenographist/model/pull/265) | Needs the export from the Drive folder that `research request` prints, an operator who registers the files, and rights for each record. |
| [219](https://github.com/Scenographist/model/issues/219) Signed admission of models and runtimes | 03 | Ready for independent review | 3 in pull requests, of 3 | [250](https://github.com/Scenographist/model/pull/250) | No real model can be admitted at the product pin. |
| [220](https://github.com/Scenographist/model/issues/220) CI for Rust, Python, protocol and GPU | 06 | Blocked on external validation | 2 in pull requests, of 3 | [260](https://github.com/Scenographist/model/pull/260), [297](https://github.com/Scenographist/model/pull/297) | GitHub starts about one job at a time for all branches. The same commands ran on a local machine for the merged tree. Whether `native` becomes a required check is for the owner. |
| [221](https://github.com/Scenographist/model/issues/221) Exact predicates and mesh topology in Rust | 02 | Ready for independent review | 3 in pull requests, of 3 | [255](https://github.com/Scenographist/model/pull/255), [298](https://github.com/Scenographist/model/pull/298), [309](https://github.com/Scenographist/model/pull/309) | 1.6 times as fast as TypeScript at 100,000 faces with the way there and back. The limit of the benchmark is 3, so it is not switched on. |
| [222](https://github.com/Scenographist/model/issues/222) One protocol for Python, Rust and TypeScript | 06 | Ready for independent review | 3 in pull requests, of 3 | [261](https://github.com/Scenographist/model/pull/261), [262](https://github.com/Scenographist/model/pull/262), [297](https://github.com/Scenographist/model/pull/297) | A binary frame is 3.3 times as fast as JSON for 1.2 MB. The limit was 5. |
| [223](https://github.com/Scenographist/model/issues/223) Trees over boxes and faces | 02 | Ready for independent review | 3 in pull requests, of 3 | [278](https://github.com/Scenographist/model/pull/278) | The review by a person. |
| [224](https://github.com/Scenographist/model/issues/224) Native view of a scene | 02 | Ready for independent review | 3 in pull requests, of 3 | [263](https://github.com/Scenographist/model/pull/263), [299](https://github.com/Scenographist/model/pull/299) | The review by a person. |
| [225](https://github.com/Scenographist/model/issues/225) Supervisor of local model processes | 03 | Ready for independent review | 3 in pull requests, of 3 | [258](https://github.com/Scenographist/model/pull/258) | The review by a person. |
| [226](https://github.com/Scenographist/model/issues/226) Samples of scenes and cues | 01 | Ready for independent review | 3 in pull requests, of 3 | [272](https://github.com/Scenographist/model/pull/272) | The labels come from a formula and not from people. |
| [227](https://github.com/Scenographist/model/issues/227) Benchmark of native code | 06 | Ready for independent review | 3 in pull requests, of 3 | [269](https://github.com/Scenographist/model/pull/269), [308](https://github.com/Scenographist/model/pull/308) | Somebody else than the author has to repeat a run. GPU, inference, embedding, the learned ranker and Blender are blocked. |
| [228](https://github.com/Scenographist/model/issues/228) Native index of source files | 05 | Blocked on external validation | 2 in pull requests, of 3 | [256](https://github.com/Scenographist/model/pull/256) | Lists for Python and SQL came from agents. There is none for Rust, shaders, C++ and configuration. |
| [229](https://github.com/Scenographist/model/issues/229) Embedding and reranking in Python | 05 | Blocked on owner decision | 2 in pull requests, of 3 | [277](https://github.com/Scenographist/model/pull/277) | An encoder with its licence has to be approved. |
| [230](https://github.com/Scenographist/model/issues/230) Native layout solver | 02 | Ready for independent review | 3 in pull requests, of 3 | [284](https://github.com/Scenographist/model/pull/284), [302](https://github.com/Scenographist/model/pull/302), [309](https://github.com/Scenographist/model/pull/309) | With 400 tries its best layout moves things 42% further than needed. |
| [231](https://github.com/Scenographist/model/issues/231) Files from CAD, BIM and mesh programs | 02 | Ready for independent review | 3 in pull requests, of 3 | [286](https://github.com/Scenographist/model/pull/286), [304](https://github.com/Scenographist/model/pull/304) | The review by a person. |
| [232](https://github.com/Scenographist/model/issues/232) llama.cpp | 03 | Ready for independent review | 3 in pull requests, of 3 | [264](https://github.com/Scenographist/model/pull/264) | No model was run. |
| [233](https://github.com/Scenographist/model/issues/233) Ranking without a trained model | 01 | Ready for independent review | 2 in pull requests, of 2 | [273](https://github.com/Scenographist/model/pull/273) | The review by a person. |
| [234](https://github.com/Scenographist/model/issues/234) MLX on Apple silicon | 03 | Blocked on hardware | 2 in pull requests, of 3 | [268](https://github.com/Scenographist/model/pull/268) | No Mac with Apple silicon. |
| [235](https://github.com/Scenographist/model/issues/235) vLLM on NVIDIA | 03 | Blocked on hardware | 2 in pull requests, of 3 | [280](https://github.com/Scenographist/model/pull/280) | No NVIDIA card. vLLM itself was never installed. |
| [236](https://github.com/Scenographist/model/issues/236) Drawings and images | 01 | Ready for independent review | 3 in pull requests, of 3 | [276](https://github.com/Scenographist/model/pull/276) | The review by a person. |
| [237](https://github.com/Scenographist/model/issues/237) Rays against boxes on a GPU | 04 | Blocked on hardware | 2 in pull requests, of 3 | [252](https://github.com/Scenographist/model/pull/252) | No GPU. A software driver gave right answers, and its times say nothing. |
| [238](https://github.com/Scenographist/model/issues/238) Light, sound and motion | 04 | Ready for independent review | 3 in pull requests, of 3 | [257](https://github.com/Scenographist/model/pull/257) | The review by a person. |
| [239](https://github.com/Scenographist/model/issues/239) Still images | 04 | Ready for independent review | 3 in pull requests, of 3 | [267](https://github.com/Scenographist/model/pull/267) | The review by a person. |
| [240](https://github.com/Scenographist/model/issues/240) Hybrid search | 05 | Implementation incomplete | 2 in pull requests, of 3 | [270](https://github.com/Scenographist/model/pull/270) | The present version does not reach that and is switched off, as the issue asks. New questions also need labels from people. |
| [241](https://github.com/Scenographist/model/issues/241) Cues, clocks and signals | 04 | Ready for independent review | 2 in pull requests, of 2 | [266](https://github.com/Scenographist/model/pull/266) | The review by a person. |
| [242](https://github.com/Scenographist/model/issues/242) Context for a question about a scene | 05 | Ready for independent review | 3 in pull requests, of 3 | [283](https://github.com/Scenographist/model/pull/283) | With the newest planner it needs one repair, which is on the integration branch. |
| [243](https://github.com/Scenographist/model/issues/243) First ranker of our own in PyTorch | 01 | Blocked on owner decision | 2 in pull requests, of 3 | [274](https://github.com/Scenographist/model/pull/274) | Training needs a signature for the data, an approved machine and the comparison with people of #291. Nothing was trained. |
| [244](https://github.com/Scenographist/model/issues/244) Jobs for native work | 04 | Ready for independent review | 3 in pull requests, of 3 | [282](https://github.com/Scenographist/model/pull/282) | The review by a person. |
| [245](https://github.com/Scenographist/model/issues/245) Agents that ask native programs | 05 | Ready for independent review | 3 in pull requests, of 3 | [285](https://github.com/Scenographist/model/pull/285) | The review by a person. |
| [246](https://github.com/Scenographist/model/issues/246) Planner with tools | 01 | Ready for independent review | 3 in pull requests, of 3 | [275](https://github.com/Scenographist/model/pull/275), [300](https://github.com/Scenographist/model/pull/300) | The review by a person. |
| [247](https://github.com/Scenographist/model/issues/247) Choosing and keeping runtimes | 03 | Ready for independent review | 2 in pull requests, of 2 | [281](https://github.com/Scenographist/model/pull/281), [305](https://github.com/Scenographist/model/pull/305) | No real model was measured. |
| [248](https://github.com/Scenographist/model/issues/248) Model service with native parts | 06 | Blocked on owner decision | 2 in pull requests, of 3 | [279](https://github.com/Scenographist/model/pull/279), [301](https://github.com/Scenographist/model/pull/301) | Product issues 1183 and 1184 decide the model and its place. Every native part stays at `off` or `shadow`. |
| [287](https://github.com/Scenographist/model/issues/287) Rehearsal of all branches together | 06 | Ready for independent review | 3 in pull requests, of 3 | [311](https://github.com/Scenographist/model/pull/311) | The review by a person. |
| [288](https://github.com/Scenographist/model/issues/288) Cancelling, withdrawing and publishing checkpoints | 01 | Ready for independent review | 2 in pull requests, of 2 | [274](https://github.com/Scenographist/model/pull/274) | Real training stays with #243. |
| [289](https://github.com/Scenographist/model/issues/289) Requests across a restart of the service | 03 | Implementation incomplete | 0, of 1 | - | The review by a person. |
| [290](https://github.com/Scenographist/model/issues/290) From the solver through the ranking to a preview | 02 | Implementation incomplete | 0, of 1 | - | The parts exist: solver, ranking worker and preview. The mapping between them does not. |
| [291](https://github.com/Scenographist/model/issues/291) Preferences of designers | 01 | Implementation incomplete | 0, of 1 | - | After the code it needs people. |
| [292](https://github.com/Scenographist/model/issues/292) Images with depth, normals and ids | 04 | Implementation incomplete | 0, of 1 | - | The review by a person. |
| [293](https://github.com/Scenographist/model/issues/293) Withdrawal through search, planner and memory | 05 | Implementation incomplete | 1 in pull requests, of 2 | [285](https://github.com/Scenographist/model/pull/285) | The review by a person. |
| [294](https://github.com/Scenographist/model/issues/294) Evidence for switching on, and trips that last | 03 | Implementation incomplete | 0, of 1 | - | The review by a person. |
| [295](https://github.com/Scenographist/model/issues/295) Requests with several steps | 05 | Implementation incomplete | 0, of 1 | - | The review by a person. |

## Other issues

| Issue | Session | State | Criteria met | Pull requests | What is missing |
| --- | --- | --- | --- | --- | --- |
| [2](https://github.com/Scenographist/model/issues/2) Workspace and offline test runner | 01 | Complete and verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/2) |
| [3](https://github.com/Scenographist/model/issues/3) Product lock and source map | 01 | Complete and verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/3) |
| [4](https://github.com/Scenographist/model/issues/4) Research reconciliation | 05 | Blocked on owner decision | 1 on main, of 3 | - | The owner has to allow reading the real Drive exports and name who checks counts and rights. Then the real import runs. |
| [5](https://github.com/Scenographist/model/issues/5) Quarantine and zero-egress policy | 01 | Complete and verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/5) |
| [6](https://github.com/Scenographist/model/issues/6) Signed admissions | 01 | Complete and verified | 3 on main, of 3 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/6) |
| [7](https://github.com/Scenographist/model/issues/7) Blind evaluation contracts | 06 | Ready for independent review | 3 on main, of 3 | - | Before any qualification, independent people have to write sealed tasks. The request came with #164. |
| [8](https://github.com/Scenographist/model/issues/8) Scene contract binding | 06 | Ready for independent review | 3 on main, of 3 | - | The review by a person. |
| [9](https://github.com/Scenographist/model/issues/9) Symbol index and coverage | 05 | Ready for independent review | 4 on main, of 4 | [256](https://github.com/Scenographist/model/pull/256) | L1 stays blocked at the pin: Python 77.1%, SQL 86.5%, needs 90%. |
| [10](https://github.com/Scenographist/model/issues/10) Permission-aware retrieval | 05 | Ready for independent review | 3 on main, of 3 | [270](https://github.com/Scenographist/model/pull/270), [277](https://github.com/Scenographist/model/pull/277) | The review by a person. |
| [13](https://github.com/Scenographist/model/issues/13) Local inference benchmarks | 03 | Blocked on owner decision | 2 on main, of 3 | - | The owner sets the limits and approves a model and a machine. Nothing was measured on a GPU or with MLX. |
| [14](https://github.com/Scenographist/model/issues/14) Read-only repository assistant | 05 | CI failing | 3 on main, of 3 | [249](https://github.com/Scenographist/model/pull/249) | One test with the product fails on main. The pull request repairs it. |
| [15](https://github.com/Scenographist/model/issues/15) Verified repair memory | 05 | Ready for independent review | 3 on main, of 3 | - | The review by a person. |
| [16](https://github.com/Scenographist/model/issues/16) Routing and fenced worktrees | 05 | Ready for independent review | 4 on main, of 4 | [202](https://github.com/Scenographist/model/pull/202) | The owner has not set the intervention limit, so L3 stays blocked, as the issue asks. |
| [17](https://github.com/Scenographist/model/issues/17) Isolated code changes | 05 | Ready for independent review | 2 on main, of 2 | [202](https://github.com/Scenographist/model/pull/202) | Its last repair, #206, is on `main`. |
| [18](https://github.com/Scenographist/model/issues/18) Advisory CI evidence | 06 | Ready for independent review | 3 on main, of 3 | [202](https://github.com/Scenographist/model/pull/202) | The review by a person. |
| [19](https://github.com/Scenographist/model/issues/19) Patch review and draft PR packet | 05 | Ready for independent review | 2 on main, of 2 | [202](https://github.com/Scenographist/model/pull/202) | The review by a person. |
| [20](https://github.com/Scenographist/model/issues/20) Experience graph | 02 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [21](https://github.com/Scenographist/model/issues/21) Frozen scene fixtures | 02 | Ready for independent review | 3 on main, of 3 | - | Three frozen answers were disputed and worked out again in #190. The reviewer should look at them. |
| [22](https://github.com/Scenographist/model/issues/22) Typed edit proposals and undo | 01 | Ready for independent review | 4 on main, of 4 | - | The review by a person. |
| [23](https://github.com/Scenographist/model/issues/23) Geometry verification | 02 | Ready for independent review | 3 on main, of 3 | - | The review by a person. |
| [24](https://github.com/Scenographist/model/issues/24) Clearance, sight and routes | 02 | Ready for independent review | 3 on main, of 3 | [309](https://github.com/Scenographist/model/pull/309) | The pull request repairs an unknown answer of the Rust code beside a door that nobody measured. |
| [25](https://github.com/Scenographist/model/issues/25) Scene questions with evidence | 05 | Ready for independent review | 3 on main, of 3 | [263](https://github.com/Scenographist/model/pull/263), [283](https://github.com/Scenographist/model/pull/283) | The review by a person. |
| [26](https://github.com/Scenographist/model/issues/26) Render comparison | 04 | Ready for independent review | 3 on main, of 3 | [267](https://github.com/Scenographist/model/pull/267) | The pull request draws both revisions offline, twice with the same values. No physical GPU was used. |
| [28](https://github.com/Scenographist/model/issues/28) CAD and BIM fidelity | 02 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [29](https://github.com/Scenographist/model/issues/29) Seven receiver profiles | 02 | Ready for independent review | 3 on main, of 3 | - | The review by a person. |
| [30](https://github.com/Scenographist/model/issues/30) Cue and sensor replay | 04 | Ready for independent review | 4 on main, of 4 | [267](https://github.com/Scenographist/model/pull/267), [266](https://github.com/Scenographist/model/pull/266) | In the pull requests the cues of the second revision survive a stop on every cue. |
| [31](https://github.com/Scenographist/model/issues/31) Simulation claims | 04 | Ready for independent review | 3 on main, of 3 | [267](https://github.com/Scenographist/model/pull/267), [257](https://github.com/Scenographist/model/pull/257) | In the pull request the light in the drawn picture is within 0.004% of the formula. |
| [32](https://github.com/Scenographist/model/issues/32) Asset rights | 05 | Ready for independent review | 3 on main, of 3 | - | No real asset or license was reviewed. |
| [33](https://github.com/Scenographist/model/issues/33) Second revision, four handoffs | 04 | Ready for independent review | 3 on main, of 3 | [267](https://github.com/Scenographist/model/pull/267) | No professional took part. The pull request joins all four handoffs in one record: stage passes technically with the files of the product; games, film and architecture are incomplete. |
| [34](https://github.com/Scenographist/model/issues/34) Drawing and image evidence | 01 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [35](https://github.com/Scenographist/model/issues/35) Layout alternatives | 02 | Ready for independent review | 3 on main, of 3 | - | The review by a person. |
| [36](https://github.com/Scenographist/model/issues/36) Fifty-task pilot readiness | 06 | Ready for independent review | 4 on main, of 4 | - | The pilot itself needs fifty real tasks and people. |
| [37](https://github.com/Scenographist/model/issues/37) Matched blind trials | 06 | Ready for independent review | 3 on main, of 3 | - | The review by a person. |
| [38](https://github.com/Scenographist/model/issues/38) Local evaluation dashboard | 06 | Ready for independent review | 3 on main, of 3 | - | The review by a person. |
| [39](https://github.com/Scenographist/model/issues/39) Research gap queue | 05 | Ready for independent review | 3 on main, of 3 | - | The review by a person. |
| [40](https://github.com/Scenographist/model/issues/40) Adaptation decision | 01 | Ready for independent review | 3 on main, of 3 | - | The review by a person. |
| [42](https://github.com/Scenographist/model/issues/42) First local run rehearsal | 03 | Ready for independent review | 3 on main, of 3 | - | A real run needs the decisions listed for the owner. |
| [61](https://github.com/Scenographist/model/issues/61) Reject repeated indexed triangles before trusting mesh volume or genus | 02 | Blocked on owner decision | 0, of 3 | [298](https://github.com/Scenographist/model/pull/298), [259](https://github.com/Scenographist/model/pull/259), [309](https://github.com/Scenographist/model/pull/309), [310](https://github.com/Scenographist/model/pull/310) | The product refuses the doubled triangle since its commit d6977f68, which is on its main. The pin has to move, and that needs the decisions of #214. |
| [72](https://github.com/Scenographist/model/issues/72) Freeze the broker boundary and integration decision | 06 | Blocked on owner decision | 2 on main, of 3 | - | The owner chose option A, one process with a local file, on 26 December. Still to answer: which machine and account, who pays, who operates and stops it, where the copies are, and how long records are kept. |
| [74](https://github.com/Scenographist/model/issues/74) Deterministic two-tenant transport and fault simulator | 06 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [75](https://github.com/Scenographist/model/issues/75) Trusted project profiles, scoped handles and credential lifetimes | 03 | Ready for independent review | 2 on main, of 2 | [212](https://github.com/Scenographist/model/pull/212), [307](https://github.com/Scenographist/model/pull/307) | The last operation, identity.inspect, is in the pull requests. |
| [82](https://github.com/Scenographist/model/issues/82) Typed transport, pagination, retries and sanitized errors | 01 | Complete and verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/82) |
| [83](https://github.com/Scenographist/model/issues/83) Operation policy and one-use human approvals | 01 | Complete and verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/83) |
| [84](https://github.com/Scenographist/model/issues/84) Redacted decisions, dispatch intents and recovery receipts | 01 | Complete and verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/84) |
| [85](https://github.com/Scenographist/model/issues/85) List accounts and zones and build the resource graph | 02 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [86](https://github.com/Scenographist/model/issues/86) Reconcile Worker versions, source, bindings, routes, builds and Pages | 02 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [87](https://github.com/Scenographist/model/issues/87) Inspect D1, R2, KV, queue consumers and Durable Objects | 02 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [88](https://github.com/Scenographist/model/issues/88) Discover optional AI, Vectorize, Workflow and Container capabilities | 02 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [89](https://github.com/Scenographist/model/issues/89) Compile validated change plans from scoped intent and ownership | 04 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [90](https://github.com/Scenographist/model/issues/90) Collect DNS, TLS, WAF, Access and API Shield evidence | 05 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [91](https://github.com/Scenographist/model/issues/91) Query Worker analytics, queue health and security events | 01 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [92](https://github.com/Scenographist/model/issues/92) Correlate logs and traces with build, deployment and service health | 01 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [93](https://github.com/Scenographist/model/issues/93) Estimate per-operation costs and detect usage anomalies | 01 | Ready for independent review | 2 on main, of 2 | [306](https://github.com/Scenographist/model/pull/306) | The pull request adds what one operation uses and costs. |
| [94](https://github.com/Scenographist/model/issues/94) Serve a policy-filtered MCP registry over isolated stdio | 03 | Ready for independent review | 2 on main, of 2 | [307](https://github.com/Scenographist/model/pull/307) | The review by a person. |
| [95](https://github.com/Scenographist/model/issues/95) Evaluate defensive baselines and verify remediation | 05 | Blocked on external validation | 1 on main, 1 in pull requests, of 3 | [303](https://github.com/Scenographist/model/pull/303) | People have to label the cases. The newest set has 1 of 50 clean cases flagged, and agents wrote its labels. The names of those who judge are claimed and not proven. |
| [96](https://github.com/Scenographist/model/issues/96) Rehearse Worker builds, uploads and development deployments | 04 | Ready for independent review | 2 on main, of 2 | - | A real release also needs to know what the version etag of the provider is. |
| [97](https://github.com/Scenographist/model/issues/97) Plan D1, R2, KV and queue lifecycle changes | 04 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [98](https://github.com/Scenographist/model/issues/98) Gate DNS, route, TLS, WAF, Access and secret recipes | 04 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [99](https://github.com/Scenographist/model/issues/99) Verify paired releases and rehearse compatible rollback | 04 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [100](https://github.com/Scenographist/model/issues/100) Cancellable MCP jobs, scoped sessions and optional HTTP | 03 | Ready for independent review | 2 on main, of 2 | - | The HTTP contract is off. |
| [101](https://github.com/Scenographist/model/issues/101) Validate Claude Code, Codex and MLX client compatibility | 03 | Blocked on external validation | 1 on main, of 2 | - | Claude Code, Codex and a local MLX model have to run against the server. Claude Code did, without a model. |
| [102](https://github.com/Scenographist/model/issues/102) Per-operation contract, redaction and isolation conformance | 06 | Ready for independent review | 2 on main, of 2 | - | 23 permissions stay proposals until the provider confirms them. |
| [103](https://github.com/Scenographist/model/issues/103) Score five phase gates, reliability, retrieval quality and cost | 06 | Ready for independent review | 2 on main, of 2 | - | The review by a person. |
| [104](https://github.com/Scenographist/model/issues/104) Generate the operation handbook and offline quickstart | 01 | Complete and verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/104) |
| [105](https://github.com/Scenographist/model/issues/105) Rehearse onboarding, rotation, incident recovery and upgrades | 06 | Blocked on external validation | 1 on main, of 2 | - | A person who wrote none of it walks through the form from #200. |
| [106](https://github.com/Scenographist/model/issues/106) Package the broker behind a locked provider adapter | 06 | Blocked on external validation | 1 on main, of 2 | - | The owner chose a separate package on one machine on 26 December. Still open: which machine, a build of the same digest by somebody else, and a real reader and sender of state. |
| [107](https://github.com/Scenographist/model/issues/107) Connect incident investigation to a human-reviewed repair packet | 05 | Ready for independent review | 1 on main, 1 in pull requests, of 2 | [303](https://github.com/Scenographist/model/pull/303) | On main, an undo could overwrite a newer change by somebody else, and a receipt alone could close an incident. The pull request repairs both. |
| [108](https://github.com/Scenographist/model/issues/108) Evaluate monitoring agents in shadow mode | 05 | Blocked on external validation | 1 on main, 1 in pull requests, of 3 | [303](https://github.com/Scenographist/model/pull/303) | A person reviews the labels of the 124 cases. |

## Epics

An epic closes after its last child and its own exit criteria.

| Epic | Children open | What is missing of its own |
| --- | --- | --- |
| [1](https://github.com/Scenographist/model/issues/1) Local engineering intelligence | 34 of 38 | No stage is qualified: 0 of 25 gates. Each milestone needs a person as reviewer. |
| [62](https://github.com/Scenographist/model/issues/62) Architecture and contracts of the connector | 2 of 3 | Machine, account and operator of the broker. |
| [63](https://github.com/Scenographist/model/issues/63) Identity, approval and audit | 1 of 3 | identity.inspect is in pull requests. |
| [64](https://github.com/Scenographist/model/issues/64) Resources and deployment graph | 4 of 4 | The answers were checked in simulation only. |
| [65](https://github.com/Scenographist/model/issues/65) Changes, deployment and rollback | 5 of 5 | No real account was changed. |
| [66](https://github.com/Scenographist/model/issues/66) Defensive security | 2 of 2 | No person has judged a case. |
| [67](https://github.com/Scenographist/model/issues/67) Telemetry, incidents and cost | 3 of 3 | - |
| [68](https://github.com/Scenographist/model/issues/68) MCP tools for agents | 3 of 3 | Codex and an MLX model never ran against it. |
| [69](https://github.com/Scenographist/model/issues/69) Simulator, tests and gates | 3 of 3 | Every phase has a report. None passes. |
| [70](https://github.com/Scenographist/model/issues/70) Contracts, setup and runbooks | 1 of 2 | Nobody independent has walked through the runbooks. |
| [71](https://github.com/Scenographist/model/issues/71) From response to bounded autonomy | 2 of 2 | The last two phases have no real evidence. |
| [211](https://github.com/Scenographist/model/issues/211) Python, Rust and hardware for native work | 45 of 45 | The first combined run: one request through service, context, solver, ranking and preview, with a restart in between. |

## Waits outside this repository

- [Scenographist/scenographist#1183](https://github.com/Scenographist/scenographist/issues/1183): which model the product may use (#219, #248).
- [Scenographist/scenographist#1184](https://github.com/Scenographist/scenographist/issues/1184): where it runs (#235, #248).
- [Scenographist/scenographist#1171](https://github.com/Scenographist/scenographist/issues/1171): admission of models at the pin (#214, #219).

## Open pull requests

| Pull request | Head | Checks on GitHub | What |
| --- | --- | --- | --- |
| [202](https://github.com/Scenographist/model/pull/202) | `865c7adc` | passed | Measure routing at the edges, and send requests to switch off a protection to a person |
| [210](https://github.com/Scenographist/model/pull/210) | `8d614486` | waiting | Work out the state of every issue from one checked record |
| [212](https://github.com/Scenographist/model/pull/212) | `f07e7138` | passed | Register identity.inspect with its review records |
| [249](https://github.com/Scenographist/model/pull/249) | `1aa7054b` | passed | Refuse a too long prompt as CONTEXT_EXCEEDED again |
| [250](https://github.com/Scenographist/model/pull/250) | `8b2c188b` | waiting | Check signed grants for a native model runtime |
| [251](https://github.com/Scenographist/model/pull/251) | `7efc9f5f` | waiting | Find compute devices and run bounded kernels on them |
| [252](https://github.com/Scenographist/model/pull/252) | `771f6638` | waiting | Find the nearest box per ray on a device, with the answers of f64 |
| [253](https://github.com/Scenographist/model/pull/253) | `5b03e2e4` | waiting | Decide where native compute goes, and map every module to one owner |
| [254](https://github.com/Scenographist/model/pull/254) | `d74710ca` | waiting | Add the native Rust workspace with typed buffers and a bounded process boundary (#217) |
| [255](https://github.com/Scenographist/model/pull/255) | `b96148e5` | waiting | Add exact predicates, mesh topology and solid validation in Rust (#221) |
| [256](https://github.com/Scenographist/model/pull/256) | `bac3ac25` | waiting | Add a native index for Python, SQL, Rust, shaders, C++ and configuration |
| [257](https://github.com/Scenographist/model/pull/257) | `7145379a` | waiting | Compute light, sound loss and motion natively, against an independent reference |
| [258](https://github.com/Scenographist/model/pull/258) | `03d4aa4a` | waiting | Run a model runtime as a confined process that we own |
| [259](https://github.com/Scenographist/model/pull/259) | `5f83c75b` | waiting | Compare today's product with the pin |
| [260](https://github.com/Scenographist/model/pull/260) | `7cabfc61` | waiting | Check Rust, Python and the channel between them |
| [261](https://github.com/Scenographist/model/pull/261) | `64825565` | waiting | Add the channel between the control plane and native processes |
| [262](https://github.com/Scenographist/model/pull/262) | `d35da34c` | passed | Add the Rust side of the native channel |
| [263](https://github.com/Scenographist/model/pull/263) | `2e2a6cd5` | waiting | Add the native scene: one reader's view, batched facts and witnesses (#224) |
| [264](https://github.com/Scenographist/model/pull/264) | `807f0ffe` | waiting | Run llama.cpp as a confined process with checked GGUF files |
| [265](https://github.com/Scenographist/model/pull/265) | `902c8c63` | waiting | Give native workers only the research a right covers, for one use (#218) |
| [266](https://github.com/Scenographist/model/pull/266) | `5337db4a` | waiting | Add exact show clocks, cue order and signal measurement |
| [267](https://github.com/Scenographist/model/pull/267) | `fd29b3bf` | waiting | Draw offline stills in a sandbox, and rehearse a changed scene through four handoffs |
| [268](https://github.com/Scenographist/model/pull/268) | `ea7fbac5` | waiting | Run MLX-LM as a confined worker on Apple silicon |
| [269](https://github.com/Scenographist/model/pull/269) | `9b46ae2e` | passed | Freeze and run a benchmark for native code |
| [270](https://github.com/Scenographist/model/pull/270) | `80bc0c8c` | waiting | Native hybrid search with a gate, measured and kept off (#240) |
| [271](https://github.com/Scenographist/model/pull/271) | `f360ba9d` | waiting | Add the Python ML workspace with checked tensors and safe weight files |
| [272](https://github.com/Scenographist/model/pull/272) | `885d1c37` | waiting | Generate a scene and cue data set with splits, labels and features |
| [273](https://github.com/Scenographist/model/pull/273) | `75b2e5d6` | waiting | Rank scene edits with hard checks, readable scorers and controls |
| [274](https://github.com/Scenographist/model/pull/274) | `5004491f` | waiting | Add two PyTorch rankers with a guarded training loop |
| [275](https://github.com/Scenographist/model/pull/275) | `365f8e34` | waiting | Let a planner model ask read-only tools and pick one checked edit |
| [276](https://github.com/Scenographist/model/pull/276) | `87f9aac0` | waiting | Read lines, words and proven lengths from drawings |
| [277](https://github.com/Scenographist/model/pull/277) | `e98d38bd` | waiting | Local embedding and reranking engine in Python, without a trained model (#229) |
| [278](https://github.com/Scenographist/model/pull/278) | `0f9ace2a` | waiting | Add trees over boxes and faces with exact contacts and batched questions (#223) |
| [279](https://github.com/Scenographist/model/pull/279) | `82497188` | waiting | Serve native geometry next to the present path, with a way back |
| [280](https://github.com/Scenographist/model/pull/280) | `bcefede5` | waiting | Run vLLM as a confined process on one NVIDIA card |
| [281](https://github.com/Scenographist/model/pull/281) | `c944fb9d` | waiting | Measure, choose and keep loaded model runtimes |
| [282](https://github.com/Scenographist/model/pull/282) | `09f1e473` | waiting | Run native work under the product's agent, with receipts and reproducible bundles |
| [283](https://github.com/Scenographist/model/pull/283) | `94c95c05` | waiting | Build a bounded context for one question about a scene (#242) |
| [284](https://github.com/Scenographist/model/pull/284) | `d0042735` | waiting | Native layout solver with hard limits, cues and proofs (#230) |
| [285](https://github.com/Scenographist/model/pull/285) | `fdb6a2d9` | waiting | Let engineering agents ask native programs, with receipts (#245) |
| [286](https://github.com/Scenographist/model/pull/286) | `f565d02a` | waiting | Native GLB reader as the interoperability pilot (#231) |
| [296](https://github.com/Scenographist/model/pull/296) | `c84bad42` | waiting | Do not merge: all open branches together, for the checks |
| [297](https://github.com/Scenographist/model/pull/297) | `809a7e1d` | waiting | Let sceno-native speak the shared protocol, and drop its own frames |
| [298](https://github.com/Scenographist/model/pull/298) | `346000b3` | waiting | Prove the mesh verdicts a second way, and make native topology twice as fast |
| [299](https://github.com/Scenographist/model/pull/299) | `4b731eec` | waiting | Native scene: what a camera frames, and what stands on a line of sight |
| [300](https://github.com/Scenographist/model/pull/300) | `6a1b86eb` | waiting | Plan from a frozen scene to a typed proposal with the native solver |
| [301](https://github.com/Scenographist/model/pull/301) | `6c0ca2c5` | waiting | Connect layouts, boxes, the planner and the scene context to the model service, in shadow |
| [302](https://github.com/Scenographist/model/pull/302) | `17243dff` | waiting | Native layout solver: say why a search stays open |
| [303](https://github.com/Scenographist/model/pull/303) | `a2d6e890` | waiting | Undo only what is still there, and let only the right people judge and approve (#107, #95, #108) |
| [304](https://github.com/Scenographist/model/pull/304) | `b0c3479b` | waiting | Try Open CASCADE and IfcOpenShell on our CAD files |
| [305](https://github.com/Scenographist/model/pull/305) | `e54eda9d` | waiting | Write down what a first real run needs, and check it |
| [306](https://github.com/Scenographist/model/pull/306) | `29808d63` | waiting | Report what one operation uses and costs |
| [307](https://github.com/Scenographist/model/pull/307) | `5ce1acc1` | waiting | Answer identity.inspect in the host, and test two clients at once |
| [308](https://github.com/Scenographist/model/pull/308) | `d50a2cfa` | waiting | Benchmark ten kinds of native work, frozen before the first run |
| [309](https://github.com/Scenographist/model/pull/309) | `6056730b` | waiting | One corpus of layout questions answered on paper, and a proof beside an unmeasured door (#24, #230, #61, #221) |
| [310](https://github.com/Scenographist/model/pull/310) | `7679a303` | waiting | What is met and what is open for each geometry issue (#217, #61) |
| [311](https://github.com/Scenographist/model/pull/311) | `f6d19dcd` | waiting | Rehearse the merge of all native branches in a throwaway repository |

## For the owner

- **Name a person as reviewer** who wrote none of it. On 26 December the owner confirmed that a person had reviewed the merged pull requests, and eight issues were closed on that. Does this also hold for the other issues that are ready and complete on `main`?
- **Merge #249 first.** One test with the product fails on `main`, and it repairs it.
- **Pin:** `calculate`, simulation payloads, admission checkpoint and four kinds of equipment (#214, #61).
- **Broker:** machine, account, operator, copies and how long records stay (#72, #106).
- **Model:** what may run, where, with which limits (#13, #42, #219, #248), and an encoder (#229).
- **Data:** the export from Drive (#4, #218), and a signature for training (#243).
- **People:** labels for #95 and #108, the walkthrough of #105, sealed tasks for #7, designers for #291.
- **Machines:** a Mac (#234), an NVIDIA card (#235, #237), and more than one CI job at a time (#220).
- **#73 is closed**, and only reviews by agents are on record for it. Accept that or open it again.
