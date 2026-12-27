# Handoff of the native programme, 27 December 2026

**Five native pull requests are on main. Nothing is deployed or trained.** The specialised model exists as code and rehearsals. No model with weights has run, and no GPU was there. On the tree with all branches every check passes: 3,705 tests in TypeScript, 4,218 with the product, 930 in Rust and 1,154 in Python. Nothing of that is a result about a model.

| What | Exactly |
| --- | --- |
| Main | `ec6d097ebdfe9f7e7e487245bd21e62c5c57e15f` |
| All branches together | [296](https://github.com/Scenographist/model/pull/296), `50ec0d80` |
| The tested commit, with the one protocol, the service and the benchmark on top | [308](https://github.com/Scenographist/model/pull/308), `e9f10e0bf996b4b1892b76d16c55d19232e4f62b`. Tree `4df913cd`, tested at `678073b2` |
| Product, pinned and tested | `0c3769060f444938eb1e9a7a3e7d8a85b444665f` |
| Product main, compared | `f1f05eeeefe6e62fdb201136a8da9a8713a181af`, of 20:08 UTC |

## Merged on 27 December

The owner merged [251](https://github.com/Scenographist/model/pull/251), [253](https://github.com/Scenographist/model/pull/253), [254](https://github.com/Scenographist/model/pull/254), [261](https://github.com/Scenographist/model/pull/261), [282](https://github.com/Scenographist/model/pull/282) into main between 17:48 and 17:56 UTC. [279](https://github.com/Scenographist/model/pull/279) went into `s06/native-protocol` after that branch was already on main, so **its work is not on main.** [346](https://github.com/Scenographist/model/pull/346) brings it there. Issues [213](https://github.com/Scenographist/model/issues/213), [217](https://github.com/Scenographist/model/issues/217) and [222](https://github.com/Scenographist/model/issues/222) closed by themselves, without a review by a person on record.

## What contains what

An arrow means that the right one holds every commit of the left one.

```mermaid
flowchart LR
  255 --> 263 --> 278 --> 284 --> 286 --> 298 --> 299 --> 302 --> 304 --> 309 --> 310 --> 316 --> 317 --> 323
  250 --> 258 --> 264 --> 268 --> 280 --> 281 --> 305
  255 --> 346
  335 --> 343
  271 --> 272 --> 273 --> 274 --> 275 --> 300
  273 --> 318
  271 --> 276
  256 --> 270 --> 285
  283 --> 285
  271 --> 347
  323 & 305 & 346 & 343 & 347 & 300 & 318 & 276 & 285 --> 296
  alone["210 212 252 257 259 260 266 267 306 313 314 315 322"] --> 296
  296 --> 297 --> 301 --> 308
  301 --> 312 --> 321
  308 --> 319
  308 --> 320
  314 --> 319
  319 & 347 --> 348
```

[312](https://github.com/Scenographist/model/pull/312), [319](https://github.com/Scenographist/model/pull/319), [320](https://github.com/Scenographist/model/pull/320) and [321](https://github.com/Scenographist/model/pull/321) were tested together on top of [308](https://github.com/Scenographist/model/pull/308), see [integration.md](integration.md). [324](https://github.com/Scenographist/model/pull/324) is an integration branch like [296](https://github.com/Scenographist/model/pull/296): never merge it.

## Order to review and merge

One line after the other. Within a line, from left to right. **[296](https://github.com/Scenographist/model/pull/296) is never merged.** It only shows how the conflicts are solved.

| | Pull requests |
| --- | --- |
| First. Any order | [260](https://github.com/Scenographist/model/pull/260), [259](https://github.com/Scenographist/model/pull/259), [210](https://github.com/Scenographist/model/pull/210), [212](https://github.com/Scenographist/model/pull/212), [322](https://github.com/Scenographist/model/pull/322), [306](https://github.com/Scenographist/model/pull/306) |
| Rust geometry, one after the other | [255](https://github.com/Scenographist/model/pull/255), [263](https://github.com/Scenographist/model/pull/263), [278](https://github.com/Scenographist/model/pull/278), [284](https://github.com/Scenographist/model/pull/284), [286](https://github.com/Scenographist/model/pull/286), [298](https://github.com/Scenographist/model/pull/298), [299](https://github.com/Scenographist/model/pull/299), [302](https://github.com/Scenographist/model/pull/302), [304](https://github.com/Scenographist/model/pull/304), [309](https://github.com/Scenographist/model/pull/309), [310](https://github.com/Scenographist/model/pull/310), [316](https://github.com/Scenographist/model/pull/316), [317](https://github.com/Scenographist/model/pull/317), [323](https://github.com/Scenographist/model/pull/323) |
| Service. [346](https://github.com/Scenographist/model/pull/346) after [255](https://github.com/Scenographist/model/pull/255) | [314](https://github.com/Scenographist/model/pull/314), [346](https://github.com/Scenographist/model/pull/346) |
| Model runtimes, one after the other | [250](https://github.com/Scenographist/model/pull/250), [258](https://github.com/Scenographist/model/pull/258), [264](https://github.com/Scenographist/model/pull/264), [268](https://github.com/Scenographist/model/pull/268), [280](https://github.com/Scenographist/model/pull/280), [281](https://github.com/Scenographist/model/pull/281), [305](https://github.com/Scenographist/model/pull/305) |
| GPU, simulation and pictures | [252](https://github.com/Scenographist/model/pull/252), [257](https://github.com/Scenographist/model/pull/257), [266](https://github.com/Scenographist/model/pull/266), [267](https://github.com/Scenographist/model/pull/267), [313](https://github.com/Scenographist/model/pull/313) |
| Python | [271](https://github.com/Scenographist/model/pull/271), [272](https://github.com/Scenographist/model/pull/272), [273](https://github.com/Scenographist/model/pull/273), [274](https://github.com/Scenographist/model/pull/274), [275](https://github.com/Scenographist/model/pull/275), [300](https://github.com/Scenographist/model/pull/300), [276](https://github.com/Scenographist/model/pull/276), [318](https://github.com/Scenographist/model/pull/318), [315](https://github.com/Scenographist/model/pull/315), [347](https://github.com/Scenographist/model/pull/347), [335](https://github.com/Scenographist/model/pull/335), [343](https://github.com/Scenographist/model/pull/343) |
| Search and agents | [256](https://github.com/Scenographist/model/pull/256), [270](https://github.com/Scenographist/model/pull/270), [283](https://github.com/Scenographist/model/pull/283), [285](https://github.com/Scenographist/model/pull/285) |
| On top of all | [297](https://github.com/Scenographist/model/pull/297), [301](https://github.com/Scenographist/model/pull/301), [308](https://github.com/Scenographist/model/pull/308), [312](https://github.com/Scenographist/model/pull/312), [321](https://github.com/Scenographist/model/pull/321), [320](https://github.com/Scenographist/model/pull/320), [319](https://github.com/Scenographist/model/pull/319), [348](https://github.com/Scenographist/model/pull/348), [311](https://github.com/Scenographist/model/pull/311) |

- **Merge [260](https://github.com/Scenographist/model/pull/260) before all others.** The job Product tests takes 18 to 19 minutes on GitHub, and main ends it at 20. One run was cancelled that way without a failed test. [260](https://github.com/Scenographist/model/pull/260) gives it 40. A branch that still has the old file gets the new limit with a merge of main.
- **A stacked pull request points at the branch below it.** Before that one is merged, set its base to main. Then GitHub shows its own changes only.
- **Six branches conflict with main or with each other**, all in lists or records. [integration.md](integration.md) names each and how it is solved.
- **Four repairs belong to no branch below [297](https://github.com/Scenographist/model/pull/297).** They are on [296](https://github.com/Scenographist/model/pull/296): the words of [283](https://github.com/Scenographist/model/pull/283) for four questions of [299](https://github.com/Scenographist/model/pull/299) and [317](https://github.com/Scenographist/model/pull/317), the folder `src/storage` of [314](https://github.com/Scenographist/model/pull/314) in the module map, and the options that [314](https://github.com/Scenographist/model/pull/314) and [346](https://github.com/Scenographist/model/pull/346) both give the service. The fourth is `contracts/ml/planner/solver-answers.v1.json` with its `proposal-case.v1.json`: the solver of [302](https://github.com/Scenographist/model/pull/302) and later writes one more field than the answers that the Python line recorded. Take each along with the second of its two pull requests.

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

At 20:50 UTC every check has passed on the present head of 23 of the 61 open pull requests: [212](https://github.com/Scenographist/model/pull/212), [252](https://github.com/Scenographist/model/pull/252), [255](https://github.com/Scenographist/model/pull/255), [263](https://github.com/Scenographist/model/pull/263), [266](https://github.com/Scenographist/model/pull/266), [271](https://github.com/Scenographist/model/pull/271), [276](https://github.com/Scenographist/model/pull/276), [278](https://github.com/Scenographist/model/pull/278), [284](https://github.com/Scenographist/model/pull/284), [286](https://github.com/Scenographist/model/pull/286), [298](https://github.com/Scenographist/model/pull/298), [299](https://github.com/Scenographist/model/pull/299), [302](https://github.com/Scenographist/model/pull/302), [304](https://github.com/Scenographist/model/pull/304), [306](https://github.com/Scenographist/model/pull/306), [309](https://github.com/Scenographist/model/pull/309), [310](https://github.com/Scenographist/model/pull/310), [313](https://github.com/Scenographist/model/pull/313), [314](https://github.com/Scenographist/model/pull/314), [315](https://github.com/Scenographist/model/pull/315), [316](https://github.com/Scenographist/model/pull/316), [317](https://github.com/Scenographist/model/pull/317), [323](https://github.com/Scenographist/model/pull/323). **None of the others has a failure, but all of them still wait or run,** and so does the check of main at `ec6d097e`. A waiting check is not a passed one.

The same commands ran here, on the tree with all branches. That is evidence for the tree and not for each branch alone.

The check `native` of [260](https://github.com/Scenographist/model/pull/260) failed at `d5b35b3e`. All other jobs of that run were cancelled, because a newer commit had replaced it.

## Measured

[benchmark.md](https://github.com/Scenographist/model/blob/s06/bench-classes/docs/native-migration/benchmark.md) has every number, its limit and the runs. The same inputs ran twice today, before and after the last merges, with limits that were set before the first run. **Each verdict stayed the same.**

- **Better:** the search over declarations, 25 to 7.6 ms in the middle. TypeScript takes 2.7, so its limit is still missed. With [320](https://github.com/Scenographist/model/pull/320), which is not in the tested commit, mesh topology is 2.0 times as fast as TypeScript at 100,000 faces, up from 1.6. The limit is 3.
- **Slower:** everything else by 2 to 26%. Old and new code in turn took the same time, so this was the machine.
- **Met:** contacts between boxes, the layout solver, the planner without learning, attention and light on the CPU.
- **Not met, and switched off:** mesh topology, binary frames at 3 times JSON where the limit is 5, a gradient at 150 ms where the limit is 100, and the search over declarations.
- **Blocked:** real inference, embedding, a learned ranker, GPU and Blender.

Somebody else than the author has to repeat the runs.

## What is still missing in code

One thing: [240](https://github.com/Scenographist/model/issues/240), a search that refuses unanswerable questions as well as the present one. The present new version misses its limit and is switched off.

The seven parts that had no code this morning have a pull request now: [289](https://github.com/Scenographist/model/issues/289) in [314](https://github.com/Scenographist/model/pull/314), [290](https://github.com/Scenographist/model/issues/290) in [312](https://github.com/Scenographist/model/pull/312) and [301](https://github.com/Scenographist/model/pull/301), [291](https://github.com/Scenographist/model/issues/291) in [318](https://github.com/Scenographist/model/pull/318), [292](https://github.com/Scenographist/model/issues/292) in [313](https://github.com/Scenographist/model/pull/313), [293](https://github.com/Scenographist/model/issues/293) in [285](https://github.com/Scenographist/model/pull/285), [294](https://github.com/Scenographist/model/issues/294) in [319](https://github.com/Scenographist/model/pull/319) and [295](https://github.com/Scenographist/model/issues/295) in [315](https://github.com/Scenographist/model/pull/315). Nobody has reviewed them.

The owner opened 19 more issues in the evening, between 325 and 345. Of these [325](https://github.com/Scenographist/model/issues/325), [336](https://github.com/Scenographist/model/issues/336), [344](https://github.com/Scenographist/model/issues/344) and [345](https://github.com/Scenographist/model/issues/345) have a pull request, and nobody is assigned to 326 to 334.

[The completion matrix](https://github.com/Scenographist/model/blob/s06/stage-refresh/docs/completion-matrix.md) has the state of every open issue, and [the closure packets](https://github.com/Scenographist/model/blob/s06/stage-refresh/docs/closure-packets.md) the evidence.

## Decisions of the owner

1. **Who reviews.** A person who wrote none of it. On 26 December eight issues were closed on the owner's word that merged pull requests had been reviewed. Does that also hold for the other issues that are complete on main?
2. **The pin** ([214](https://github.com/Scenographist/model/issues/214), [61](https://github.com/Scenographist/model/issues/61)). At product main `f1f05eee` 27 of 4,250 tests fail: 24 for causes that were known, one stored commit, one loader of a test that is repaired since, and one real change: sound from the side is spread by angle now. None shows a defect of the product. For [61](https://github.com/Scenographist/model/issues/61) the version `5fd3f6a5` gives no wrong verdict, and the pin still gives seven. Before the pin moves: the operation `calculate`, the payload of simulations, the checkpoint of an admission, four kinds of equipment, and the new spread of sound.
3. **The first model** ([42](https://github.com/Scenographist/model/issues/42), [13](https://github.com/Scenographist/model/issues/13), product issues 1183 and 1184). Which, on which machine, under which limits. Product issues 1238 and 1252 follow from it. [One page](https://github.com/Scenographist/model/blob/s06/stage-refresh/docs/pilot/owner-decisions.md) has a suggested answer for all four.
4. **The broker for Cloudflare** ([72](https://github.com/Scenographist/model/issues/72), [106](https://github.com/Scenographist/model/issues/106)). One process with a local file is decided. Open: machine, account, who pays and operates, copies, and how long records stay.
5. **Data.** The export from Drive ([4](https://github.com/Scenographist/model/issues/4), [218](https://github.com/Scenographist/model/issues/218)), an encoder with its licence ([229](https://github.com/Scenographist/model/issues/229)), and a signature for training ([243](https://github.com/Scenographist/model/issues/243)).
6. **People.** Labels ([95](https://github.com/Scenographist/model/issues/95), [108](https://github.com/Scenographist/model/issues/108)), the walkthrough ([105](https://github.com/Scenographist/model/issues/105)), sealed tasks ([7](https://github.com/Scenographist/model/issues/7)), designers ([291](https://github.com/Scenographist/model/issues/291)).
7. **Machines.** A Mac ([234](https://github.com/Scenographist/model/issues/234)), an NVIDIA card ([235](https://github.com/Scenographist/model/issues/235), [237](https://github.com/Scenographist/model/issues/237)), and more than one job at a time on GitHub ([220](https://github.com/Scenographist/model/issues/220)).
8. **Whether `native` becomes a required check.** Only after it has passed on GitHub.
9. **[73](https://github.com/Scenographist/model/issues/73), [213](https://github.com/Scenographist/model/issues/213), [217](https://github.com/Scenographist/model/issues/217) and [222](https://github.com/Scenographist/model/issues/222) are closed** without a review by a person on record. Accept that, or open them again.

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
