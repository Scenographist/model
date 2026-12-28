# Handoff of the native programme, 28 December 2026

**Five native pull requests are on main, and since then nothing was merged. Nothing is deployed or trained.** The specialised model exists as code and rehearsals. No model with weights has run, and no GPU was there. All 72 open branches below it pass their tests together, with the product at its pin. One check of licences fails, and only the owner can settle it. Nothing of that is a result about a model.

| What | Exactly |
| --- | --- |
| Main | `ec6d097ebdfe9f7e7e487245bd21e62c5c57e15f` |
| All branches together | [296](https://github.com/Scenographist/model/pull/296), `dd06ffe5` |
| The tested commit, with the one protocol, the service, the benchmark and one whole request on top | [348](https://github.com/Scenographist/model/pull/348), `7fcedd91d4dbc708bd92d2d34d0bf5c1fb17763f`. One repair since, `7aaa351e`: the code of one refusal |
| Product, pinned and tested | `0c3769060f444938eb1e9a7a3e7d8a85b444665f` |
| Product main, compared | `5cdf6cce46ac7e08556ed784ea062e3fcc579c99` with all tests, and `26f1d46eecd064ecb430ec13683cbd7def299d95` with one whole request through its own database |

**Start here:** pick one of each pair of pull requests that do the same, see [integration.md](integration.md). Two issues still have two. The owner has decided three.

## Merged on 27 December

The owner merged [251](https://github.com/Scenographist/model/pull/251), [253](https://github.com/Scenographist/model/pull/253), [254](https://github.com/Scenographist/model/pull/254), [261](https://github.com/Scenographist/model/pull/261), [282](https://github.com/Scenographist/model/pull/282) into main between 17:48 and 17:56 UTC. [279](https://github.com/Scenographist/model/pull/279) went into `s06/native-protocol` after that branch was already on main, so **its work is not on main.** [346](https://github.com/Scenographist/model/pull/346) brings it there. Issues [213](https://github.com/Scenographist/model/issues/213), [217](https://github.com/Scenographist/model/issues/217) and [222](https://github.com/Scenographist/model/issues/222) closed by themselves, without a review by a person on record.

## What contains what

An arrow means that the right one holds every commit of the left one.

```mermaid
flowchart LR
  255 --> 263 --> 278 --> 284 --> 286 --> 298 --> 299 --> 302 --> 304 --> 309 --> 310 --> 316 --> 317 --> 323
  250 --> 258 --> 264 --> 268 --> 280 --> 281 --> 305
  281 --> 362
  255 --> 346
  335 --> 343
  271 --> 272 --> 273 --> 274 --> 275 --> 300
  274 --> 359 --> 360 --> 361 --> 367 --> 374
  273 --> 318
  300 --> 357
  300 --> 349 --> 365 --> 394
  364 --> 395
  271 --> 276
  256 --> 270 --> 285
  283 --> 285
  374 --> 378
  286 --> 385
  285 --> 366
  285 --> 376
  212 --> 368
  266 --> 351
  313 --> 370
  271 --> 347
  323 & 385 & 305 & 362 & 346 & 343 & 378 & 318 & 357 & 394 & 276 & 366 & 376 & 395 & 368 & 351 & 370 & 347 --> 296
  alone["210 252 257 259 260 267 306 314 315 322 373 377 384"] --> 296
  296 --> 297 --> 301 --> 308 --> 319 --> 348
  314 --> 319
  347 --> 348
  301 --> 312 --> 321 --> 375 --> 381
  321 --> 379 --> 382
  321 --> 380
  308 --> 320 --> 356
  308 --> 352
  319 --> 363
  349 --> 350
  348 --> 350
  348 --> 383
```

[312](https://github.com/Scenographist/model/pull/312), [320](https://github.com/Scenographist/model/pull/320), [350](https://github.com/Scenographist/model/pull/350), [352](https://github.com/Scenographist/model/pull/352), [356](https://github.com/Scenographist/model/pull/356), [363](https://github.com/Scenographist/model/pull/363), [375](https://github.com/Scenographist/model/pull/375) and [379](https://github.com/Scenographist/model/pull/379) to [383](https://github.com/Scenographist/model/pull/383) were tried together on top of [348](https://github.com/Scenographist/model/pull/348), see [integration.md](integration.md). [324](https://github.com/Scenographist/model/pull/324) is an integration branch like [296](https://github.com/Scenographist/model/pull/296): never merge it.

## Order to review and merge

One line after the other. Within a line, from left to right. **[296](https://github.com/Scenographist/model/pull/296) is never merged.** It only shows how the conflicts are solved.

| | Pull requests |
| --- | --- |
| First. [406](https://github.com/Scenographist/model/pull/406) after [260](https://github.com/Scenographist/model/pull/260), the others in any order | [260](https://github.com/Scenographist/model/pull/260), [406](https://github.com/Scenographist/model/pull/406), [259](https://github.com/Scenographist/model/pull/259), [210](https://github.com/Scenographist/model/pull/210), [212](https://github.com/Scenographist/model/pull/212), [368](https://github.com/Scenographist/model/pull/368), [322](https://github.com/Scenographist/model/pull/322), [306](https://github.com/Scenographist/model/pull/306), [373](https://github.com/Scenographist/model/pull/373), [377](https://github.com/Scenographist/model/pull/377), [384](https://github.com/Scenographist/model/pull/384) |
| Rust geometry, one after the other. [385](https://github.com/Scenographist/model/pull/385) after [286](https://github.com/Scenographist/model/pull/286) | [255](https://github.com/Scenographist/model/pull/255), [263](https://github.com/Scenographist/model/pull/263), [278](https://github.com/Scenographist/model/pull/278), [284](https://github.com/Scenographist/model/pull/284), [286](https://github.com/Scenographist/model/pull/286), [298](https://github.com/Scenographist/model/pull/298), [299](https://github.com/Scenographist/model/pull/299), [302](https://github.com/Scenographist/model/pull/302), [304](https://github.com/Scenographist/model/pull/304), [309](https://github.com/Scenographist/model/pull/309), [310](https://github.com/Scenographist/model/pull/310), [316](https://github.com/Scenographist/model/pull/316), [317](https://github.com/Scenographist/model/pull/317), [323](https://github.com/Scenographist/model/pull/323), [385](https://github.com/Scenographist/model/pull/385) |
| Service. [346](https://github.com/Scenographist/model/pull/346) after [255](https://github.com/Scenographist/model/pull/255) | [314](https://github.com/Scenographist/model/pull/314), [346](https://github.com/Scenographist/model/pull/346) |
| Model runtimes, one after the other | [250](https://github.com/Scenographist/model/pull/250), [258](https://github.com/Scenographist/model/pull/258), [264](https://github.com/Scenographist/model/pull/264), [268](https://github.com/Scenographist/model/pull/268), [280](https://github.com/Scenographist/model/pull/280), [281](https://github.com/Scenographist/model/pull/281), [305](https://github.com/Scenographist/model/pull/305), [362](https://github.com/Scenographist/model/pull/362) |
| GPU, simulation and pictures. [351](https://github.com/Scenographist/model/pull/351) after [266](https://github.com/Scenographist/model/pull/266), and [370](https://github.com/Scenographist/model/pull/370) after [313](https://github.com/Scenographist/model/pull/313) | [252](https://github.com/Scenographist/model/pull/252), [257](https://github.com/Scenographist/model/pull/257), [266](https://github.com/Scenographist/model/pull/266), [351](https://github.com/Scenographist/model/pull/351), [267](https://github.com/Scenographist/model/pull/267), [313](https://github.com/Scenographist/model/pull/313), [370](https://github.com/Scenographist/model/pull/370) |
| Python. [359](https://github.com/Scenographist/model/pull/359) to [378](https://github.com/Scenographist/model/pull/378) one after the other | [271](https://github.com/Scenographist/model/pull/271), [272](https://github.com/Scenographist/model/pull/272), [273](https://github.com/Scenographist/model/pull/273), [274](https://github.com/Scenographist/model/pull/274), [275](https://github.com/Scenographist/model/pull/275), [300](https://github.com/Scenographist/model/pull/300), [349](https://github.com/Scenographist/model/pull/349), [357](https://github.com/Scenographist/model/pull/357), [276](https://github.com/Scenographist/model/pull/276), [318](https://github.com/Scenographist/model/pull/318), [315](https://github.com/Scenographist/model/pull/315), [347](https://github.com/Scenographist/model/pull/347), [335](https://github.com/Scenographist/model/pull/335), [343](https://github.com/Scenographist/model/pull/343), [359](https://github.com/Scenographist/model/pull/359), [360](https://github.com/Scenographist/model/pull/360), [361](https://github.com/Scenographist/model/pull/361), [367](https://github.com/Scenographist/model/pull/367), [374](https://github.com/Scenographist/model/pull/374), [378](https://github.com/Scenographist/model/pull/378) |
| Written briefs, after [349](https://github.com/Scenographist/model/pull/349) | First [394](https://github.com/Scenographist/model/pull/394) into the branch of [365](https://github.com/Scenographist/model/pull/365), then [365](https://github.com/Scenographist/model/pull/365) |
| Search and agents | [256](https://github.com/Scenographist/model/pull/256), [270](https://github.com/Scenographist/model/pull/270), [283](https://github.com/Scenographist/model/pull/283), [285](https://github.com/Scenographist/model/pull/285), [366](https://github.com/Scenographist/model/pull/366), [376](https://github.com/Scenographist/model/pull/376), and [364](https://github.com/Scenographist/model/pull/364) before or after [395](https://github.com/Scenographist/model/pull/395) |
| On top of all | [297](https://github.com/Scenographist/model/pull/297), [301](https://github.com/Scenographist/model/pull/301), [308](https://github.com/Scenographist/model/pull/308), [312](https://github.com/Scenographist/model/pull/312), [321](https://github.com/Scenographist/model/pull/321), [375](https://github.com/Scenographist/model/pull/375), [381](https://github.com/Scenographist/model/pull/381), [379](https://github.com/Scenographist/model/pull/379), [382](https://github.com/Scenographist/model/pull/382), [380](https://github.com/Scenographist/model/pull/380), [320](https://github.com/Scenographist/model/pull/320), [356](https://github.com/Scenographist/model/pull/356), [319](https://github.com/Scenographist/model/pull/319), [363](https://github.com/Scenographist/model/pull/363), [352](https://github.com/Scenographist/model/pull/352), [348](https://github.com/Scenographist/model/pull/348), [350](https://github.com/Scenographist/model/pull/350), [383](https://github.com/Scenographist/model/pull/383), [408](https://github.com/Scenographist/model/pull/408), [311](https://github.com/Scenographist/model/pull/311) |

- **Merge [260](https://github.com/Scenographist/model/pull/260) before all others.** The job Product tests takes 18 to 19 minutes on GitHub, and main ends it at 20. One run was cancelled that way without a failed test. [260](https://github.com/Scenographist/model/pull/260) gives it 40. A branch that still has the old file gets the new limit with a merge of main.
- **A stacked pull request points at the branch below it.** Before that one is merged, set its base to main. Then GitHub shows its own changes only.
- **Nine branches conflict with main or with each other**, all in lists, records or the list of commands. [integration.md](integration.md) names each, its owner and how it is solved.
- **Five repairs belong to no branch below [297](https://github.com/Scenographist/model/pull/297).** They are on [296](https://github.com/Scenographist/model/pull/296): the words of [283](https://github.com/Scenographist/model/pull/283) for four questions of [299](https://github.com/Scenographist/model/pull/299) and [317](https://github.com/Scenographist/model/pull/317), the folder `src/storage` of [314](https://github.com/Scenographist/model/pull/314) in the module map, and the options that [314](https://github.com/Scenographist/model/pull/314) and [346](https://github.com/Scenographist/model/pull/346) both give the service. The fourth is `contracts/ml/planner/solver-answers.v1.json` with its `proposal-case.v1.json`: the solver of [302](https://github.com/Scenographist/model/pull/302) and later writes one more field than the answers that the Python line recorded. The fifth lets a context say that the rules of an author are computed: [283](https://github.com/Scenographist/model/pull/283) brought the questions and [317](https://github.com/Scenographist/model/pull/317) the lists. Take each along with the second of its two pull requests.

## The way back

Nothing here changes a live system, so going back means Git and switches. **Try the switch first.** It needs no release.

| What went wrong | Do this | What you get |
| --- | --- | --- |
| A native answer is wrong or late | Set its stage to `off` or `shadow`. By itself it switches off after a wrong answer or three failures | The TypeScript answer, which runs next to it all the time |
| The service misbehaves | Stop its process | The product treats every other answer than 200 as "not available", and people go on by hand |
| A merged pull request is bad | `git revert -m 1 <merge commit>` on a new branch, with its own pull request | The state before it. Undo in the reverse of the order above |
| Several of a line are bad | Revert the last one first, then the one below it | The same |
| The pin was moved and something fails | Revert the one commit that changes `contracts/product-lock.json` | The old product contract. Both contracts were tested, so no data has to change |
| The store of requests is damaged | Keep the file, start the service with a new one, and compare with `service-replay --offline --file <path>` | No request runs twice. Open ones are answered `OUTCOME_UNKNOWN` until a person compared them |
| A package is suspect | Revert the commit that changed its lock file, then install with `--locked` or `npm ci` | The old packages, by digest |

Never use a forced push or a reset on main. Before a revert of a merge that others stand on, tell their owners: they have to revert the revert later, or Git will leave their lines out.

## Checks on GitHub

At 09:29 UTC 16 of the 97 open pull requests had a red check on their present head, all of them because of `cffi`. 6 still ran. **A waiting check is not a passed one.** Main is green. There were three causes:

- **`cffi`.** The Python job stops there on every branch that stands on [296](https://github.com/Scenographist/model/pull/296). Its tests pass before that. The owner declined it, see below.
- **Two steps for Rust,** the licences of packages and the second build. [260](https://github.com/Scenographist/model/pull/260) repairs both. A branch gets it with its next merge of [296](https://github.com/Scenographist/model/pull/296) or [297](https://github.com/Scenographist/model/pull/297). [353](https://github.com/Scenographist/model/pull/353) and [372](https://github.com/Scenographist/model/pull/372) still need that.
- **[372](https://github.com/Scenographist/model/pull/372) alone:** 28 Python tests, because the recorded answers of the planner are older than its change of the solver. Its session could not be reached from here.

The Python job will fail again on every branch above [296](https://github.com/Scenographist/model/pull/296), until `cffi` is gone or accepted. [406](https://github.com/Scenographist/model/pull/406) says so more exactly: 41 of the 97 branches need it, and 19 are green only because they don't have the check of licences yet.

The same commands ran here on the tree with all branches. That is evidence for the tree and not for each branch alone.

**The time limit.** The job Product tests took 11 to 15 minutes on single branches and 23 on the tree of [308](https://github.com/Scenographist/model/pull/308). Main still ends it at 20 minutes. [260](https://github.com/Scenographist/model/pull/260) gives it 40.

## Measured

[benchmark.md](https://github.com/Scenographist/model/blob/s06/bench-classes/docs/native-migration/benchmark.md) has every number, its limit and the runs. The same inputs ran twice on 27 December, before and after the last merges, with limits that were set before the first run. **Each verdict stayed the same.**

- **On 28 December** the same inputs ran a third time, with all newer branches. Every verdict stayed.
- **Better:** the search over declarations, 25 to 7.6 ms in the middle. TypeScript takes 2.7, so its limit is still missed. With [320](https://github.com/Scenographist/model/pull/320), which is not in the tested commit, mesh topology is 2.0 times as fast as TypeScript at 100,000 faces, up from 1.6. The limit is 3.
- **Slower:** everything else by 2 to 26%. Old and new code in turn took the same time, so this was the machine.
- **Met:** contacts between boxes, the layout solver, the planner without learning, attention and light on the CPU.
- **Not met, and switched off:** mesh topology, binary frames at 3 times JSON where the limit is 5, a gradient at 150 ms where the limit is 100, and the search over declarations.
- **Blocked:** real inference, embedding, a learned ranker, GPU and Blender.

Somebody else than the author has to repeat the runs.

## What is still missing in code

- [240](https://github.com/Scenographist/model/issues/240), [327](https://github.com/Scenographist/model/issues/327): a search that refuses unanswerable questions as well as it should. The best version refuses 32 of 100 answerable ones, where 20 are allowed, and stays off. A trained encoder is missing, and it needs a decision.
- [345](https://github.com/Scenographist/model/issues/345): the whole request with a learned order and with free text. Both parts have pull requests, [363](https://github.com/Scenographist/model/pull/363) and [365](https://github.com/Scenographist/model/pull/365), and are not connected. [408](https://github.com/Scenographist/model/pull/408) shows what has to come first: the product now reads written requests by itself, and on 54 of them the two readers understood 47 differently. None could go on without a person.
- **The product can lose an undo.** If it stops right after it has claimed the undo, the undo never happens, and every later one answers "already undone". [383](https://github.com/Scenographist/model/pull/383) found it, and it failed the same way twice here, at product `1aa05fee` and at its main `26f1d46e`. The product's pull request 1636 repairs it: 26 of 26 cases pass there.
- The rail of the product has no field for a whole scene and none for a refusal. That is a change of the product.

The 19 issues that the owner opened on 27 December all have a pull request now. Nobody but agents has reviewed them. [evaluation-matrix.md](evaluation-matrix.md) says what is measured and what that does not show.

[The completion matrix](https://github.com/Scenographist/model/blob/s06/stage-refresh/docs/completion-matrix.md) has the state of every open issue, and [the closure packets](https://github.com/Scenographist/model/blob/s06/stage-refresh/docs/closure-packets.md) the evidence.

## Decisions of the owner

1. **Who reviews.** A person who wrote none of it. On 26 December eight issues were closed on the owner's word that merged pull requests had been reviewed. Does that also hold for the other issues that are complete on main?
2. **The pin** ([214](https://github.com/Scenographist/model/issues/214), [61](https://github.com/Scenographist/model/issues/61)). At product main `5cdf6cce` 25 of 4,317 tests fail, all for known causes. None shows a defect of the model or the product. That product has the client of the model service, and the pin does not. For [61](https://github.com/Scenographist/model/issues/61) it gives no wrong verdict, and the pin still gives seven. Before the pin moves: the operation `calculate`, the payload of simulations, the checkpoint of an admission, four kinds of equipment, and the new spread of sound.
3. **The first model** ([42](https://github.com/Scenographist/model/issues/42), [13](https://github.com/Scenographist/model/issues/13), product issues 1183 and 1184). Which, on which machine, under which limits. Product issues 1238 and 1252 follow from it. [One page](https://github.com/Scenographist/model/blob/s06/stage-refresh/docs/pilot/owner-decisions.md) has a suggested answer for all four.
4. **The broker for Cloudflare** ([72](https://github.com/Scenographist/model/issues/72), [106](https://github.com/Scenographist/model/issues/106)). One process with a local file is decided. Open: machine, account, who pays and operates, copies, and how long records stay.
5. **Data.** The export from Drive ([4](https://github.com/Scenographist/model/issues/4), [218](https://github.com/Scenographist/model/issues/218)), an encoder with its licence ([229](https://github.com/Scenographist/model/issues/229)), and a signature for training ([243](https://github.com/Scenographist/model/issues/243)).
6. **People.** Labels ([95](https://github.com/Scenographist/model/issues/95), [108](https://github.com/Scenographist/model/issues/108)), the walkthrough ([105](https://github.com/Scenographist/model/issues/105)), sealed tasks ([7](https://github.com/Scenographist/model/issues/7)), designers ([291](https://github.com/Scenographist/model/issues/291)).
7. **Machines.** A Mac ([234](https://github.com/Scenographist/model/issues/234)), an NVIDIA card ([235](https://github.com/Scenographist/model/issues/235), [237](https://github.com/Scenographist/model/issues/237)), and more than one job at a time on GitHub ([220](https://github.com/Scenographist/model/issues/220)).
8. **Whether `native` becomes a required check.** Only after it has passed on GitHub.
9. **[73](https://github.com/Scenographist/model/issues/73), [213](https://github.com/Scenographist/model/issues/213), [217](https://github.com/Scenographist/model/issues/217) and [222](https://github.com/Scenographist/model/issues/222) are closed** without a review by a person on record. Accept that, or open them again.

10. **One of each pair** for [326](https://github.com/Scenographist/model/issues/326) and [341](https://github.com/Scenographist/model/issues/341), see [integration.md](integration.md). Decided on 28 December: [365](https://github.com/Scenographist/model/pull/365) for [340](https://github.com/Scenographist/model/issues/340), [364](https://github.com/Scenographist/model/pull/364) for [328](https://github.com/Scenographist/model/issues/328) and [359](https://github.com/Scenographist/model/pull/359) for [338](https://github.com/Scenographist/model/issues/338).
11. **`cffi` was declined** on 28 December, in both versions. The check stays red until something else checks the signature on a permission to train. [406](https://github.com/Scenographist/model/pull/406) has four ways. The cheapest is to do it in Node, which needs no package. Which one, is open.

`pathspec` (MPL-2.0) is accepted, for development only.

## The first real run

It can't start today. `first-run` answers `BLOCKED` for every plan, because the pinned product has no approval for a model, no key that may sign was reviewed, and this repository refuses every real file.

1. Merge up to [305](https://github.com/Scenographist/model/pull/305). Move the pin with decision 2.
2. The owner has a key reviewed that may sign, and names one model file, machine, purpose and end date.
3. Fill in the plan and keep it outside the repository. This command names what is open:

```bash
npm run --silent cli -- first-run --offline --plan ../first-run-plan.json
```

4. Rehearse its whole life without a model:

```bash
npm run --silent cli -- first-run --offline --fixture
```

5. A change with its own review has to open the refusal of real files, for this one plan. It does not exist yet, on purpose.
6. The owner approves in the product the exact document that step 3 prints. Printing it approves nothing.
7. Somebody who did not fetch the files compares their digests. The machine is cut from the network. The program starts on loopback with one slot.
8. Health check, then the three small cases, one at a time. Somebody who did not run it scores the answers.
9. Stop, remove, and let another person check that nothing is left. Afterwards it is switched off, unless the owner decides otherwise.

`docs/commissioning.md` has who decides and checks each step, and what to do for each kind of fault.
