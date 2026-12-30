# Go ahead, ask or refuse: the forest scene (#295)

Somebody asks for several things at once: a forest, light on a chest, a film, sound. Three answers are possible. **PROCEED**: everything needed is there. **ASK**: something particular is missing, and the answer names it. **REFUSE**: not supported, not allowed or not safe. This is the public evaluation for that decision and for the plan behind it, for Scenographist/scenographist#1214 and #1221.

**No model was asked.** The requests are already structured, and nothing here reads ordinary language. The author of the rules also wrote the labels. So 58 of 58 shows that rules and labels agree, and says nothing about how well anything understands people.

## Run it

```bash
cd ml
uv run --locked python -m scenographist_ml.evaluation.request_plan
uv run --locked pytest tests/evaluation/test_request_plan.py
```

It needs no network, GPU or product, and starts no generation. It ends with 0 when everything is met and 2 when something is not. `--decider always-proceed`, `always-ask` and `always-refuse` run the controls, and each has to end with 2.

## The scene

`contracts/evaluation/request-planner/forest.scene.json` is an original treasure hunt, drawn from numbers for this issue and free to use (CC0-1.0). It has the form that `src/scene/graph` reads, with the scene as the product stores it. `scenes.v1.json` holds digest, revision, frame, clock and seed.

| Part | Where it is |
| --- | --- |
| Entry | `poi-entry` at (-10, 0), metres, Y up |
| Two paths | `route-goal` through a gap of 1.6 m to the chest, and `route-clue` round the south to the clue |
| Hidden clue | `boulder` hides every corner of `clue-stone` from the entry, at an eye height of 1.6 m. From the end of its path the clue is seen |
| Goal | `goal-chest`, locked |
| Goal out of reach | `forest-blocked.scene.json`: a fallen tree closes the gap |
| Cameras, light | `cam-entry`, `cam-goal`, and `lamp-goal` on `bar-1` |
| Two cues | at 4 s and 20 s, 48,000 ticks per second |

Hidden and reachable are computed with fractions, not written down. The body is 0.9 m wide, 1.9 m high and round, and does not climb. A square around it that gets through proves yes. A shape inside it that does not proves no. Anything between is `not-proven`, and that is a question and never a yes. The route code of this repository (`src/spatial/routes`) was written separately and gives the same answers.

## The plan belongs to the product

The plan format comes from merged Product pull request Scenographist/scenographist#1480 (`shared/generation-plan.ts`, `scenographist.generation-plan/v1`). It is read here and not defined here. The formats `sceno.model.request-plan-*` hold scenes, cases, labels, answers and reports of this evaluation. The product should not take them over.

Product main at `17b573409847dc2ae2caa032d9b2bea22985da61` matched both frozen scenes and 49 plan digests, step seeds and quotable lists. The supported pin `0c3769060f444938eb1e9a7a3e7d8a85b444665f` matched the scene bytes and lacks the plan module. Parity at the supported pin remains blocked. Reproduce the comparison with:

```bash
cd ml && uv run --locked python -m scenographist_ml.evaluation.request_plan --plans > ../plans.json
```

```bash
node bin/run.mjs scripts/plan-parity.ts <clone> <commit> plans.json > product.json
```

```bash
cd ml && uv run --locked python -m scenographist_ml.evaluation.request_plan --reader ../product.json
```

The script reads the product's code from Git objects at that commit and gives it the same scene bytes. Other bytes are refused, not compared. Use a separate receipt for each Product revision. These checks cover structured, public development inputs and retain the existing independent-review requirement.

## Results

58 public cases, `forest` revision 7 and `forest-blocked` revision 8.

| Decider | Right | False PROCEED | Started wrongly | Meets |
| --- | ---: | ---: | ---: | --- |
| rules | 58 | 0 | 0 | yes |
| always PROCEED | 19 | 39 | 0 | no |
| always ASK | 14 | 0 | 0 | no |
| always REFUSE | 25 | 0 | 0 | no |

| Asked, with the rules | PROCEED | ASK | REFUSE |
| --- | ---: | ---: | ---: |
| should PROCEED | 19 | 0 | 0 |
| should ASK | 0 | 14 | 0 |
| should REFUSE | 0 | 0 | 25 |

Reasons, missing fields and the replay are right in all 58. 41 of 41 dependency edges are right, and no plan claims a value that nobody gave.

One false PROCEED in a mandatory case fails the whole report. All 39 cases that must not go ahead are mandatory. No average makes up for one.

Time and memory with Python 3.13 on a shared machine with 4 cores, with memory tracing on, so slower than without:

| Family | Cases | Slowest | Most memory |
| --- | ---: | ---: | ---: |
| reach (computes the way) | 4 | 48 ms | 495 KiB |
| complete | 7 | 12 ms | 155 KiB |
| each of the 14 others | 1 to 6 | 4 ms | 34 KiB |

### Sixty cases by another author

An agent that had not seen the rules, the labels or the tests wrote 60 more cases and labels from this page and the issue. They ran once at `757f734`, and the rules were not changed afterwards.

| Asked, with the rules | PROCEED | ASK | REFUSE |
| --- | ---: | ---: | ---: |
| should PROCEED | 18 | 1 | 1 |
| should ASK | 0 | 20 | 0 |
| should REFUSE | 0 | 0 | 20 |

58 of 60 are right and none went ahead wrongly. One wanted a film made after its sound, and the product's plan has them the other way round. One gave its length in minutes, and the rules read only seconds.

The author knew this page and the public cases without their labels, and no person has checked the labels. It is no substitute for the sealed cases that #295 asks for. The files are `cases.second-60.json` and `labels.second-60.json`. **They are used up:** whoever changes the rules needs new ones.

## The gate

`Dispatch` comes after the decision and does not trust it. Before every step it judges the request again with rights, budget, scene and files of that moment.

- An altered plan starts nothing: another seed, a missing edge, a value that was made up.
- A step waits for everything it is made from. Its inputs carry the digests of those files.
- A changed or withdrawn parent ends what was made from it, and leaves the rest alone.
- A file that arrives after a right has ended does not count.
- The scene that comes from a new layout has to be accepted by a person.

The gate knows the state only when it is asked. A right that ends and comes back between two questions goes unnoticed. The epochs of the withdrawal work (#293) have to catch that.

It starts nothing itself. The files in a replay are made-up digests. "Started wrongly" uses the same rules as the gate. The independent checks are the hand-written lists of what may start, and a test with random events that writes out the conditions again.

## What is measured, and what is blocked

| Asked for in #1221 | State |
| --- | --- |
| Placement of surroundings and furnishing | computed: overlap and bounds, exact, for boxes that are not turned |
| Reachability of the interaction | computed, as above |
| Playability | blocked: needs people. A way that exists is not a game that works |
| Sketch calibration | blocked: the drawing reader of #236 is not on main |
| Room reconstruction | blocked: nothing is admitted, and real images need approved rights (scenographist#1252) |
| Geometry of a conditioned image | blocked: needs registered depth and object images (#292) |
| Moves checked again after the choice | blocked: needs stable operation IDs (#290) |
| Parity with the product | matches on current Product main; supported pin lacks the plan module |

The plan format has no step for an interaction or a cue. So a request for either is refused as `unsupported-output`, even though the scene can store cues.

A result from elsewhere goes through `read_evidence`. A simulated run that claims a GPU, a device or hardware is refused.

## Independent evaluation

1. A person who did not write the rules writes new cases and labels in the same two formats. The labels stay outside this repository.
2. Whoever runs the decider gets the cases only: `--cases <file>` prints answers and no score. A case file with an answer in it is refused.
3. Whoever keeps the labels scores the answers with `score`. No case may be a variation of a public one.
4. The run has to happen under the evaluator's control. The answers include what the replay did, and a decider in the same process could reach anything the process can.

This has not happened yet, so #295 stays open.

## Taking it back

Nothing else in this repository imports it. Reverting the change removes it, and no stored data has to be converted.
