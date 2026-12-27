# Handoff of the native programme, 27 December 2026

**Nothing is merged, deployed or trained.** The specialised model exists as code and rehearsals. No model with weights has run, and no GPU was there. On the tree with all branches every check passes: 3,608 tests in TypeScript, 4,113 with the product, 890 in Rust and about 770 in Python. Nothing of that is a result about a model.

| What | Exactly |
| --- | --- |
| Main | `42bf2e533b61aeea62765c919a43f06a724b6461` |
| All branches together | [296](https://github.com/Scenographist/model/pull/296), `c84bad42f01cf98b4c18617dd1f3458592fd6638` |
| The tested commit, with the one protocol, the service and the benchmark on top | [308](https://github.com/Scenographist/model/pull/308), `d50a2cfa13202f83f7cbbd2ef152cea8ea97410a` |
| Product, pinned and tested | `0c3769060f444938eb1e9a7a3e7d8a85b444665f` |
| Product main, compared | `fe546ba4c7b54997eaa2a36fd10c1221aa62cb59` |

## Order to merge

One line after the other. Within a line, from left to right. [296](https://github.com/Scenographist/model/pull/296) is never merged.

| | Pull requests |
| --- | --- |
| First. Any order | [249](https://github.com/Scenographist/model/pull/249), [253](https://github.com/Scenographist/model/pull/253), [261](https://github.com/Scenographist/model/pull/261), [260](https://github.com/Scenographist/model/pull/260), [210](https://github.com/Scenographist/model/pull/210), [202](https://github.com/Scenographist/model/pull/202), [212](https://github.com/Scenographist/model/pull/212), [307](https://github.com/Scenographist/model/pull/307), [306](https://github.com/Scenographist/model/pull/306), [303](https://github.com/Scenographist/model/pull/303), [259](https://github.com/Scenographist/model/pull/259) |
| Rust geometry, one after the other | [254](https://github.com/Scenographist/model/pull/254), [255](https://github.com/Scenographist/model/pull/255), [263](https://github.com/Scenographist/model/pull/263), [278](https://github.com/Scenographist/model/pull/278), [284](https://github.com/Scenographist/model/pull/284), [286](https://github.com/Scenographist/model/pull/286), [298](https://github.com/Scenographist/model/pull/298), [299](https://github.com/Scenographist/model/pull/299), [302](https://github.com/Scenographist/model/pull/302), [304](https://github.com/Scenographist/model/pull/304), [309](https://github.com/Scenographist/model/pull/309), [310](https://github.com/Scenographist/model/pull/310) |
| Protocol and service | [262](https://github.com/Scenographist/model/pull/262), [269](https://github.com/Scenographist/model/pull/269), [279](https://github.com/Scenographist/model/pull/279) |
| Model runtimes, one after the other | [250](https://github.com/Scenographist/model/pull/250), [258](https://github.com/Scenographist/model/pull/258), [264](https://github.com/Scenographist/model/pull/264), [268](https://github.com/Scenographist/model/pull/268), [280](https://github.com/Scenographist/model/pull/280), [281](https://github.com/Scenographist/model/pull/281), [305](https://github.com/Scenographist/model/pull/305) |
| GPU, simulation and pictures | [251](https://github.com/Scenographist/model/pull/251), [252](https://github.com/Scenographist/model/pull/252), [257](https://github.com/Scenographist/model/pull/257), [266](https://github.com/Scenographist/model/pull/266), [267](https://github.com/Scenographist/model/pull/267), [282](https://github.com/Scenographist/model/pull/282) |
| Python | [271](https://github.com/Scenographist/model/pull/271), [272](https://github.com/Scenographist/model/pull/272), [273](https://github.com/Scenographist/model/pull/273), [274](https://github.com/Scenographist/model/pull/274), [275](https://github.com/Scenographist/model/pull/275), [300](https://github.com/Scenographist/model/pull/300), [276](https://github.com/Scenographist/model/pull/276) |
| Search and agents | [265](https://github.com/Scenographist/model/pull/265), [256](https://github.com/Scenographist/model/pull/256), [270](https://github.com/Scenographist/model/pull/270), [277](https://github.com/Scenographist/model/pull/277), [283](https://github.com/Scenographist/model/pull/283), [285](https://github.com/Scenographist/model/pull/285) |
| On top of all | [297](https://github.com/Scenographist/model/pull/297), [301](https://github.com/Scenographist/model/pull/301), [308](https://github.com/Scenographist/model/pull/308), [311](https://github.com/Scenographist/model/pull/311) |

- **[249](https://github.com/Scenographist/model/pull/249) comes first.** It repairs the one test that fails on main. Without it the check Product tests is red on every branch that does not hold it.
- **A stacked pull request points at the branch below it.** Before that one is merged, set its base to main. Then GitHub shows its own changes only.
- **Eight pull requests conflict**, all of them in lists or records. [integration.md](integration.md) names each and how it is solved.
- **One repair belongs to no branch.** [299](https://github.com/Scenographist/model/pull/299) adds two questions about a scene, and [283](https://github.com/Scenographist/model/pull/283) has no words for them in `src/scene/context/native.ts`. The change is on [296](https://github.com/Scenographist/model/pull/296). It comes with [297](https://github.com/Scenographist/model/pull/297) at the latest. Better take it along with the second of the two, or the check of types fails in between.
- [261](https://github.com/Scenographist/model/pull/261) stands before [262](https://github.com/Scenographist/model/pull/262), although GitHub does not show it.

## Checks on GitHub

GitHub starts about one job at a time for all branches. Of the last 100 runs at 13:34 UTC, 51 were cancelled, because a newer commit replaced them, and 49 waited. So the checks for Rust and Python have never finished there. The same commands ran here on the merged tree.

The newest runs that failed are of 27 December, 10:10 and 10:13. Both failed on the one test that [249](https://github.com/Scenographist/model/pull/249) repairs, and nothing else. The check `native` of [260](https://github.com/Scenographist/model/pull/260) also failed once, on a run that a newer commit had stopped. It crashed without saying why; now it names the missing reports.

## Measured

[benchmark.md](https://github.com/Scenographist/model/blob/s06/bench-classes/docs/native-migration/benchmark.md) has every number, its limit and the runs. In short, against limits that were set before:

- **Faster and right:** contacts between boxes 3.3 times as fast as TypeScript, the layout solver 8.7 ms, the planner 88 ms (p95).
- **Not reached:** mesh topology 1.6 times instead of 3, binary frames 3.3 times JSON instead of 5, a gradient 138 ms instead of 100, search over declarations 36 ms where TypeScript takes 2.5. These stay switched off.
- **Blocked:** real inference, embedding, a learned ranker, GPU and Blender.

Somebody else than the author has to repeat the runs.

## What is still missing in code

| Issue | What |
| --- | --- |
| [289](https://github.com/Scenographist/model/issues/289) | Requests and cancelled requests that survive a restart |
| [290](https://github.com/Scenographist/model/issues/290) | From the solver through the ranking to a preview in the product |
| [292](https://github.com/Scenographist/model/issues/292) | Images with exact depth, normals and ids |
| [293](https://github.com/Scenographist/model/issues/293) | One record of a withdrawal through search, plan and memory |
| [294](https://github.com/Scenographist/model/issues/294) | A part that was switched off by a fault stays off after a restart |
| [295](https://github.com/Scenographist/model/issues/295) | Requests with several steps |
| [291](https://github.com/Scenographist/model/issues/291) | Preferences of designers. It also needs people |
| [240](https://github.com/Scenographist/model/issues/240) | A search that refuses unanswerable questions as well as the present one |

[The completion matrix](https://github.com/Scenographist/model/blob/s06/stage-refresh/docs/completion-matrix.md) has the state of all 105 open issues, and [the closure packets](https://github.com/Scenographist/model/blob/s06/stage-refresh/docs/closure-packets.md) the evidence.

## Decisions of the owner

1. **Who reviews.** A person who wrote none of it. On 26 December eight issues were closed on the owner's word that merged pull requests had been reviewed. Does that also hold for the other issues that are complete on main?
2. **The pin** ([214](https://github.com/Scenographist/model/issues/214), [61](https://github.com/Scenographist/model/issues/61)). At product main 23 of 3,597 tests fail, and none shows a defect of the product. Before the pin moves: the operation `calculate`, the payload of simulations, the checkpoint of an admission, and four kinds of equipment.
3. **The first model** ([42](https://github.com/Scenographist/model/issues/42), [13](https://github.com/Scenographist/model/issues/13), product issues 1183 and 1184). Which, on which machine, under which limits.
4. **The broker for Cloudflare** ([72](https://github.com/Scenographist/model/issues/72), [106](https://github.com/Scenographist/model/issues/106)). One process with a local file is decided. Open: machine, account, who pays and operates, copies, and how long records stay.
5. **Data.** The export from Drive ([4](https://github.com/Scenographist/model/issues/4), [218](https://github.com/Scenographist/model/issues/218)), an encoder with its licence ([229](https://github.com/Scenographist/model/issues/229)), and a signature for training ([243](https://github.com/Scenographist/model/issues/243)).
6. **People.** Labels ([95](https://github.com/Scenographist/model/issues/95), [108](https://github.com/Scenographist/model/issues/108)), the walkthrough ([105](https://github.com/Scenographist/model/issues/105)), sealed tasks ([7](https://github.com/Scenographist/model/issues/7)), designers ([291](https://github.com/Scenographist/model/issues/291)).
7. **Machines.** A Mac ([234](https://github.com/Scenographist/model/issues/234)), an NVIDIA card ([235](https://github.com/Scenographist/model/issues/235), [237](https://github.com/Scenographist/model/issues/237)), and more than one job at a time on GitHub ([220](https://github.com/Scenographist/model/issues/220)).
8. **Whether `native` becomes a required check.** Only after it has passed on GitHub.
9. **[73](https://github.com/Scenographist/model/issues/73) is closed** with reviews by agents only. Accept that, or open it again.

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
