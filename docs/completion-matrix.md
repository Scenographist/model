<!-- Written by scripts/issue-record.ts from contracts/program/issues.v1.json. Change that file. -->
# Completion matrix

State of 2026-12-28 10:12 UTC, `main` at `ec6d097e`. 139 implementation issues and 12 epics are open. Closed, but without a review by a person on record: [213](https://github.com/Scenographist/model/issues/213), [217](https://github.com/Scenographist/model/issues/217), [222](https://github.com/Scenographist/model/issues/222).

| State | Issues |
| --- | ---: |
| Completed and independently verified | 8 |
| Implemented and tested | 1 |
| Implemented but unreviewed | 54 |
| Awaiting integration | 30 |
| CI failing | 17 |
| Implementation incomplete | 18 |
| Blocked by owner decision | 4 |
| Blocked by rights | 5 |
| Blocked by hardware or artifacts | 3 |
| Blocked by people or a service | 10 |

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
- **All branches together:** 72 pull requests are in it, with the three choices of the owner. At 7fcedd91, 31 of 32 checks passed. The licence of cffi fails, because the owner declined it. TypeScript 3,825 passed, with the product at the pin 4,341, Rust 473, Python 1,841. The replay of one whole request was not in that run and failed on GitHub over the code of one refusal. It is repaired at the commit named here, and passes there. Commit `7aaa351efb28c752f46019fef466d80a56fd4895`. This says nothing about `main`.
- **Stages:** 0 of 25 gates of the five stages are met. That is judged on its own, in [stage-gates.md](stage-gates.md), and never from the number of merged pull requests.
- **Moved since that run:** [210](https://github.com/Scenographist/model/pull/210), [311](https://github.com/Scenographist/model/pull/311), [312](https://github.com/Scenographist/model/pull/312), [319](https://github.com/Scenographist/model/pull/319), [320](https://github.com/Scenographist/model/pull/320), [321](https://github.com/Scenographist/model/pull/321), [350](https://github.com/Scenographist/model/pull/350), [352](https://github.com/Scenographist/model/pull/352), [353](https://github.com/Scenographist/model/pull/353), [356](https://github.com/Scenographist/model/pull/356), [363](https://github.com/Scenographist/model/pull/363), [372](https://github.com/Scenographist/model/pull/372), [375](https://github.com/Scenographist/model/pull/375), [379](https://github.com/Scenographist/model/pull/379), [380](https://github.com/Scenographist/model/pull/380), [381](https://github.com/Scenographist/model/pull/381), [382](https://github.com/Scenographist/model/pull/382), [383](https://github.com/Scenographist/model/pull/383), [406](https://github.com/Scenographist/model/pull/406), [407](https://github.com/Scenographist/model/pull/407), [408](https://github.com/Scenographist/model/pull/408), [409](https://github.com/Scenographist/model/pull/409), [410](https://github.com/Scenographist/model/pull/410), [411](https://github.com/Scenographist/model/pull/411), [412](https://github.com/Scenographist/model/pull/412), [413](https://github.com/Scenographist/model/pull/413).

## Issues of the native programme

| Issue | Session | State | Criteria met | Pull requests | What is missing |
| --- | --- | --- | --- | --- | --- |
| [213](https://github.com/Scenographist/model/issues/213) Native architecture, ownership and stages | 06 | Implemented but unreviewed | 2 on main, of 2 | - | Closed, by the merge of pull request 253 on 27 December. No review by a person is on record. |
| [214](https://github.com/Scenographist/model/issues/214) Product pin and native contracts | 06 | CI failing | 3 in pull requests, of 4 | [259](https://github.com/Scenographist/model/pull/259), [301](https://github.com/Scenographist/model/pull/301) | At product main of 28 December, 25 tests of 4,317 fail, all for causes that are written down. None is a fault of the model or the product. A person decides about `calculate`, simulation payloads, the admission checkpoint, four kinds of equipment and how sound from the side is spread. The client of the model service is on the main of the product and not at the pin. |
| [215](https://github.com/Scenographist/model/issues/215) Python package and tensors | 01 | Awaiting integration | 3 in pull requests, of 3 | [271](https://github.com/Scenographist/model/pull/271) | The CUDA profile was never installed. Its licence needs a person. |
| [216](https://github.com/Scenographist/model/issues/216) GPU capabilities and dispatch | 04 | Implemented but unreviewed | 2 on main, of 2 | - | Only a software driver was seen. No GPU. |
| [217](https://github.com/Scenographist/model/issues/217) Rust workspace and typed buffers | 02 | Implemented but unreviewed | 3 on main, of 3 | [310](https://github.com/Scenographist/model/pull/310), [323](https://github.com/Scenographist/model/pull/323) | Closed, by the merge of pull request 254 on 27 December. No review by a person is on record. |
| [218](https://github.com/Scenographist/model/issues/218) Research data for native workers | 05 | Blocked by rights | 2 on main, of 3 | [373](https://github.com/Scenographist/model/pull/373) | Needs the export from the Drive folder that `research request` prints, an operator who registers the files, and rights for each record. |
| [219](https://github.com/Scenographist/model/issues/219) Signed admission of models and runtimes | 03 | Awaiting integration | 3 in pull requests, of 3 | [250](https://github.com/Scenographist/model/pull/250) | No real model can be admitted at the product pin. |
| [220](https://github.com/Scenographist/model/issues/220) CI for Rust, Python, protocol and GPU | 06 | CI failing | 3 in pull requests, of 4 | [260](https://github.com/Scenographist/model/pull/260), [297](https://github.com/Scenographist/model/pull/297), [406](https://github.com/Scenographist/model/pull/406) | GitHub starts about one job at a time for all branches. The same commands ran on a local machine for the merged tree. Whether `native` becomes a required check is for the owner. |
| [221](https://github.com/Scenographist/model/issues/221) Exact predicates and mesh topology in Rust | 02 | CI failing | 3 in pull requests, of 3 | [255](https://github.com/Scenographist/model/pull/255), [298](https://github.com/Scenographist/model/pull/298), [309](https://github.com/Scenographist/model/pull/309), [316](https://github.com/Scenographist/model/pull/316), [320](https://github.com/Scenographist/model/pull/320) | 1.99 times as fast as TypeScript at 100,000 faces with the way there and back. The limit of the benchmark is 3, so TypeScript stays in use. |
| [222](https://github.com/Scenographist/model/issues/222) One protocol for Python, Rust and TypeScript | 06 | CI failing | 3 on main, of 3 | [297](https://github.com/Scenographist/model/pull/297) | Closed, by the merge of pull request 261 on 27 December. No review by a person is on record. Pull request 297 moves the older frames to this protocol. A binary frame is 3.3 times as fast as JSON for 1.2 MB. The limit was 5. |
| [223](https://github.com/Scenographist/model/issues/223) Trees over boxes and faces | 02 | CI failing | 3 in pull requests, of 3 | [278](https://github.com/Scenographist/model/pull/278), [316](https://github.com/Scenographist/model/pull/316), [380](https://github.com/Scenographist/model/pull/380), [381](https://github.com/Scenographist/model/pull/381) | The review by a person. |
| [224](https://github.com/Scenographist/model/issues/224) Native view of a scene | 02 | CI failing | 3 in pull requests, of 3 | [263](https://github.com/Scenographist/model/pull/263), [299](https://github.com/Scenographist/model/pull/299), [317](https://github.com/Scenographist/model/pull/317), [379](https://github.com/Scenographist/model/pull/379), [382](https://github.com/Scenographist/model/pull/382) | The review by a person. |
| [225](https://github.com/Scenographist/model/issues/225) Supervisor of local model processes | 03 | Awaiting integration | 3 in pull requests, of 3 | [258](https://github.com/Scenographist/model/pull/258) | The review by a person. |
| [226](https://github.com/Scenographist/model/issues/226) Samples of scenes and cues | 01 | Awaiting integration | 3 in pull requests, of 3 | [272](https://github.com/Scenographist/model/pull/272) | The labels come from a formula and not from people. |
| [227](https://github.com/Scenographist/model/issues/227) Benchmark of native code | 06 | CI failing | 3 in pull requests, of 3 | [308](https://github.com/Scenographist/model/pull/308), [320](https://github.com/Scenographist/model/pull/320) | A second run on the combined tree gave the same verdicts. Somebody else than the author has to repeat it. GPU, inference, embedding, the learned ranker and Blender are blocked. |
| [228](https://github.com/Scenographist/model/issues/228) Native index of source files | 05 | Blocked by people or a service | 2 in pull requests, of 3 | [256](https://github.com/Scenographist/model/pull/256) | Lists for Python and SQL came from agents. There is none for Rust, shaders, C++ and configuration. |
| [229](https://github.com/Scenographist/model/issues/229) Embedding and reranking in Python | 05 | Blocked by rights | 2 on main, of 3 | - | An encoder with its licence has to be approved. |
| [230](https://github.com/Scenographist/model/issues/230) Native layout solver | 02 | CI failing | 3 in pull requests, of 3 | [284](https://github.com/Scenographist/model/pull/284), [302](https://github.com/Scenographist/model/pull/302), [309](https://github.com/Scenographist/model/pull/309), [312](https://github.com/Scenographist/model/pull/312), [321](https://github.com/Scenographist/model/pull/321) | With 400 tries its best layout moves things 42% further than needed. |
| [231](https://github.com/Scenographist/model/issues/231) Files from CAD, BIM and mesh programs | 02 | Awaiting integration | 3 in pull requests, of 3 | [286](https://github.com/Scenographist/model/pull/286), [304](https://github.com/Scenographist/model/pull/304), [385](https://github.com/Scenographist/model/pull/385) | The review by a person. |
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
| [244](https://github.com/Scenographist/model/issues/244) Jobs for native work | 04 | Implemented but unreviewed | 3 on main, of 3 | [377](https://github.com/Scenographist/model/pull/377) | The review by a person. |
| [245](https://github.com/Scenographist/model/issues/245) Agents that ask native programs | 05 | Awaiting integration | 3 in pull requests, of 3 | [285](https://github.com/Scenographist/model/pull/285) | The review by a person. |
| [246](https://github.com/Scenographist/model/issues/246) Planner with tools | 01 | Awaiting integration | 3 in pull requests, of 3 | [275](https://github.com/Scenographist/model/pull/275), [300](https://github.com/Scenographist/model/pull/300) | The review by a person. |
| [247](https://github.com/Scenographist/model/issues/247) Choosing and keeping runtimes | 03 | Awaiting integration | 2 in pull requests, of 2 | [281](https://github.com/Scenographist/model/pull/281), [305](https://github.com/Scenographist/model/pull/305) | No real model was measured. |
| [248](https://github.com/Scenographist/model/issues/248) Model service with native parts | 06 | CI failing | 4 in pull requests, of 5 | [301](https://github.com/Scenographist/model/pull/301), [314](https://github.com/Scenographist/model/pull/314), [319](https://github.com/Scenographist/model/pull/319), [346](https://github.com/Scenographist/model/pull/346) | Product issues 1183 and 1184 decide the model and its place. Every native part stays at `off` or `shadow`. The first two checks were merged into a branch that had already gone to main. Pull request 346 brings them there. |
| [287](https://github.com/Scenographist/model/issues/287) Rehearsal of all branches together | 06 | Awaiting integration | 3 in pull requests, of 3 | [311](https://github.com/Scenographist/model/pull/311) | The review by a person. |
| [288](https://github.com/Scenographist/model/issues/288) Cancelling, withdrawing and publishing checkpoints | 01 | Awaiting integration | 2 in pull requests, of 2 | [274](https://github.com/Scenographist/model/pull/274) | Real training stays with #243. |
| [289](https://github.com/Scenographist/model/issues/289) Requests across a restart of the service | 03 | Awaiting integration | 3 in pull requests, of 3 | [314](https://github.com/Scenographist/model/pull/314) | One machine and one process. Two machines need a shared store, which nobody has decided on. |
| [290](https://github.com/Scenographist/model/issues/290) From the solver through the ranking to a preview | 02 | CI failing | 3 in pull requests, of 3 | [301](https://github.com/Scenographist/model/pull/301), [312](https://github.com/Scenographist/model/pull/312) | With the functions of the product, and not with its server or screen. |
| [291](https://github.com/Scenographist/model/issues/291) Preferences of designers | 01 | Blocked by people or a service | 3 in pull requests, of 4 | [318](https://github.com/Scenographist/model/pull/318) | Professionals who review, and decision D6 of product issue 439 about the second comparison. All reviews in the repository are invented, and every report is blocked. |
| [292](https://github.com/Scenographist/model/issues/292) Images with depth, normals and ids | 04 | Awaiting integration | 3 in pull requests, of 3 | [313](https://github.com/Scenographist/model/pull/313) | Drawn by Blender on the CPU. The drawing by the product comes from its pull request 1490, which is not merged. |
| [293](https://github.com/Scenographist/model/issues/293) Withdrawal through search, planner and memory | 05 | Awaiting integration | 3 in pull requests, of 3 | [285](https://github.com/Scenographist/model/pull/285) | The review by a person. |
| [294](https://github.com/Scenographist/model/issues/294) Evidence for switching on, and trips that last | 03 | CI failing | 3 in pull requests, of 3 | [319](https://github.com/Scenographist/model/pull/319) | Who may sign is a decision of the owner. |
| [295](https://github.com/Scenographist/model/issues/295) Requests with several steps | 05 | Blocked by people or a service | 2 in pull requests, of 3 | [315](https://github.com/Scenographist/model/pull/315) | The plan format is only in product pull request 1480, which is open. And somebody independent has to write cases. Rules and answers are by one author. No model was asked. |
| [325](https://github.com/Scenographist/model/issues/325) Text and rights in the embedding worker | 05 | Awaiting integration | 2 in pull requests, of 2 | [335](https://github.com/Scenographist/model/pull/335) | Opened on 27 December. A finding on `main`. Nothing uses it in production. |
| [326](https://github.com/Scenographist/model/issues/326) Scene buffers that are used again | 02 | CI failing | 2 in pull requests, of 2 | [353](https://github.com/Scenographist/model/pull/353), [356](https://github.com/Scenographist/model/pull/356), [413](https://github.com/Scenographist/model/pull/413) | Opened on 27 December. **Two pull requests do the same. Only one may be merged.** 356 also keeps scenes, and compares boxes with a fair index of TypeScript. |
| [327](https://github.com/Scenographist/model/issues/327) Search that knows when it has no answer | 05 | Blocked by rights | 1 in pull requests, of 2 | [366](https://github.com/Scenographist/model/pull/366) | An encoder with its licence has to be approved (#229). Without one no version passes. Opened on 27 December. The best version refuses 32 of 100 wrongly and 42 of 60 rightly, so the search stays off. A trained encoder is missing. |
| [328](https://github.com/Scenographist/model/issues/328) Context over several turns | 05 | Awaiting integration | 2 in pull requests, of 2 | [364](https://github.com/Scenographist/model/pull/364), [395](https://github.com/Scenographist/model/pull/395) | Opened on 27 December. The owner chose 364 on 28 December. 358 is a draft now. The first run on unseen conversations showed 6 forbidden facts, and that was repaired. Where the service would use it is open. |
| [329](https://github.com/Scenographist/model/issues/329) Planning over several steps | 01 | Awaiting integration | 2 in pull requests, of 2 | [357](https://github.com/Scenographist/model/pull/357) | Opened on 27 December. It is off. Going back a step does it: a simpler search solves the same tasks for less. |
| [330](https://github.com/Scenographist/model/issues/330) Ranking with relations | 01 | Awaiting integration | 2 in pull requests, of 2 | [374](https://github.com/Scenographist/model/pull/374) | Opened on 27 December. Trained comparisons need a grant. |
| [331](https://github.com/Scenographist/model/issues/331) Samples from more fields | 01 | Blocked by people or a service | 1 in pull requests, of 2 | [361](https://github.com/Scenographist/model/pull/361) | Professionals with permission, and an independent author for the sealed part. Opened on 27 December. It found a gap: the hard rules take clear glass for a wall. |
| [332](https://github.com/Scenographist/model/issues/332) Capacity with mixed work | 03 | Awaiting integration | 2 in pull requests, of 2 | [362](https://github.com/Scenographist/model/pull/362) | Opened on 27 December. Real numbers need an admitted model and a machine. |
| [333](https://github.com/Scenographist/model/issues/333) A smaller and faster ranker | 01 | Awaiting integration | 2 in pull requests, of 2 | [367](https://github.com/Scenographist/model/pull/367) | Opened on 27 December. The gradient in #227 still misses its limit. The time goes into 34 MB sent to another process. |
| [334](https://github.com/Scenographist/model/issues/334) The same place in several views | 01 | Awaiting integration | 2 in pull requests, of 2 | [370](https://github.com/Scenographist/model/pull/370) | Opened on 27 December. Drawn scenes only. 2,981 of 2.9 million answers are wrong, nearly all beside an edge. |
| [336](https://github.com/Scenographist/model/issues/336) Embedding as a real process | 05 | Awaiting integration | 2 in pull requests, of 2 | [343](https://github.com/Scenographist/model/pull/343) | Opened on 27 December. No encoder is approved. |
| [337](https://github.com/Scenographist/model/issues/337) Samples from permitted edits | 01 | Awaiting integration | 2 in pull requests, of 2 | [360](https://github.com/Scenographist/model/pull/360) | Opened on 27 December. Only made-up edits. Real ones need rights. |
| [338](https://github.com/Scenographist/model/issues/338) Reading samples in portions | 01 | Awaiting integration | 3 in pull requests, of 3 | [359](https://github.com/Scenographist/model/pull/359) | Opened on 27 December. A second pull request for the same, 355, was closed on 28 December. 360 and 361 stand on 359. |
| [339](https://github.com/Scenographist/model/issues/339) A learned scorer in shadow | 03 | CI failing | 3 in pull requests, of 3 | [363](https://github.com/Scenographist/model/pull/363) | Opened on 27 December. No model was trained and no grant exists, so every request is refused today. |
| [340](https://github.com/Scenographist/model/issues/340) From a written brief to objects, sizes and times | 05 | Blocked by people or a service | 1 in pull requests, of 2 | [365](https://github.com/Scenographist/model/pull/365), [394](https://github.com/Scenographist/model/pull/394) | A person who writes and judges sentences without knowing the rules. Opened on 27 December. The owner chose 365 on 28 December. 369 is a draft now. 394 goes into 365 first. It asks back often: 93 and 68 of 100 are right in everything, after 66 and 46 on first sight. |
| [341](https://github.com/Scenographist/model/issues/341) Layouts that the solver misses | 02 | CI failing | 3 in pull requests, of 3 | [372](https://github.com/Scenographist/model/pull/372), [375](https://github.com/Scenographist/model/pull/375) | Opened on 27 December. **Two pull requests do the same. Only one may be merged.** 375 was held against a complete reference of 1,650 scenes, 372 against 120. |
| [342](https://github.com/Scenographist/model/issues/342) Cue changes checked on the timeline | 04 | CI failing | 3 in pull requests, of 3 | [349](https://github.com/Scenographist/model/pull/349), [350](https://github.com/Scenographist/model/pull/350), [351](https://github.com/Scenographist/model/pull/351) | Opened on 27 December. The product has no operation for a cue. 349 goes into 300, and 350 into 348. |
| [344](https://github.com/Scenographist/model/issues/344) Judging the result and not the candidate | 06 | CI failing | 2 in pull requests, of 2 | [347](https://github.com/Scenographist/model/pull/347), [352](https://github.com/Scenographist/model/pull/352) | Opened on 27 December. Four requests that can be met are too few to rank planners. The page names four cases that a person should decide. |
| [345](https://github.com/Scenographist/model/issues/345) One signed request through the real programs | 06 | Implementation incomplete | 3 in pull requests, of 4 | [348](https://github.com/Scenographist/model/pull/348), [350](https://github.com/Scenographist/model/pull/350), [383](https://github.com/Scenographist/model/pull/383) | Opened on 27 December. The model is a script, and no payment took part. The main of the product fails one of the 26 cases: an undo that is interrupted right after its claim is lost. Its pull request 1636 repairs that, and all 26 pass there. The learned order is in 363 and has no grant. |
| [386](https://github.com/Scenographist/model/issues/386) A decision about a licence holds for one version | 06 | CI failing | 2 in pull requests, of 3 | [406](https://github.com/Scenographist/model/pull/406) | The owner declined cffi 2.1.1 and 2.0.0. What checks the signature on a permission to train instead is open. The pull request names four ways. Opened on 28 December. 41 of 97 branches need cffi. The licences of the 50 packages for NVIDIA cards were never read. |
| [387](https://github.com/Scenographist/model/issues/387) Exact wishes from the brief to the last scene | 01 | Implementation incomplete | 0, of 2 | - | Opened on 28 December. |
| [388](https://github.com/Scenographist/model/issues/388) Seeing through and walking through | 02 | Implementation incomplete | 0, of 2 | - | Opened on 28 December. |
| [389](https://github.com/Scenographist/model/issues/389) Wrong places at edges between two pictures | 04 | Implementation incomplete | 0, of 2 | - | Opened on 28 December. |
| [390](https://github.com/Scenographist/model/issues/390) Do relations change the right order? | 01 | Implementation incomplete | 0, of 2 | - | Opened on 28 December. |
| [391](https://github.com/Scenographist/model/issues/391) When a mesh is worth keeping | 02 | Implementation incomplete | 0, of 2 | - | Opened on 28 December. |
| [392](https://github.com/Scenographist/model/issues/392) Admission while the load jumps | 03 | Implementation incomplete | 0, of 2 | - | Opened on 28 December. |
| [393](https://github.com/Scenographist/model/issues/393) Lost answers and interrupted writes | 03 | Implementation incomplete | 0, of 2 | - | Opened on 28 December. It continues the undo that can get lost, which 383 found. |
| [396](https://github.com/Scenographist/model/issues/396) Checking only the cues that a change reaches | 04 | Implementation incomplete | 0, of 2 | - | Opened on 28 December. |
| [397](https://github.com/Scenographist/model/issues/397) Corrections and follow-ups over several turns | 05 | Implementation incomplete | 0, of 2 | - | Opened on 28 December. |
| [398](https://github.com/Scenographist/model/issues/398) Is the evidence for each claim complete? | 05 | Implementation incomplete | 0, of 2 | - | Opened on 28 December. |
| [399](https://github.com/Scenographist/model/issues/399) The same written request in the product and here | 06 | Blocked by owner decision | 2 in pull requests, of 3 | [408](https://github.com/Scenographist/model/pull/408) | The pinned product has no such router. The pin has to move first (#214). Opened on 28 December. 47 of 54 are read differently. Right: the product 21, the reader here 17. The product went ahead wrongly 3 times, the reader never. The page has nine differences, and what would settle each. |
| [400](https://github.com/Scenographist/model/issues/400) What an interrupted training has already used | 01 | Implementation incomplete | 0, of 2 | - | Opened on 28 December. No session is named. The one here has the folder. |
| [401](https://github.com/Scenographist/model/issues/401) The whole prompt against the limit of the runtime | 03 | Implementation incomplete | 0, of 2 | - | Opened on 28 December. No session is named. The one here has the folder. |
| [402](https://github.com/Scenographist/model/issues/402) The shared limit in the real service and its workers | 03 | Implementation incomplete | 0, of 2 | - | Opened on 28 December. No session is named. The one here has the folder. |
| [403](https://github.com/Scenographist/model/issues/403) A second ranking in the native worker | 05 | Implementation incomplete | 0, of 2 | - | Opened on 28 December. No session is named. The one here has the folder. |
| [404](https://github.com/Scenographist/model/issues/404) Sizes in dispute, from the knowledge of the product | 05 | Implementation incomplete | 0, of 1 | - | Opened on 28 December. No session is named. The one here has the folder. |
| [405](https://github.com/Scenographist/model/issues/405) New plans against the steps that the product keeps | 01 | Implementation incomplete | 0, of 1 | - | Opened on 28 December. No session is named. The one here has the folder. |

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
| [9](https://github.com/Scenographist/model/issues/9) Symbol index and coverage | 05 | Implemented but unreviewed | 4 on main, of 4 | [256](https://github.com/Scenographist/model/pull/256), [412](https://github.com/Scenographist/model/pull/412) | L1 stays blocked at the pin: Python 77.1%, SQL 86.5%, needs 90%. |
| [10](https://github.com/Scenographist/model/issues/10) Permission-aware retrieval | 05 | Implemented but unreviewed | 3 on main, of 3 | [270](https://github.com/Scenographist/model/pull/270), [412](https://github.com/Scenographist/model/pull/412) | The review by a person. |
| [13](https://github.com/Scenographist/model/issues/13) Local inference benchmarks | 03 | Blocked by owner decision | 2 on main, of 3 | - | The owner sets the limits and approves a model and a machine. Nothing was measured on a GPU or with MLX. |
| [14](https://github.com/Scenographist/model/issues/14) Read-only repository assistant | 05 | Implemented but unreviewed | 3 on main, of 3 | - | The repair of #249 is on `main`. Answers come from a script and not from a model. |
| [15](https://github.com/Scenographist/model/issues/15) Verified repair memory | 05 | Implemented but unreviewed | 3 on main, of 3 | - | The review by a person. |
| [16](https://github.com/Scenographist/model/issues/16) Routing and fenced worktrees | 05 | Implemented but unreviewed | 4 on main, of 4 | [376](https://github.com/Scenographist/model/pull/376) | The owner has not set the intervention limit, so L3 stays blocked, as the issue asks. |
| [17](https://github.com/Scenographist/model/issues/17) Isolated code changes | 05 | Implemented but unreviewed | 2 on main, of 2 | - | Its last repair, #206, is on `main`. |
| [18](https://github.com/Scenographist/model/issues/18) Advisory CI evidence | 06 | Implemented but unreviewed | 3 on main, of 3 | - | The review by a person. |
| [19](https://github.com/Scenographist/model/issues/19) Patch review and draft PR packet | 05 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [20](https://github.com/Scenographist/model/issues/20) Experience graph | 02 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [21](https://github.com/Scenographist/model/issues/21) Frozen scene fixtures | 02 | Implemented but unreviewed | 3 on main, of 3 | - | Three frozen answers were disputed and worked out again in #190. The reviewer should look at them. |
| [22](https://github.com/Scenographist/model/issues/22) Typed edit proposals and undo | 01 | Implemented but unreviewed | 4 on main, of 4 | - | The review by a person. |
| [23](https://github.com/Scenographist/model/issues/23) Geometry verification | 02 | Implemented but unreviewed | 3 on main, of 3 | - | The review by a person. |
| [24](https://github.com/Scenographist/model/issues/24) Clearance, sight and routes | 02 | Implemented but unreviewed | 3 on main, of 3 | [309](https://github.com/Scenographist/model/pull/309) | The pull request repairs an unknown answer of the Rust code beside a door that nobody measured. |
| [25](https://github.com/Scenographist/model/issues/25) Scene questions with evidence | 05 | Implemented but unreviewed | 3 on main, of 3 | [263](https://github.com/Scenographist/model/pull/263), [283](https://github.com/Scenographist/model/pull/283), [410](https://github.com/Scenographist/model/pull/410) | The review by a person. |
| [26](https://github.com/Scenographist/model/issues/26) Render comparison | 04 | Implemented but unreviewed | 3 on main, of 3 | [267](https://github.com/Scenographist/model/pull/267), [410](https://github.com/Scenographist/model/pull/410) | The pull request draws both revisions offline, twice with the same values. No physical GPU was used. |
| [28](https://github.com/Scenographist/model/issues/28) CAD and BIM fidelity | 02 | Implemented but unreviewed | 2 on main, of 2 | [384](https://github.com/Scenographist/model/pull/384) | The review by a person. |
| [29](https://github.com/Scenographist/model/issues/29) Seven receiver profiles | 02 | Implemented but unreviewed | 3 on main, of 3 | [384](https://github.com/Scenographist/model/pull/384), [385](https://github.com/Scenographist/model/pull/385), [410](https://github.com/Scenographist/model/pull/410) | The review by a person. |
| [30](https://github.com/Scenographist/model/issues/30) Cue and sensor replay | 04 | Implemented but unreviewed | 4 on main, of 4 | [267](https://github.com/Scenographist/model/pull/267), [266](https://github.com/Scenographist/model/pull/266), [410](https://github.com/Scenographist/model/pull/410) | In the pull requests the cues of the second revision survive a stop on every cue. |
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
| [75](https://github.com/Scenographist/model/issues/75) Trusted project profiles, scoped handles and credential lifetimes | 03 | Implemented and tested | 2 on main, of 2 | [212](https://github.com/Scenographist/model/pull/212), [368](https://github.com/Scenographist/model/pull/368) | The last operation, identity.inspect, is in the pull requests. |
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
| [96](https://github.com/Scenographist/model/issues/96) Rehearse Worker builds, uploads and development deployments | 04 | Implemented but unreviewed | 2 on main, of 2 | [407](https://github.com/Scenographist/model/pull/407) | A real release also needs to know what the version etag of the provider is. |
| [97](https://github.com/Scenographist/model/issues/97) Plan D1, R2, KV and queue lifecycle changes | 04 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [98](https://github.com/Scenographist/model/issues/98) Gate DNS, route, TLS, WAF, Access and secret recipes | 04 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [99](https://github.com/Scenographist/model/issues/99) Verify paired releases and rehearse compatible rollback | 04 | Implemented but unreviewed | 2 on main, of 2 | [407](https://github.com/Scenographist/model/pull/407) | The review by a person. |
| [100](https://github.com/Scenographist/model/issues/100) Cancellable MCP jobs, scoped sessions and optional HTTP | 03 | Implemented but unreviewed | 2 on main, of 2 | [409](https://github.com/Scenographist/model/pull/409) | The HTTP contract is off. |
| [101](https://github.com/Scenographist/model/issues/101) Validate Claude Code, Codex and MLX client compatibility | 03 | Blocked by people or a service | 1 on main, of 2 | - | Claude Code, Codex and a local MLX model have to run against the server. Claude Code did, without a model. |
| [102](https://github.com/Scenographist/model/issues/102) Per-operation contract, redaction and isolation conformance | 06 | Implemented but unreviewed | 2 on main, of 2 | - | 23 permissions stay proposals until the provider confirms them. |
| [103](https://github.com/Scenographist/model/issues/103) Score five phase gates, reliability, retrieval quality and cost | 06 | Implemented but unreviewed | 2 on main, of 2 | - | The review by a person. |
| [104](https://github.com/Scenographist/model/issues/104) Generate the operation handbook and offline quickstart | 01 | Completed and independently verified | 2 on main, of 2 | - | Closed by the owner. [Review](https://github.com/Scenographist/model/issues/104) |
| [105](https://github.com/Scenographist/model/issues/105) Rehearse onboarding, rotation, incident recovery and upgrades | 06 | Blocked by people or a service | 1 on main, of 2 | - | A person who wrote none of it walks through the form from #200. |
| [106](https://github.com/Scenographist/model/issues/106) Package the broker behind a locked provider adapter | 06 | Blocked by people or a service | 1 on main, of 2 | - | The owner chose a separate package on one machine on 26 December. Still open: which machine, a build of the same digest by somebody else, and a real reader and sender of state. |
| [107](https://github.com/Scenographist/model/issues/107) Connect incident investigation to a human-reviewed repair packet | 05 | Implemented but unreviewed | 2 on main, of 2 | [411](https://github.com/Scenographist/model/pull/411) | GitHub is a stand-in in all runs. The provider cannot write on a condition: a change between the last look and the write is noticed only afterwards. |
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
| [211](https://github.com/Scenographist/model/issues/211) Python, Rust and hardware for native work | 79 of 82 | One made-up request goes from the signed message to an edit that the code of the product applies and a judge accepts, twice each at the pinned product and at the product of 28 December, with six interruptions (348). With the accounts, database and credits of the product 25 of 26 cases pass, and the one is a fault of the product (383). Missing: a real model, a GPU, free text as the input, and a review by a person. All of it waits outside main. |

## Waits outside this repository

- [Scenographist/scenographist#1183](https://github.com/Scenographist/scenographist/issues/1183): which model the product may use (#219, #248).
- [Scenographist/scenographist#1184](https://github.com/Scenographist/scenographist/issues/1184): where it runs (#235, #248).
- [Scenographist/scenographist#1238](https://github.com/Scenographist/scenographist/issues/1238): whether making media belongs to the launch (#295).
- [Scenographist/scenographist#1252](https://github.com/Scenographist/scenographist/issues/1252): rights for rooms rebuilt from pictures (#292, #295).
- [Scenographist/scenographist#1171](https://github.com/Scenographist/scenographist/issues/1171): admission of models at the pin (#214, #219).

## Open pull requests

| Pull request | Head | Checks on GitHub | What |
| --- | --- | --- | --- |
| [210](https://github.com/Scenographist/model/pull/210) | `15d0f8c9` | waiting | Work out the state of every issue from one checked record |
| [212](https://github.com/Scenographist/model/pull/212) | `e317118a` | passed | Register identity.inspect with its review records |
| [250](https://github.com/Scenographist/model/pull/250) | `fa4f9da5` | passed | Check signed grants for a native model runtime |
| [252](https://github.com/Scenographist/model/pull/252) | `7a23c214` | passed | Find the nearest box per ray on a device, with the answers of f64 |
| [255](https://github.com/Scenographist/model/pull/255) | `9e60c8b2` | passed | Add exact predicates, mesh topology and solid validation in Rust (#221) |
| [256](https://github.com/Scenographist/model/pull/256) | `aa40ba48` | passed | Add a native index for Python, SQL, Rust, shaders, C++ and configuration |
| [257](https://github.com/Scenographist/model/pull/257) | `e39a05cf` | passed | Compute light, sound loss and motion natively, against an independent reference |
| [258](https://github.com/Scenographist/model/pull/258) | `7515b717` | passed | Run a model runtime as a confined process that we own |
| [259](https://github.com/Scenographist/model/pull/259) | `408d24c7` | passed | Compare today's product with the pin |
| [260](https://github.com/Scenographist/model/pull/260) | `1753221e` | passed | Check Rust, Python and the channel between them |
| [263](https://github.com/Scenographist/model/pull/263) | `dd844f64` | cancelled | Add the native scene: one reader's view, batched facts and witnesses (#224) |
| [264](https://github.com/Scenographist/model/pull/264) | `99e6066e` | passed | Run llama.cpp as a confined process with checked GGUF files |
| [266](https://github.com/Scenographist/model/pull/266) | `2febbf1e` | passed | Add exact show clocks, cue order and signal measurement |
| [267](https://github.com/Scenographist/model/pull/267) | `b26d2db4` | passed | Draw offline stills in a sandbox, and rehearse a changed scene through four handoffs |
| [268](https://github.com/Scenographist/model/pull/268) | `7c2cddec` | passed | Run MLX-LM as a confined worker on Apple silicon |
| [270](https://github.com/Scenographist/model/pull/270) | `71217105` | passed | Native hybrid search with a gate, measured and kept off (#240) |
| [271](https://github.com/Scenographist/model/pull/271) | `1d55adaa` | passed | Add the Python ML workspace with checked tensors and safe weight files |
| [272](https://github.com/Scenographist/model/pull/272) | `37382ad5` | passed | Generate a scene and cue data set with splits, labels and features |
| [273](https://github.com/Scenographist/model/pull/273) | `9a5c5c73` | passed | Rank scene edits with hard checks, readable scorers and controls |
| [274](https://github.com/Scenographist/model/pull/274) | `da2a4521` | passed | Add two PyTorch rankers with a guarded training loop |
| [275](https://github.com/Scenographist/model/pull/275) | `19b4da7a` | passed | Let a planner model ask read-only tools and pick one checked edit |
| [276](https://github.com/Scenographist/model/pull/276) | `4eeecae6` | passed | Read lines, words and proven lengths from drawings |
| [278](https://github.com/Scenographist/model/pull/278) | `911392c3` | cancelled | Add trees over boxes and faces with exact contacts and batched questions (#223) |
| [280](https://github.com/Scenographist/model/pull/280) | `23988ea2` | passed | Run vLLM as a confined process on one NVIDIA card |
| [281](https://github.com/Scenographist/model/pull/281) | `333c9095` | passed | Measure, choose and keep loaded model runtimes |
| [283](https://github.com/Scenographist/model/pull/283) | `1432914d` | passed | Build a bounded context for one question about a scene (#242) |
| [284](https://github.com/Scenographist/model/pull/284) | `08576758` | passed | Native layout solver with hard limits, cues and proofs (#230) |
| [285](https://github.com/Scenographist/model/pull/285) | `3fbe66a0` | passed | Let engineering agents ask native programs, with receipts (#245) |
| [286](https://github.com/Scenographist/model/pull/286) | `4f0b6b12` | cancelled | Native GLB reader as the interoperability pilot (#231) |
| [296](https://github.com/Scenographist/model/pull/296) | `dd06ffe5` | failed | Do not merge: all open branches together, for the checks |
| [297](https://github.com/Scenographist/model/pull/297) | `27c8bb64` | failed | Let sceno-native speak the shared protocol, and drop its own frames |
| [298](https://github.com/Scenographist/model/pull/298) | `7346f4f3` | cancelled | Prove the mesh verdicts a second way, and make native topology twice as fast |
| [299](https://github.com/Scenographist/model/pull/299) | `893d48c6` | cancelled | Native scene: what a camera frames, and what stands on a line of sight |
| [300](https://github.com/Scenographist/model/pull/300) | `539cc192` | passed | Plan from a frozen scene to a typed proposal with the native solver |
| [301](https://github.com/Scenographist/model/pull/301) | `6f8a135b` | failed | Connect layouts, boxes, the planner and the scene context to the model service, in shadow |
| [302](https://github.com/Scenographist/model/pull/302) | `49832f27` | cancelled | Native layout solver: say why a search stays open |
| [304](https://github.com/Scenographist/model/pull/304) | `d062f791` | passed | Try Open CASCADE and IfcOpenShell on our CAD files |
| [305](https://github.com/Scenographist/model/pull/305) | `b843e49e` | passed | Write down what a first real run needs, and check it |
| [306](https://github.com/Scenographist/model/pull/306) | `8562c376` | passed | Report what one operation uses and costs |
| [308](https://github.com/Scenographist/model/pull/308) | `3d2fd43b` | failed | Benchmark ten kinds of native work, frozen before the first run |
| [309](https://github.com/Scenographist/model/pull/309) | `88962e6b` | cancelled | One corpus of layout questions answered on paper, and a proof beside an unmeasured door (#24, #230, #61, #221) |
| [310](https://github.com/Scenographist/model/pull/310) | `cb51e470` | cancelled | What is met and what is open for each geometry issue (#217, #61) |
| [311](https://github.com/Scenographist/model/pull/311) | `3d84bb01` | waiting | Rehearse the merge of all native branches in a throwaway repository |
| [312](https://github.com/Scenographist/model/pull/312) | `0a72c50b` | failed | Take a layout of the solver to an edit of the product and back (#290) |
| [313](https://github.com/Scenographist/model/pull/313) | `6c27beee` | passed | Tell a new colour from a moved wall, with four registered scenes |
| [314](https://github.com/Scenographist/model/pull/314) | `b44eae1c` | passed | Remember requests across a restart of the model service |
| [315](https://github.com/Scenographist/model/pull/315) | `f95cecde` | passed | Forest treasure hunt, and an evaluation of proceed, ask or refuse |
| [316](https://github.com/Scenographist/model/pull/316) | `5e4bf29b` | passed | Geometry: shapes that are turned, mirrored and scaled, and what the box index costs by kind of scene |
| [317](https://github.com/Scenographist/model/pull/317) | `94fb2099` | passed | Native scene: rules of the author as facts, and removal between revisions |
| [318](https://github.com/Scenographist/model/pull/318) | `1c23a086` | passed | Blind review of edits, and the product's release rule on what people say |
| [319](https://github.com/Scenographist/model/pull/319) | `e4266b82` | failed | Let a native answer through only with a signed decision, and remember trips |
| [320](https://github.com/Scenographist/model/pull/320) | `4dbcf48f` | failed | Mesh topology over the channel: 1.57 to 1.99 times as fast as TypeScript, limit of 3 still not met |
| [321](https://github.com/Scenographist/model/pull/321) | `13298b54` | failed | Layout solver: prove it when the longest move is too short |
| [322](https://github.com/Scenographist/model/pull/322) | `b62c5cee` | passed | Cloudflare inventory: replay the whole of #64 in one run |
| [323](https://github.com/Scenographist/model/pull/323) | `f15995fd` | passed | Native: build twice and compare, and closure evidence at the new heads |
| [324](https://github.com/Scenographist/model/pull/324) | `c02395be` | failed | Integration (do not merge): the open native work in one tree |
| [335](https://github.com/Scenographist/model/pull/335) | `e99b4525` | passed | Recheck source rights before releasing embedding rows and isolate hash reuse |
| [343](https://github.com/Scenographist/model/pull/343) | `23cd4c03` | passed | Run retrieval.embed across the native channel with a real Python process |
| [346](https://github.com/Scenographist/model/pull/346) | `13d930d9` | passed | Bring the native checks of the service to main (work of 279) |
| [347](https://github.com/Scenographist/model/pull/347) | `d4a016b5` | passed | Judge a scene by what was asked for (#344) |
| [348](https://github.com/Scenographist/model/pull/348) | `7aaa351e` | waiting | Replay one design request through every process (#345) |
| [349](https://github.com/Scenographist/model/pull/349) | `a914c6c1` | passed | Hand a plan with a cue to a person as a whole (#342) |
| [350](https://github.com/Scenographist/model/pull/350) | `f503bf80` | failed | Carry the cue handoff through the signed answer (#342) |
| [351](https://github.com/Scenographist/model/pull/351) | `77090329` | passed | Check proposed cue changes, and never move the room without the cue |
| [352](https://github.com/Scenographist/model/pull/352) | `ac80414d` | failed | Judge the planner that exists by the scene it leaves (#344) |
| [353](https://github.com/Scenographist/model/pull/353) | `0e48399c` | failed | Keep checked geometry in the native process between questions (#326) |
| [356](https://github.com/Scenographist/model/pull/356) | `fda62371` | failed | Ask about geometry that was sent once, by a bound handle (#326) |
| [357](https://github.com/Scenographist/model/pull/357) | `aec55df7` | passed | Search over several dependent steps, and plan again only what changed (#329) |
| [358](https://github.com/Scenographist/model/pull/358) | `66ac8df6` | passed | Compact the earlier turns of a design session without losing evidence (#328) |
| [359](https://github.com/Scenographist/model/pull/359) | `2f0e8cc9` | passed | Read ranker batches in bounded memory |
| [360](https://github.com/Scenographist/model/pull/360) | `4a402ea7` | passed | Compile accepted expert edits into preference lists |
| [361](https://github.com/Scenographist/model/pull/361) | `2abff3e0` | passed | Add a curriculum of six fields with counterfactual twins |
| [362](https://github.com/Scenographist/model/pull/362) | `f64901fe` | passed | Let mixed work share one machine through one gate |
| [363](https://github.com/Scenographist/model/pull/363) | `4357ec80` | failed | Let the learned scorer run in shadow, with a receipt for every ranking |
| [364](https://github.com/Scenographist/model/pull/364) | `df1d4f6c` | passed | Leave out earlier messages that no longer hold, on the product's session documents (#328) |
| [365](https://github.com/Scenographist/model/pull/365) | `d9a1f000` | passed | Read a design brief into an exact request or one question (#340) |
| [366](https://github.com/Scenographist/model/pull/366) | `6dea011b` | passed | Name why the search loses a question, and keep the hybrid search off (#327) |
| [367](https://github.com/Scenographist/model/pull/367) | `05597c0c` | passed | Judge each edit once: large rooms ten times as fast |
| [368](https://github.com/Scenographist/model/pull/368) | `3c63839c` | passed | Put identity.inspect through its 13 checks in the host |
| [369](https://github.com/Scenographist/model/pull/369) | `49f1bbfd` | passed | Read short design briefs into checked requests (#340) |
| [370](https://github.com/Scenographist/model/pull/370) | `3b930a8d` | passed | Find a place of one registered view in another, or say why nobody can (#334) |
| [372](https://github.com/Scenographist/model/pull/372) | `cff7ee62` | failed | Layout solver: ten missed cases explained, narrow zones found, long lists ranked exactly (#341) |
| [373](https://github.com/Scenographist/model/pull/373) | `43d2e34a` | passed | Take a product project's confirmed evidence to the projection gate (#218) |
| [374](https://github.com/Scenographist/model/pull/374) | `b08eeac3` | passed | A relational ranker as a prototype, and why not to use it yet |
| [375](https://github.com/Scenographist/model/pull/375) | `9f001c88` | failed | Prove what is out of reach, find what just fits, and measure both (#341) |
| [376](https://github.com/Scenographist/model/pull/376) | `91361d16` | passed | Send every order to a person unless a specialist may do it (#16) |
| [377](https://github.com/Scenographist/model/pull/377) | `87b384f0` | passed | Copy the product's scripts folder for the fleet rehearsal (#244) |
| [378](https://github.com/Scenographist/model/pull/378) | `64c5bbf7` | passed | Count reading and every attempt after a pause against the permitted seconds |
| [379](https://github.com/Scenographist/model/pull/379) | `87db276c` | failed | Say what changed between two revisions of a scene, natively (#224) |
| [380](https://github.com/Scenographist/model/pull/380) | `f738ef02` | failed | Ask rays, sweeps, gaps and indexes the same thing in other ways (#223) |
| [381](https://github.com/Scenographist/model/pull/381) | `ad0168e0` | failed | Pin nearly flat contacts and removed objects with tests (#221, #223, #20) |
| [382](https://github.com/Scenographist/model/pull/382) | `63409019` | failed | Say what a plan holds and whether a body fits its routes, natively (#224) |
| [383](https://github.com/Scenographist/model/pull/383) | `7914bcd0` | failed | Send the design request through the product's own database and accounts (#345) |
| [384](https://github.com/Scenographist/model/pull/384) | `62424cb1` | passed | Test what a CAD file or a stored receiver run may prove (#28, #29) |
| [385](https://github.com/Scenographist/model/pull/385) | `37539716` | passed | Test which files, objects and movements the native GLB reader reports (#231, #29) |
| [394](https://github.com/Scenographist/model/pull/394) | `9ab1dec2` | passed | Never turn a second thing that is only looked at (#340) |
| [395](https://github.com/Scenographist/model/pull/395) | `2b0a6079` | passed | Test disputes and withdrawn corrections on the product's session documents (#328) |
| [406](https://github.com/Scenographist/model/pull/406) | `71cdf4d0` | failed | Bind a licence decision to one version and its files (#386) |
| [407](https://github.com/Scenographist/model/pull/407) | `91fbc294` | waiting | Keep releases and recovery cases across a restart (#96, #99) |
| [408](https://github.com/Scenographist/model/pull/408) | `bf799dd9` | waiting | Compare the product's reading of a request with ours (#399) |
| [409](https://github.com/Scenographist/model/pull/409) | `359d730f` | waiting | Run all four change executors as MCP jobs (#100) |
| [410](https://github.com/Scenographist/model/pull/410) | `3c96d9e6` | waiting | Check scene answers, GLB trees and rehearsals against separate calculations |
| [411](https://github.com/Scenographist/model/pull/411) | `f235262a` | waiting | Keep incidents across a restart, with evidence from the ledger and metrics (#107) |
| [412](https://github.com/Scenographist/model/pull/412) | `e45dc251` | waiting | Search the product's documents, workflows and settings (#9, #10) |
| [413](https://github.com/Scenographist/model/pull/413) | `6164160a` | waiting | Never forget the epoch of a project (#326) |

## For the owner

- **Pick one of each pair:** 353 or 356 (#326), 372 or 375 (#341). Suggested: 356 and 375, and the authors of the others already made them drafts. Decided on 28 December: 359, 364 and 365. The drafts 358 and 369 can be closed.
- **Instead of cffi:** you declined it, so something else has to check the signature on a permission to train. Suggested: Node, which needs no package (#386). Until then the check of licences stays red on 41 branches.
- **Name a person as reviewer** who wrote none of it. On 26 December the owner confirmed that a person had reviewed the merged pull requests, and eight issues were closed on that. Does this also hold for the other issues that are ready and complete on `main`?
- **Pin:** `calculate`, simulation payloads, admission checkpoint and four kinds of equipment (#214, #61). The main of the product now has the client for the model service.
- **Broker:** machine, account, operator, copies and how long records stay (#72, #106).
- **Model:** what may run, where, with which limits (#13, #42, #219, #248), and an encoder (#229). [pilot/owner-decisions.md](pilot/owner-decisions.md) has the four decisions of the product, each with a suggested answer.
- **Data:** the export from Drive (#4, #218), and a signature for training (#243).
- **People:** labels for #95 and #108, the walkthrough of #105, sealed tasks for #7, designers for #291.
- **Machines:** a Mac (#234), an NVIDIA card (#235, #237), and more than one CI job at a time (#220).
- **#73, #213, #217 and #222 are closed**, and only reviews by agents are on record for them. The last three closed by themselves with the merge. Name a review for each, or open them again.
