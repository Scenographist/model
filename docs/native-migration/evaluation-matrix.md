# What is measured, and what it does not show

28 December 2026. One row for each question, with the result, the number of cases and the place where it is written down. Different kinds of work are never added up. **No stage of the project is qualified: 0 of 25 gates.** No model with weights has run, and no GPU was there.

- **Made up** means scenes and requests that were written for the test, often by the author of the code. They show that a program does what its author meant.
- **Simulated** means that a script stood in for a model or a service.

## Intelligence

| Question | Result | Kind | Where |
| --- | --- | --- | --- |
| Does the planner reach the scene that was asked for? | 2 of 4 requests that can be met, when it plans what could be typed. 1 of 4 when it asks first | Made up, 9 requests | [352](https://github.com/Scenographist/model/pull/352) |
| Of its proposals, how many are right? | 2 of 3, and 1 of 1 | the same | the same |
| Does it refuse or ask without need? | 1 of 4, and 3 of 4 | the same | the same |
| Does it go ahead where it must not? | 0 of 4 | the same | the same |
| Does it ask the right question, or refuse for the right reason? | 0 of 2 and 0 of 2: it stops, and doesn't say why in the right words | the same | the same |
| Does a context from search help? | Same answers, 5 to 29 ms more | the same | the same |
| Does the ranking without learning put the right edit first? | 96 of 96. The formula of the labels and the ranking measure the same wishes, so this shows a sound calculation and no taste | Made up | [273](https://github.com/Scenographist/model/pull/273), [361](https://github.com/Scenographist/model/pull/361) |
| Do several steps gain from going back? | 29 of 35 solved, 17 without. A simple search does it as well as the wide one | Made up, targets set before | [357](https://github.com/Scenographist/model/pull/357) |
| Does the search in the code know when it has no answer? | The best version refused 32 of 100 with an answer, where 20 are allowed, and 42 of 60 without one, where 48 are needed. **It misses both**, so it is off | 160 questions about the real product | [366](https://github.com/Scenographist/model/pull/366) |
| Does a written brief become the right request? | On first sight 66 of 100 and 46 of 100 right in everything, today 93 and 68. None of 262 went ahead wrongly. It asks back often | Rules, no model. Written by agents | [365](https://github.com/Scenographist/model/pull/365), [394](https://github.com/Scenographist/model/pull/394) |
| Does it read a request like the product does? | **No.** 47 of 54 are read differently. Right: the product 21, the reader 17, both 10. Went ahead wrongly: the product 3, the reader 0 | Rules on both sides, real product code. Written by an agent that saw neither | [408](https://github.com/Scenographist/model/pull/408) |
| Can long sessions be shortened? | 67% fewer tokens at 20 turns and 85% at 50. Nothing forbidden was shown and no protected line was lost. The first try on unseen sessions did show 6 forbidden facts, and that was repaired | Made up, 200 sessions each, no model | [364](https://github.com/Scenographist/model/pull/364), [395](https://github.com/Scenographist/model/pull/395) |
| Is a learned ranking better? | **Blocked.** Nothing is trained, and no grant exists | | [363](https://github.com/Scenographist/model/pull/363) |
| Does a ranker need to know what stands next to what? | These data can't show it. The prototype is 1.6 times as slow in small rooms, where 1.25 is allowed, so it isn't used | Random weights | [374](https://github.com/Scenographist/model/pull/374) |
| Which place in one picture is which in another? | 2,870,695 of 2,911,758 right, 38,082 without an answer, 2,981 wrong | Made up, 4 scenes | [370](https://github.com/Scenographist/model/pull/370) |
| What do designers prefer? | **Blocked.** It needs people | | [291](https://github.com/Scenographist/model/issues/291) |

Four requests that can be met are too few to compare planners. One more or less changes 25 points.

## Correctness

| Question | Result | Kind | Where |
| --- | --- | --- | --- |
| Do all tests pass at the pinned product? | See [integration.md](integration.md) for the counts of the newest tree | Real product code | [311](https://github.com/Scenographist/model/pull/311) |
| And at the product of today? | 25 of 4,317 fail, all for known causes. None is a defect of the model or the product | Real product code | [259](https://github.com/Scenographist/model/pull/259) |
| Do both sides read the contract of the service alike? | 1,278 altered messages: the same 1,194 refused | Real code of both | [301](https://github.com/Scenographist/model/pull/301) |
| Does one request reach the right edit? | Yes, at the pin and at the product of today. 20 bad requests and 14 bad cases of the command rail show nothing | Real processes, the model is a script | [348](https://github.com/Scenographist/model/pull/348) |
| And with the product's own accounts, database and credits? | 25 of 26 cases at product main, 26 of 26 with its pull request 1636. The one: an undo that is interrupted right after its claim is lost. At the pin it is blocked, because the client is missing there | Real product code in its test Worker, the model is a script. Run by its author, and again here | [383](https://github.com/Scenographist/model/pull/383) |
| Is a cue ever dropped? | The planner could drop one. Now such a plan goes to a person as a whole | Made up | [349](https://github.com/Scenographist/model/pull/349), [350](https://github.com/Scenographist/model/pull/350), [351](https://github.com/Scenographist/model/pull/351) |
| Do the hard rules know glass? | **No.** Clear glass counts as a wall. 48 right places are refused. That errs on the safe side | Made up | [361](https://github.com/Scenographist/model/pull/361) |

## Latency and memory

One machine with four cores and no GPU.

| Question | Result | Limit, set before | Where |
| --- | --- | --- | --- |
| One request, from the message to the edit | 63 to 67 ms in the middle, p95 72 to 87 ms | none set | [348](https://github.com/Scenographist/model/pull/348) |
| The same from a cold start | 2,030 to 2,264 ms, p95 2,038 to 2,497 ms | none set | the same |
| Memory of each process | service 263 MiB, planner 28, ranker 22, solver 4.3, check in Rust 4.1 | none set | the same |
| Contacts between boxes, layouts, planner, attention, light | met | see there | [308](https://github.com/Scenographist/model/pull/308) |
| Gradient, search over declarations, binary frames, mesh topology | **not met**, so they are off or stay in TypeScript | the same | the same |
| Large meshes that are kept in the process | 4.5 to 7 times as fast as TypeScript. Small ones gain nothing | 3 times | [356](https://github.com/Scenographist/model/pull/356), [353](https://github.com/Scenographist/model/pull/353) |
| A decision of the ranker in a room of 72 things | p95 20 ms, was 193 | 50 ms | [367](https://github.com/Scenographist/model/pull/367) |
| Reading samples from the disk | Memory stays level with ten times the rows. The first reading takes about 1.5 times as long | level memory | [359](https://github.com/Scenographist/model/pull/359) |
| First text of a model, embedding, shaders on a real GPU, still images | **Blocked:** hardware, weights or the pinned Blender | set | [308](https://github.com/Scenographist/model/pull/308) |

## Capacity

| Question | Result | Kind | Where |
| --- | --- | --- | --- |
| How much mixed work fits on one machine? | With a model of 3 GiB, up to 13 or 26 pieces of work a minute from six projects. With 16 GiB, never within the limits | Simulated, assumed speeds | [362](https://github.com/Scenographist/model/pull/362) |
| Does anything run twice or wait for ever? | No, in 40 runs of 300 pieces of work | Simulated | the same |
| Two machines | **Not built.** Requests are kept on one machine | | [314](https://github.com/Scenographist/model/pull/314) |

## Cost

| Question | Result |
| --- | --- |
| Credits for the edits here | 0. The model proposes, and only the product bills |
| Cost of an answer that passed its checks | **Unknown.** It needs a model, a machine and a price |
| Cost of an operation at Cloudflare | Estimated from public prices for a made-up account in [306](https://github.com/Scenographist/model/pull/306) |

## Recovery

| Question | Result | Kind | Where |
| --- | --- | --- | --- |
| The service is killed in the middle | No request ran twice, at 11 places | Real process, really killed | [314](https://github.com/Scenographist/model/pull/314) |
| The whole way is cut at six places | No second dispatch and no wrong edit. A repeat gives the same answer | Real processes | [348](https://github.com/Scenographist/model/pull/348) |
| A native program dies or lies | The present check in TypeScript answers | Real processes | [301](https://github.com/Scenographist/model/pull/301) |
| Runbooks of the connector | 34 of 34 went as written | Simulated, by an agent. A person has not walked through them | [105](https://github.com/Scenographist/model/issues/105) |

## What would change this page

1. Requests and answers by people who wrote none of the code, kept sealed ([7](https://github.com/Scenographist/model/issues/7)).
2. An admitted model on an approved machine ([13](https://github.com/Scenographist/model/issues/13), [42](https://github.com/Scenographist/model/issues/42)).
3. A second person who repeats the runs.
