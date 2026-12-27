<!-- Written by scripts/issue-record.ts from contracts/program/issues.v1.json. Change that file. -->
# Completion matrix

State of 2026-12-27 20:09 UTC, `main` at `ec6d097e`. 121 implementation issues and 12 epics are open. Closed, but without a review by a person on record: [213](https://github.com/Scenographist/model/issues/213), [217](https://github.com/Scenographist/model/issues/217), [222](https://github.com/Scenographist/model/issues/222).

| State | Issues |
| --- | ---: |
| Completed and independently verified | 8 |
| Implemented and tested | 1 |
| Implemented but unreviewed | 55 |
| Awaiting integration | 28 |
| CI failing | 0 |
| Implementation incomplete | 20 |
| Blocked by owner decision | 5 |
| Blocked by rights | 4 |
| Blocked by hardware or artifacts | 3 |
| Blocked by people or a service | 8 |

- **Completed and independently verified:** closed by the owner, with a person's review on record.
- **Implemented and tested:** every criterion is met on `main`, and a person has reviewed it. The owner can close it.
- **Implemented but unreviewed:** every criterion is met on `main`. A review by an agent does not count.
- **Awaiting integration:** every criterion is met, and at least one only in a pull request.
- **CI failing:** a test fails, on `main` or in a pull request.
- **Implementation incomplete:** a criterion still needs code.
- **Blocked:** code alone cannot meet a criterion. The last column says what can.

One row has one state, the one that is hardest to change. The packets give the state of each criterion.

[closure-packets.md](closure-packets.md) has each criterion, the source, the tests and the evidence.

## What was tested

- **Main:** 3,676 tests ran with the product at the pin: 3,671 passed, none failed and 5 were skipped, each for a listed reason. Commit `ec6d097ebdfe9f7e7e487245bd21e62c5c57e15f`, product `0c3769060f444938eb1e9a7a3e7d8a85b444665f`.
- **All branches together:** All checks passed on this tree, `a9355d70`, with 50 pull requests: 4,218 tests with the product, 930 in Rust and 1,143 in Python. They ran at commit `e0b8ab21`, which has the same tree. Commit `12f081abb76aff33b9495ea591f681e4fbad7e66`. This says nothing about `main`.
- **Stages:** 0 of 25 gates of the five stages are met. That is judged on its own, in [stage-gates.md](stage-gates.md), and never from the number of merged pull requests.
- **Moved since that run:** [210](https://github.com/Scenographist/model/pull/210), [311](https://github.com/Scenographist/model/pull/311), [312](https://github.com/Scenographist/model/pull/312), [319](https://github.com/Scenographist/model/pull/319), [320](https://github.com/Scenographist/model/pull/320), [321](https://github.com/Scenographist/model/pull/321), [348](https://github.com/Scenographist/model/pull/348).

## Issues of the native programme

| Issue | Session | State | Criteria met | Pull requests | What is missing |
| --- | --- | --- | --- | --- | --- |
| [213](https://github.com/Scenographist/model/issues/213) Native architecture, ownership and stages | 06 | Implemented but unreviewed | 2 on main, of 2 | - | Closed, by the merge of pull request 253 on 27 December. No review by a person is on record. |
| [214](https://github.com/Scenographist/model/issues/214) Product pin and native contracts | 06 | Blocked by owner decision | 3 in pull requests, of 4 | [259](https://github.com/Scenographist/model/pull/259), [301](https://github.com/Scenographist/model/pull/301) | At product main 5fd3f6a5, 21 of the known tests fail, all for causes that are written down, and none shows a new one. A person decides about `calculate`, simulation payloads, the admission checkpoint and four kinds of equipment. The product's client for the model service is only in its pull request 1478. |
| [215](https://github.com/Scenographist/model/issues/215) Python package and tensors | 01 | Awaiting integration | 3 in pull requests, of 3 | [271](https://github.com/Scenographist/model/pull/271) | The CUDA profile was never installed. Its licence needs a person. |
| [216](https://github.com/Scenographist/model/issues/216) GPU capabilities and dispatch | 04 | Implemented but unreviewed | 2 on main, of 2 | - | Only a software driver was seen. No GPU. |
| [217](https://github.com/Scenographist/model/issues/217) Rust workspace and typed buffers | 02 | Implemented but unreviewed | 3 on main, of 3 | [310](https://github.com/Scenographist/model/pull/310), [323](https://github.com/Scenographist/model/pull/323) | Closed, by the merge of pull request 254 on 27 December. No review by a person is on record. |
| [218](https://github.com/Scenographist/model/issues/218) Research data for native workers | 05 | Blocked by rights | 2 on main, of 3 | - | Needs the export from the Drive folder that `research request` prints, an operator who registers the files, and rights for each record. |
| [219](https://github.com/Scenographist/model/issues/219) Signed admission of models and runtimes | 03 | Awaiting integration | 3 in pull requests, of 3 | [250](https://github.com/Scenographist/model/pull/250) | No real model can be admitted at the product pin. |
| [220](https://github.com/Scenographist/model/issues/220) CI for Rust, Python, protocol and GPU | 06 | Blocked by people or a service | 3 in pull requests, of 4 | [260](https://github.com/Scenographist/model/pull/260), [297](https://github.com/Scenographist/model/pull/297) | GitHub starts about one job at a time for all branches. The same commands ran on a local machine for the merged tree. Whether `native` becomes a required check is for the owner. |
| [221](https://github.com/Scenographist/model/issues/221) Exact predicates and mesh topology in Rust | 02 | Awaiting integration | 3 in pull requests, of 3 | [255](https://github.com/Scenographist/model/pull/255), [298](https://github.com/Scenographist/model/pull/298), [309](https://github.com/Scenographist/model/pull/309), [316](https://github.com/Scenographist/model/pull/316), [320](https://github.com/Scenographist/model/pull/320) | 1.99 times as fast as TypeScript at 100,000 faces with the way there and back. The limit of the benchmark is 3, so TypeScript stays in use. |
| [222](https://github.com/Scenographist/model/issues/222) One protocol for Python, Rust and TypeScript | 06 | Implemented but unreviewed | 3 on main, of 3 | [297](https://github.com/Scenographist/model/pull/297) | Closed, by the merge of pull request 261 on 27 December. No review by a person is on record. Pull request 297 moves the older frames to this protocol. A binary frame is 3.3 times as fast as JSON for 1.2 MB. The limit was 5. |
| [223](https://github.com/Scenographist/model/issues/223) Trees over boxes and faces | 02 | Awaiting integration | 3 in pull requests, of 3 | [278](https://github.com/Scenographist/model/pull/278), [316](https://github.com/Scenographist/model/pull/316) | The review by a person. |
| [224](https://github.com/Scenographist/model/issues/224) Native view of a scene | 02 | Awaiting integration | 3 in pull requests, of 3 | [263](https://github.com/Scenographist/model/pull/263), [299](https://github.com/Scenographist/model/pull/299), [317](https://github.com/Scenographist/model/pull/317) | The review by a person. |
| [225](https://github.com/Scenographist/model/issues/225) Supervisor of local model processes | 03 | Awaiting integration | 3 in pull requests, of 3 | [258](https://github.com/Scenographist/model/pull/258) | The review by a person. |
| [226](https://github.com/Scenographist/model/issues/226) Samples of scenes and cues | 01 | Awaiting integration | 3 in pull requests, of 3 | [272](https://github.com/Scenographist/model/pull/272) | The labels come from a formula and not from people. |
| [227](https://github.com/Scenographist/model/issues/227) Benchmark of native code | 06 | Awaiting integration | 3 in pull requests, of 3 | [308](https://github.com/Scenographist/model/pull/308), [320](https://github.com/Scenographist/model/pull/320) | A second run on the combined tree gave the same verdicts. Somebody else than the author has to repeat it. GPU, inference, embedding, the learned ranker and Blender are blocked. |
| [228](https://github.com/Scenographist/model/issues/228) Native index of source files | 05 | Blocked by people or a service | 2 in pull requests, of 3 | [256](https://github.com/Scenographist/model/pull/256) | Lists for Python and SQL came from agents. There is none for Rust, shaders, C++ and configuration. |
| [229](https://github.com/Scenographist/model/issues/229) Embedding and reranking in Python | 05 | Blocked by rights | 2 on main, of 3 | - | An encoder with its licence has to be approved. |
| [230](https://github.com/Scenographist/model/issues/230) Native layout solver | 02 | Awaiting integration | 3 in pull requests, of 3 | [284](https://github.com/Scenographist/model/pull/284), [302](https://github.com/Scenographist/model/pull/302), [309](https://github.com/Scenographist/model/pull/309), [312](https://github.com/Scenographist/model/pull/312), [321](https://github.com/Scenographist/model/pull/321) | With 400 tries its best layout moves things 42% further than needed. |
| [231](https://github.com/Scenographist/model/issues/231) Files from CAD, BIM and mesh programs | 02 | Awaiting integration | 3 in pull requests, of 3 | [286](https://github.com/Scenographist/model/pull/286), [304](https://github.com/Scenographist/model/pull/304) | The review by a person. |
| [232](https://github.com/Scenographist/model/issues/232) llama.cpp | 03 | Awaiting integration | 3 in pull requests, of 3 | [264](https://github.com/Scenographist/model/pull/264) | No model was run. |
| [233](https://github.com/Scenographist/model/issues/233) Ranking without a trained model | 01 | Awaiting integration | 2 in pull requests, of 2 | [273](https://github.com/Scenographist/model/pull/273) | The review by a person. |
| [234](https://github.com/Scenographist/model/issues/234) MLX on Apple silicon | 03 | Blocked by hardware or artifacts | 2 in pull requests, of 3 | [268](https://github.com/Scenographist/model/pull/268) | No Mac with Apple silicon. |
| [235](https://github.com/Scenographist/model/issues/235) vLLM on NVIDIA | 03 | Blocked by hardware or artifacts | 2 in pull requests, of 3 | [280](https://github.com/Scenographist/model/pull/280) | No NVIDIA card. vLLM itself was never installed. |
| [236](https://github.com/Scenographist/model/issues/236) Drawings and images | 01 | Awaiting integration | 3 in pull requests, of 3 | [276](https://github.com/Scenographist/model/pull/276) | The review by a person. |
| [237](https://github.com/Scenographist/model/issues/237) Rays against boxes on a GPU | 04 | Blocked by hardware or artifacts | 2 in pull requests, of 3 | [252](https://github.com/Scenographist/model/pull/252) | No GPU. A software driver gave right answers, and its times say nothing. |
| [238](https://github.com/Scenographist/model/issues/238) Light, sound and motion | 04 | Awaiting integration | 3 in pull requests, of 3 | [257](https://github.com/Scenographist/model/pull/257) | The review by a person. |
| [239](https://github.com/Scenographist/model/issues/239) Still images | 04 | Awaiting integration | 3 in pull requests, of 3 | [267](https://github.com/Scenographist/model/pull/267) | The review by a person. |
| [240](https://github.com/Scenographist/model/issues/240) Hybrid search | 05 | Implementation incomplete | 2 in pull requests, of 3 | [270](https://github.com/Scenographist/model/pull/270) | The present version does not reach that and is switched off, as the issue asks. New questions also need labels from people. |
| [241](https://github.com/Scenographist/model/issues/241) Cues, clocks and signals | 04 | Awaiting integration | 2 in pull requests, of 2 | [266](https://github.com/Scenographist/model/pull/266) | The review by a person. |
| [242](https://github.com/Scenographist/model/issues/242) Context for a question about a scene | 05 | Awaiting integration | 3 in pull requests, of 3 | [283](https://github.com/Scenographist/model/pull/283) | With the newest questions about a scene it needs one repair, which is on the integration branch (296). |
| [243](https://github.com/Scenographist/model/issues/243) First ranker of our own in PyTorch | 01 | Blocked by rights | 2 in pull requests, of 3 | [274](https://github.com/Scenographist/model/pull/274) | Training needs a signature for the data, an approved machine and the comparison with people of #291. Nothing was trained. |
| [244](https://github.com/Scenographist/model/issues/244) Jobs for native work | 04 | Implemented but unreviewed | 3 on main, of 3 | - | The review by a person. |
| [245](https://github.com/Scenographist/model/issues/245) Agents that ask native programs | 05 | Awaiting integration | 3 in pull requests, of 3 | [285](https://github.com/Scenographist/model/pull/285) | The review by a person. |
| [246](https://github.com/Scenographist/model/issues/246) Planner with tools | 01 | Awaiting integration | 3 in pull requests, of 3 | [275](https://github.com/Scenographist/model/pull/275), [300](https://github.com/Scenographist/model/pull/300) | The review by a person. |
| [247](https://github.com/Scenographist/model/issues/247) Choosing and keeping runtimes | 03 | Awaiting integration | 2 in pull requests, of 2 | [281](https://github.com/Scenographist/model/pull/281), [305](https://github.com/Scenographist/model/pull/305) | No real model was measured. |
| [248](https://github.com/Scenographist/model/issues/248) Model service with native parts | 06 | Blocked by owner decision | 4 in pull requests, of 5 | [301](https://github.com/Scenographist/model/pull/301), [314](https://github.com/Scenographist/model/pull/314), [319](https://github.com/Scenographist/model/pull/319), [346](https://github.com/Scenographist/model/pull/346) | Product issues 1183 and 1184 decide the model and its place. Every native part stays at `off` or `shadow`. The first two checks were merged into a branch that had already gone to main. Pull request 346 brings them there. |
| [287](https://github.com/Scenographist/model/issues/287) Rehearsal of all branches together | 06 | Awaiting integration | 3 in pull requests, of 3 | [311](https://github.com/Scenographist/model/pull/311) | The review by a person. |
| [288](https://github.com/Scenographist/model/issues/288) Cancelling, withdrawing and publishing checkpoints | 01 | Awaiting integration | 2 in pull requests, of 2 | [274](https://github.com/Scenographist/model/pull/274) | Real training stays with #243. |
| [289](https://github.com/Scenographist/model/issues/289) Requests across a restart of the service | 03 | Awaiting integration | 3 in pull requests, of 3 | [314](https://github.com/Scenographist/model/pull/314) | One machine and one process. Two machines need a shared store, which nobody has decided on. |
| [290](https://github.com/Scenographist/model/issues/290) From the solver through the ranking to a preview | 02 | Awaiting integration | 3 in pull requests, of 3 | [301](https://github.com/Scenographist/model/pull/301), [312](https://github.com/Scenographist/model/pull/312) | With the functions of the product, and not with its server or screen. |
| [291](https://github.com/Scenographist/model/issues/291) Preferences of designers | 01 | Implementation incomplete | 2 in pull requests, of 4 | [318](https://github.com/Scenographist/model/pull/318) | Professionals who review, and decision D6 of product issue 439 about the second comparison. All reviews in the repository are invented, and every report is blocked. The report accepts another candidate, another split and unnamed training data, and the review count skips a check of the key. Session 01 knows. Nothing is released by it. |
| [292](https://github.com/Scenographist/model/issues/292) Images with depth, normals and ids | 04 | Awaiting integration | 3 in pull requests, of 3 | [313](https://github.com/Scenographist/model/pull/313) | Drawn by Blender on the CPU. The drawing by the product comes from its pull request 1490, which is not merged. |
| [293](https://github.com/Scenographist/model/issues/293) Withdrawal through search, planner and memory | 05 | Awaiting integration | 3 in pull requests, of 3 | [285](https://github.com/Scenographist/model/pull/285) | The review by a person. |
| [294](https://github.com/Scenographist/model/issues/294) Evidence for switching on, and trips that last | 03 | Awaiting integration | 3 in pull requests, of 3 | [319](https://github.com/Scenographist/model/pull/319) | Who may sign is a decision of the owner. |
| [295](https://github.com/Scenographist/model/issues/295) Requests with several steps | 05 | Blocked by people or a service | 2 in pull requests, of 3 | [315](https://github.com/Scenographist/model/pull/315) | The plan format is only in product pull request 1480, which is open. And somebody independent has to write cases. Rules and answers are by one author. No model was asked. |
| [325](https://github.com/Scenographist/model/issues/325) Text and rights in the embedding worker | 05 | Implementation incomplete | 0, of 1 | [335](https://github.com/Scenographist/model/pull/335) | Opened on 27 December. A finding on `main`: the worker answers although the right ended while it worked. Nothing uses it in production. |
| [326](https://github.com/Scenographist/model/issues/326) Scene buffers that are used again | 02 | Implementation incomplete | 0, of 1 | - | Opened on 27 December, not assigned yet. The session is the one that has the folder. |
| [327](https://github.com/Scenographist/model/issues/327) Search that knows when it has no answer | 05 | Implementation incomplete | 0, of 1 | - | Opened on 27 December, not assigned yet. The session is the one that has the folder. Continues #240. |
| [328](https://github.com/Scenographist/model/issues/328) Context over several turns | 05 | Implementation incomplete | 0, of 1 | - | Opened on 27 December, not assigned yet. The session is the one that has the folder. |
| [329](https://github.com/Scenographist/model/issues/329) Planning over several steps | 01 | Implementation incomplete | 0, of 1 | - | Opened on 27 December, not assigned yet. The session is the one that has the folder. |
| [330](https://github.com/Scenographist/model/issues/330) Ranking with relations | 01 | Implementation incomplete | 0, of 1 | - | Opened on 27 December, not assigned yet. The session is the one that has the folder. Training needs a grant. |
| [331](https://github.com/Scenographist/model/issues/331) Samples from more fields | 01 | Implementation incomplete | 0, of 1 | - | Opened on 27 December, not assigned yet. The session is the one that has the folder. Real samples need rights and people. |
| [332](https://github.com/Scenographist/model/issues/332) Capacity with mixed work | 03 | Implementation incomplete | 0, of 1 | - | Opened on 27 December, not assigned yet. The session is the one that has the folder. Real numbers need hardware. |
| [333](https://github.com/Scenographist/model/issues/333) A smaller and faster ranker | 01 | Implementation incomplete | 0, of 1 | - | Opened on 27 December, not assigned yet. The session is the one that has the folder. Starts from the gradient time that is over its limit in #227. |
| [334](https://github.com/Scenographist/model/issues/334) The same place in several views | 01 | Implementation incomplete | 0, of 1 | - | Opened on 27 December, not assigned yet. The session is the one that has the folder. |
| [336](https://github.com/Scenographist/model/issues/336) Embedding as a real process | 05 | Implementation incomplete | 0, of 1 | [343](https://github.com/Scenographist/model/pull/343) | Opened on 27 December. |
| [337](https://github.com/Scenographist/model/issues/337) Samples from permitted edits | 01 | Implementation incomplete | 0, of 1 | - | Opened on 27 December. Real edits need rights. |
| [338](https://github.com/Scenographist/model/issues/338) Reading samples in portions | 01 | Implementation incomplete | 0, of 1 | - | Opened on 27 December. |
| [339](https://github.com/Scenographist/model/issues/339) A learned scorer in shadow | 03 | Implementation incomplete | 0, of 1 | - | Opened on 27 December. A trained model is missing. |
| [340](https://github.com/Scenographist/model/issues/340) From a written brief to objects, sizes and times | 05 | Implementation incomplete | 0, of 1 | - | Opened on 27 December. Judging language needs people. |
| [341](https://github.com/Scenographist/model/issues/341) Layouts that the solver misses | 02 | Implementation incomplete | 0, of 1 | - | Opened on 27 December. |
| [342](https://github.com/Scenographist/model/issues/342) Cue changes checked on the timeline | 04 | Implementation incomplete | 0, of 1 | - | Opened on 27 December. |
| [344](https://github.com/Scenographist/model/issues/344) Judging the result and not the candidate | 06 | Awaiting integration | 1 in pull requests, of 1 | [347](https://github.com/Scenographist/model/pull/347) | Opened on 27 December. Nine shared cases show that the judge works. They are too few to measure a planner, and no planner was judged. The page names four cases that a person should decide. |
| [345](https://github.com/Scenographist/model/issues/345) One signed request through the real programs | 06 | Implementation incomplete | 1 in pull requests, of 2 | [348](https://github.com/Scenographist/model/pull/348) | Opened on 27 December. The model is a script. The client of product pull request 1478 is not at the pin, and nothing here says anything about billing. |

## Other issues

| Issue | Session | State | Criteria met | Pull requests | What is missing |
| --- | --- | --- | --- | --- | --- |
| [2](https://github.com/Scenographist/model/issues/2) Workspace and offline test runner | 01 | Completed and independently verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/2) |
| [3](https://github.com/Scenographist/model/issues/3) Product lock and source map | 01 | Completed and independently verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/3) |
| [4](https://github.com/Scenographist/model/issues/4) Research reconciliation | 05 | Blocked by rights | 1 on main, of 3 | - | The owner has to allow reading the real Drive exports and name who checks counts and rights. Then the real import runs. |
| [5](https://github.com/Scenographist/model/issues/5) Quarantine and zero-egress policy | 01 | Completed and independently verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/5) |
| [6](https://github.com/Scenographist/model/issues/6) Signed admissions | 01 | Completed and independently verified | 3 on main, of 3 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/6) |
| [7](https://github.com/Scenographist/model/issues/7) Blind evaluation contracts | 06 | Implemented but unreviewed | 3 on main, of 3 | - | Before any qualification, independent people have to write sealed tasks. The request came with #164. |
| [8](https://github.com/Scenographist/model/issues/8) Scene contract binding | 06 | Implemented but unreviewed | 3 on main, of 3 | - | The review by a person. |
| [9](https://github.com/Scenographist/model/issues/9) Symbol index and coverage | 05 | Implemented but unreviewed | 4 on main, of 4 | [256](https://github.com/Scenographist/model/pull/256) | L1 stays blocked at the pin: Python 77.1%, SQL 86.5%, needs 90%. |
| [10](https://github.com/Scenographist/model/issues/10) Permission-aware retrieval | 05 | Implemented but unreviewed | 3 on main, of 3 | [270](https://github.com/Scenographist/model/pull/270) | The review by a person. |
| [13](https://github.com/Scenographist/model/issues/13) Local inference benchmarks | 03 | Blocked by owner decision | 2 on main, of 3 | - | The owner sets the limits and approves a model and a machine. Nothing was measured on a GPU or with MLX. |
| [14](https://github.com/Scenographist/model/issues/14) Read-only repository assistant | 05 | Implemented but unreviewed | 3 on main, of 3 | - | The repair of #249 is on `main`. Answers come from a script and not from a model. |
| [15](https://github.com/Scenographist/model/issues/15) Verified repair memory | 05 | Implemented but unreviewed | 3 on main, of 3 | - | The review by a person. |
| [16](https://github.com/Scenographist/model/issues/16) Routing and fenced worktrees | 05 | Implemented but unreviewed | 4 on main, of 4 | - | The owner has not set the intervention limit, so L3 stays blocked, as the issue asks. |
| [17](https://github.com/Scenographist/model/issues/17) Isolated code changes | 05 | Implemented but unreviewed | 2 on main, of 2 | - | Its last repair, #206, is on `main`. |
| [18](https://github.com/Scenographist/model/issues/18) Advisory CI evidence | 06 | Implemented but unreviewed | 3 on main, of 3 | - | The review by a person. |
| [19](https://github.com/Scenographist/model/issues/19) Patch review and draft PR packet | 05 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [20](https://github.com/Scenographist/model/issues/20) Experience graph | 02 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [21](https://github.com/Scenographist/model/issues/21) Frozen scene fixtures | 02 | Implemented but unreviewed | 3 on main, of 3 | - | Three frozen answers were disputed and worked out again in #190. The reviewer should look at them. |
| [22](https://github.com/Scenographist/model/issues/22) Typed edit proposals and undo | 01 | Implemented but unreviewed | 4 on main, of 4 | - | The review by a person. |
| [23](https://github.com/Scenographist/model/issues/23) Geometry verification | 02 | Implemented but unreviewed | 3 on main, of 3 | - | The review by a person. |
| [24](https://github.com/Scenographist/model/issues/24) Clearance, sight and routes | 02 | Implemented but unreviewed | 3 on main, of 3 | [309](https://github.com/Scenographist/model/pull/309) | The pull request repairs an unknown answer of the Rust code beside a door that nobody measured. |
| [25](https://github.com/Scenographist/model/issues/25) Scene questions with evidence | 05 | Implemented but unreviewed | 3 on main, of 3 | [263](https://github.com/Scenographist/model/pull/263), [283](https://github.com/Scenographist/model/pull/283) | The review by a person. |
| [26](https://github.com/Scenographist/model/issues/26) Render comparison | 04 | Implemented but unreviewed | 3 on main, of 3 | [267](https://github.com/Scenographist/model/pull/267) | The pull request draws both revisions offline, twice with the same values. No physical GPU was used. |
| [28](https://github.com/Scenographist/model/issues/28) CAD and BIM fidelity | 02 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [29](https://github.com/Scenographist/model/issues/29) Seven receiver profiles | 02 | Implemented but unreviewed | 3 on main, of 3 | - | The review by a person. |
| [30](https://github.com/Scenographist/model/issues/30) Cue and sensor replay | 04 | Implemented but unreviewed | 4 on main, of 4 | [267](https://github.com/Scenographist/model/pull/267), [266](https://github.com/Scenographist/model/pull/266) | In the pull requests the cues of the second revision survive a stop on every cue. |
| [31](https://github.com/Scenographist/model/issues/31) Simulation claims | 04 | Implemented but unreviewed | 3 on main, of 3 | [267](https://github.com/Scenographist/model/pull/267), [257](https://github.com/Scenographist/model/pull/257) | In the pull request the light in the drawn picture is within 0.004% of the formula. |
| [32](https://github.com/Scenographist/model/issues/32) Asset rights | 05 | Implemented but unreviewed | 3 on main, of 3 | - | No real asset or license was reviewed. |
| [33](https://github.com/Scenographist/model/issues/33) Second revision, four handoffs | 04 | Implemented but unreviewed | 3 on main, of 3 | [267](https://github.com/Scenographist/model/pull/267) | No professional took part. The pull request joins all four handoffs in one record: stage passes technically with the files of the product; games, film and architecture are incomplete. |
| [34](https://github.com/Scenographist/model/issues/34) Drawing and image evidence | 01 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [35](https://github.com/Scenographist/model/issues/35) Layout alternatives | 02 | Implemented but unreviewed | 3 on main, of 3 | - | The review by a person. |
| [36](https://github.com/Scenographist/model/issues/36) Fifty-task pilot readiness | 06 | Implemented but unreviewed | 4 on main, of 4 | [210](https://github.com/Scenographist/model/pull/210) | The draw, the checks and the run sheet are ready. The pilot itself needs fifty real tasks, people and a model. |
| [37](https://github.com/Scenographist/model/issues/37) Matched blind trials | 06 | Implemented but unreviewed | 3 on main, of 3 | - | The review by a person. |
| [38](https://github.com/Scenographist/model/issues/38) Local evaluation dashboard | 06 | Implemented but unreviewed | 3 on main, of 3 | - | The review by a person. |
| [39](https://github.com/Scenographist/model/issues/39) Research gap queue | 05 | Implemented but unreviewed | 3 on main, of 3 | - | The review by a person. |
| [40](https://github.com/Scenographist/model/issues/40) Adaptation decision | 01 | Implemented but unreviewed | 3 on main, of 3 | - | The review by a person. |
| [42](https://github.com/Scenographist/model/issues/42) First local run rehearsal | 03 | Implemented but unreviewed | 3 on main, of 3 | - | A real run needs the decisions listed for the owner. |
| [61](https://github.com/Scenographist/model/issues/61) Reject repeated indexed triangles before trusting mesh volume or genus | 02 | Blocked by owner decision | 0, of 3 | [298](https://github.com/Scenographist/model/pull/298), [259](https://github.com/Scenographist/model/pull/259), [309](https://github.com/Scenographist/model/pull/309), [310](https://github.com/Scenographist/model/pull/310), [316](https://github.com/Scenographist/model/pull/316) | The product refuses the doubled triangle since its commit d6977f68, which is on its main. The pin has to move, and that needs the decisions of #214. |
| [72](https://github.com/Scenographist/model/issues/72) Freeze the broker boundary and integration decision | 06 | Blocked by owner decision | 2 on main, of 3 | - | The owner chose option A, one process with a local file, on 26 December. Still to answer: which machine and account, who pays, who operates and stops it, where the copies are, and how long records are kept. |
| [74](https://github.com/Scenographist/model/issues/74) Deterministic two-tenant transport and fault simulator | 06 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [75](https://github.com/Scenographist/model/issues/75) Trusted project profiles, scoped handles and credential lifetimes | 03 | Implemented and tested | 2 on main, of 2 | [212](https://github.com/Scenographist/model/pull/212) | The last operation, identity.inspect, is in the pull requests. |
| [82](https://github.com/Scenographist/model/issues/82) Typed transport, pagination, retries and sanitized errors | 01 | Completed and independently verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/82) |
| [83](https://github.com/Scenographist/model/issues/83) Operation policy and one-use human approvals | 01 | Completed and independently verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/83) |
| [84](https://github.com/Scenographist/model/issues/84) Redacted decisions, dispatch intents and recovery receipts | 01 | Completed and independently verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/84) |
| [85](https://github.com/Scenographist/model/issues/85) List accounts and zones and build the resource graph | 02 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [86](https://github.com/Scenographist/model/issues/86) Reconcile Worker versions, source, bindings, routes, builds and Pages | 02 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [87](https://github.com/Scenographist/model/issues/87) Inspect D1, R2, KV, queue consumers and Durable Objects | 02 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [88](https://github.com/Scenographist/model/issues/88) Discover optional AI, Vectorize, Workflow and Container capabilities | 02 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [89](https://github.com/Scenographist/model/issues/89) Compile validated change plans from scoped intent and ownership | 04 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [90](https://github.com/Scenographist/model/issues/90) Collect DNS, TLS, WAF, Access and API Shield evidence | 05 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [91](https://github.com/Scenographist/model/issues/91) Query Worker analytics, queue health and security events | 01 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [92](https://github.com/Scenographist/model/issues/92) Correlate logs and traces with build, deployment and service health | 01 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [93](https://github.com/Scenographist/model/issues/93) Estimate per-operation costs and detect usage anomalies | 01 | Implemented but unreviewed | 2 on main, of 2 | [306](https://github.com/Scenographist/model/pull/306) | The pull request adds what one operation uses and costs. |
| [94](https://github.com/Scenographist/model/issues/94) Serve a policy-filtered MCP registry over isolated stdio | 03 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [95](https://github.com/Scenographist/model/issues/95) Evaluate defensive baselines and verify remediation | 05 | Blocked by people or a service | 2 on main, of 3 | - | People have to label the cases. The newest set has 1 of 50 clean cases flagged, and agents wrote its labels. The names of those who judge are claimed and not proven. |
| [96](https://github.com/Scenographist/model/issues/96) Rehearse Worker builds, uploads and development deployments | 04 | Implemented but unreviewed | 2 on main, of 2 | - | A real release also needs to know what the version etag of the provider is. |
| [97](https://github.com/Scenographist/model/issues/97) Plan D1, R2, KV and queue lifecycle changes | 04 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [98](https://github.com/Scenographist/model/issues/98) Gate DNS, route, TLS, WAF, Access and secret recipes | 04 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [99](https://github.com/Scenographist/model/issues/99) Verify paired releases and rehearse compatible rollback | 04 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [100](https://github.com/Scenographist/model/issues/100) Cancellable MCP jobs, scoped sessions and optional HTTP | 03 | Implemented but unreviewed | 2 on main, of 2 | - | The HTTP contract is off. |
| [101](https://github.com/Scenographist/model/issues/101) Validate Claude Code, Codex and MLX client compatibility | 03 | Blocked by people or a service | 1 on main, of 2 | - | Claude Code, Codex and a local MLX model have to run against the server. Claude Code did, without a model. |
| [102](https://github.com/Scenographist/model/issues/102) Per-operation contract, redaction and isolation conformance | 06 | Implemented but unreviewed | 2 on main, of 2 | - | 23 permissions stay proposals until the provider confirms them. |
| [103](https://github.com/Scenographist/model/issues/103) Score five phase gates, reliability, retrieval quality and cost | 06 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [104](https://github.com/Scenographist/model/issues/104) Generate the operation handbook and offline quickstart | 01 | Completed and independently verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/104) |
| [105](https://github.com/Scenographist/model/issues/105) Rehearse onboarding, rotation, incident recovery and upgrades | 06 | Blocked by people or a service | 1 on main, of 2 | - | A person who wrote none of it walks through the form from #200. |
| [106](https://github.com/Scenographist/model/issues/106) Package the broker behind a locked provider adapter | 06 | Blocked by people or a service | 1 on main, of 2 | - | The owner chose a separate package on one machine on 26 December. Still open: which machine, a build of the same digest by somebody else, and a real reader and sender of state. |
| [107](https://github.com/Scenographist/model/issues/107) Connect incident investigation to a human-reviewed repair packet | 05 | Implemented but unreviewed | 2 on main, of 2 | - | GitHub is a stand-in in all runs. The provider cannot write on a condition: a change between the last look and the write is noticed only afterwards. |
| [108](https://github.com/Scenographist/model/issues/108) Evaluate monitoring agents in shadow mode | 05 | Blocked by people or a service | 2 on main, of 3 | - | A person reviews the labels of the 124 cases. Thirty real days are missing, and tenants cannot share one policy. |

## Epics

An epic closes after its last child and its own exit criteria.

| Epic | Children open | What is missing of its own |
| --- | --- | --- |
| [1](https://github.com/Scenographist/model/issues/1) Local engineering intelligence | 34 of 38 | No stage is qualified: 0 of 25 gates. Each milestone needs a person as reviewer. |
| [62](https://github.com/Scenographist/model/issues/62) Architecture and contracts of the connector | 2 of 3 | Machine, account and operator of the broker. |
| [63](https://github.com/Scenographist/model/issues/63) Identity, approval and audit | 1 of 3 | identity.inspect is in pull requests. |
| [64](https://github.com/Scenographist/model/issues/64) Resources and deployment graph | 4 of 4 | The answers were checked in simulation only. A replay of all of it together is in pull request 322. |
| [65](https://github.com/Scenographist/model/issues/65) Changes, deployment and rollback | 5 of 5 | No real account was changed. |
| [66](https://github.com/Scenographist/model/issues/66) Defensive security | 2 of 2 | No person has judged a case, and nothing was read from a real account. |
| [67](https://github.com/Scenographist/model/issues/67) Telemetry, incidents and cost | 3 of 3 | - |
| [68](https://github.com/Scenographist/model/issues/68) MCP tools for agents | 3 of 3 | Codex and an MLX model never ran against it. |
| [69](https://github.com/Scenographist/model/issues/69) Simulator, tests and gates | 3 of 3 | Every phase has a report. None passes. |
| [70](https://github.com/Scenographist/model/issues/70) Contracts, setup and runbooks | 1 of 2 | Nobody independent has walked through the runbooks. |
| [71](https://github.com/Scenographist/model/issues/71) From response to bounded autonomy | 2 of 2 | The last two phases have no real evidence. |
| [211](https://github.com/Scenographist/model/issues/211) Python, Rust and hardware for native work | 61 of 64 | One request already goes through service, context, solver, ranking and preview, with a restart in between, for one made-up scene (301). A real model and a real product are missing. |

## Waits outside this repository

- [Scenographist/scenographist#1183](https://github.com/Scenographist/scenographist/issues/1183): which model the product may use (#219, #248).
- [Scenographist/scenographist#1184](https://github.com/Scenographist/scenographist/issues/1184): where it runs (#235, #248).
- [Scenographist/scenographist#1238](https://github.com/Scenographist/scenographist/issues/1238): whether making media belongs to the launch (#295).
- [Scenographist/scenographist#1252](https://github.com/Scenographist/scenographist/issues/1252): rights for rooms rebuilt from pictures (#292, #295).
- [Scenographist/scenographist#1171](https://github.com/Scenographist/scenographist/issues/1171): admission of models at the pin (#214, #219).

## Open pull requests

| Pull request | Head | Checks on GitHub | What |
| --- | --- | --- | --- |
| [210](https://github.com/Scenographist/model/pull/210) | `ff50c45c` | waiting | Work out the state of every issue from one checked record |
| [212](https://github.com/Scenographist/model/pull/212) | `e317118a` | passed | Register identity.inspect with its review records |
| [250](https://github.com/Scenographist/model/pull/250) | `fa4f9da5` | waiting | Check signed grants for a native model runtime |
| [252](https://github.com/Scenographist/model/pull/252) | `c54e12ea` | waiting | Find the nearest box per ray on a device, with the answers of f64 |
| [255](https://github.com/Scenographist/model/pull/255) | `9e60c8b2` | waiting | Add exact predicates, mesh topology and solid validation in Rust (#221) |
| [256](https://github.com/Scenographist/model/pull/256) | `aa40ba48` | waiting | Add a native index for Python, SQL, Rust, shaders, C++ and configuration |
| [257](https://github.com/Scenographist/model/pull/257) | `6ef7de1f` | waiting | Compute light, sound loss and motion natively, against an independent reference |
| [258](https://github.com/Scenographist/model/pull/258) | `7515b717` | waiting | Run a model runtime as a confined process that we own |
| [259](https://github.com/Scenographist/model/pull/259) | `c8883494` | waiting | Compare today's product with the pin |
| [260](https://github.com/Scenographist/model/pull/260) | `a11365fc` | waiting | Check Rust, Python and the channel between them |
| [263](https://github.com/Scenographist/model/pull/263) | `dd844f64` | waiting | Add the native scene: one reader's view, batched facts and witnesses (#224) |
| [264](https://github.com/Scenographist/model/pull/264) | `99e6066e` | waiting | Run llama.cpp as a confined process with checked GGUF files |
| [266](https://github.com/Scenographist/model/pull/266) | `2febbf1e` | waiting | Add exact show clocks, cue order and signal measurement |
| [267](https://github.com/Scenographist/model/pull/267) | `8394739a` | waiting | Draw offline stills in a sandbox, and rehearse a changed scene through four handoffs |
| [268](https://github.com/Scenographist/model/pull/268) | `7c2cddec` | waiting | Run MLX-LM as a confined worker on Apple silicon |
| [270](https://github.com/Scenographist/model/pull/270) | `71217105` | waiting | Native hybrid search with a gate, measured and kept off (#240) |
| [271](https://github.com/Scenographist/model/pull/271) | `1d55adaa` | passed | Add the Python ML workspace with checked tensors and safe weight files |
| [272](https://github.com/Scenographist/model/pull/272) | `37382ad5` | waiting | Generate a scene and cue data set with splits, labels and features |
| [273](https://github.com/Scenographist/model/pull/273) | `9a5c5c73` | waiting | Rank scene edits with hard checks, readable scorers and controls |
| [274](https://github.com/Scenographist/model/pull/274) | `4e168439` | waiting | Add two PyTorch rankers with a guarded training loop |
| [275](https://github.com/Scenographist/model/pull/275) | `47cc4c2e` | waiting | Let a planner model ask read-only tools and pick one checked edit |
| [276](https://github.com/Scenographist/model/pull/276) | `4eeecae6` | waiting | Read lines, words and proven lengths from drawings |
| [278](https://github.com/Scenographist/model/pull/278) | `911392c3` | waiting | Add trees over boxes and faces with exact contacts and batched questions (#223) |
| [280](https://github.com/Scenographist/model/pull/280) | `23988ea2` | waiting | Run vLLM as a confined process on one NVIDIA card |
| [281](https://github.com/Scenographist/model/pull/281) | `333c9095` | waiting | Measure, choose and keep loaded model runtimes |
| [283](https://github.com/Scenographist/model/pull/283) | `1432914d` | waiting | Build a bounded context for one question about a scene (#242) |
| [284](https://github.com/Scenographist/model/pull/284) | `08576758` | waiting | Native layout solver with hard limits, cues and proofs (#230) |
| [285](https://github.com/Scenographist/model/pull/285) | `4dbe5bd4` | waiting | Let engineering agents ask native programs, with receipts (#245) |
| [286](https://github.com/Scenographist/model/pull/286) | `4f0b6b12` | waiting | Native GLB reader as the interoperability pilot (#231) |
| [296](https://github.com/Scenographist/model/pull/296) | `deef6393` | waiting | Do not merge: all open branches together, for the checks |
| [297](https://github.com/Scenographist/model/pull/297) | `3b6b5747` | waiting | Let sceno-native speak the shared protocol, and drop its own frames |
| [298](https://github.com/Scenographist/model/pull/298) | `7346f4f3` | waiting | Prove the mesh verdicts a second way, and make native topology twice as fast |
| [299](https://github.com/Scenographist/model/pull/299) | `893d48c6` | waiting | Native scene: what a camera frames, and what stands on a line of sight |
| [300](https://github.com/Scenographist/model/pull/300) | `ce06253c` | waiting | Plan from a frozen scene to a typed proposal with the native solver |
| [301](https://github.com/Scenographist/model/pull/301) | `e8538cdd` | waiting | Connect layouts, boxes, the planner and the scene context to the model service, in shadow |
| [302](https://github.com/Scenographist/model/pull/302) | `49832f27` | waiting | Native layout solver: say why a search stays open |
| [304](https://github.com/Scenographist/model/pull/304) | `d062f791` | waiting | Try Open CASCADE and IfcOpenShell on our CAD files |
| [305](https://github.com/Scenographist/model/pull/305) | `b843e49e` | waiting | Write down what a first real run needs, and check it |
| [306](https://github.com/Scenographist/model/pull/306) | `8562c376` | waiting | Report what one operation uses and costs |
| [308](https://github.com/Scenographist/model/pull/308) | `12f081ab` | waiting | Benchmark ten kinds of native work, frozen before the first run |
| [309](https://github.com/Scenographist/model/pull/309) | `88962e6b` | waiting | One corpus of layout questions answered on paper, and a proof beside an unmeasured door (#24, #230, #61, #221) |
| [310](https://github.com/Scenographist/model/pull/310) | `cb51e470` | waiting | What is met and what is open for each geometry issue (#217, #61) |
| [311](https://github.com/Scenographist/model/pull/311) | `05e9dcee` | waiting | Rehearse the merge of all native branches in a throwaway repository |
| [312](https://github.com/Scenographist/model/pull/312) | `3b96adcb` | waiting | Take a layout of the solver to an edit of the product and back (#290) |
| [313](https://github.com/Scenographist/model/pull/313) | `2c025bd4` | waiting | Tell a new colour from a moved wall, with four registered scenes |
| [314](https://github.com/Scenographist/model/pull/314) | `9b39e3f6` | waiting | Remember requests across a restart of the model service |
| [315](https://github.com/Scenographist/model/pull/315) | `f95cecde` | waiting | Forest treasure hunt, and an evaluation of proceed, ask or refuse |
| [316](https://github.com/Scenographist/model/pull/316) | `5e4bf29b` | waiting | Geometry: shapes that are turned, mirrored and scaled, and what the box index costs by kind of scene |
| [317](https://github.com/Scenographist/model/pull/317) | `94fb2099` | waiting | Native scene: rules of the author as facts, and removal between revisions |
| [318](https://github.com/Scenographist/model/pull/318) | `4306fc93` | waiting | Blind review of edits, and the product's release rule on what people say |
| [319](https://github.com/Scenographist/model/pull/319) | `0b1c6a09` | waiting | Let a native answer through only with a signed decision, and remember trips |
| [320](https://github.com/Scenographist/model/pull/320) | `2f3bbc0b` | waiting | Mesh topology over the channel: 1.57 to 1.99 times as fast as TypeScript, limit of 3 still not met |
| [321](https://github.com/Scenographist/model/pull/321) | `5aec31f0` | waiting | Layout solver: prove it when the longest move is too short |
| [322](https://github.com/Scenographist/model/pull/322) | `5f9e0b60` | waiting | Cloudflare inventory: replay the whole of #64 in one run |
| [323](https://github.com/Scenographist/model/pull/323) | `f15995fd` | waiting | Native: build twice and compare, and closure evidence at the new heads |
| [324](https://github.com/Scenographist/model/pull/324) | `f2b0f4d9` | waiting | Integration (do not merge): the open native work in one tree |
| [335](https://github.com/Scenographist/model/pull/335) | `37b1d696` | waiting | Recheck source rights before releasing embedding rows and isolate hash reuse |
| [343](https://github.com/Scenographist/model/pull/343) | `29edd348` | waiting | Run retrieval.embed across the native channel with a real Python process |
| [346](https://github.com/Scenographist/model/pull/346) | `f75cbc7c` | waiting | Bring the native checks of the service to main (work of 279) |
| [347](https://github.com/Scenographist/model/pull/347) | `b4a2afba` | waiting | Judge a scene by what was asked for (#344) |
| [348](https://github.com/Scenographist/model/pull/348) | `7408c415` | waiting | Replay one design request through every process (#345) |

## For the owner

- **Name a person as reviewer** who wrote none of it. On 26 December the owner confirmed that a person had reviewed the merged pull requests, and eight issues were closed on that. Does this also hold for the other issues that are ready and complete on `main`?
- **Pin:** `calculate`, simulation payloads, admission checkpoint and four kinds of equipment (#214, #61). Then product pull request 1478, which has the client for the model service.
- **Broker:** machine, account, operator, copies and how long records stay (#72, #106).
- **Model:** what may run, where, with which limits (#13, #42, #219, #248), and an encoder (#229). [pilot/owner-decisions.md](pilot/owner-decisions.md) has the four decisions of the product, each with a suggested answer.
- **Data:** the export from Drive (#4, #218), and a signature for training (#243).
- **People:** labels for #95 and #108, the walkthrough of #105, sealed tasks for #7, designers for #291.
- **Machines:** a Mac (#234), an NVIDIA card (#235, #237), and more than one CI job at a time (#220).
- **#73, #213, #217 and #222 are closed**, and only reviews by agents are on record for them. The last three closed by themselves with the merge. Name a review for each, or open them again.
