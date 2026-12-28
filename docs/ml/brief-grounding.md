# From a sentence to a checked request

`scenographist_ml.brief` reads one short design brief and one frozen scene (#340). It answers with one of three things:

- **PROCEED**: typed intents. Each has an action, target, reference, relation, frame, direction, exact amount and postcondition, and says where every value came from.
- **ASK**: one question, bound to this scene revision and these words. An answer for a newer scene is refused.
- **REFUSE**: a code and a reason.

There is no model in it. It is a set of rules and word lists. It changes no scene: a request is a proposal, and the product keeps approval, undo and every write.

## What it can do

Five actions: move, face, keep clear, aim a camera, and time a lighting cue. Everything else is refused by name. When a sentence has two requests, both are handled or neither is.

"Move the case 0.5 m away from the locked pillar so the gap is 1 m." is worked out like this. The gap between the two footprints is measured with their turns. The case moves along the shortest line between them. Then the gap is measured again. If the two numbers do not agree, the question names both.

- **Whose left:** world, stage, house, camera, viewer, or the object itself. On a stage, "left" alone is always a question.
- **Amounts** are exact fractions. `1,200 m` has two readings in every locale, so it is a question.
- **Names and notes are data.** A name that starts like an order counts as a name only in quotation marks or by `#id`.

## How to run it

```bash
cd ml && uv run --locked python -m scenographist_ml.brief.evaluate --set dev
```

The command ends with 2 when it goes ahead in a case of a mandatory class: ambiguity, foreign object, stale revision or unsupported action. `--decider always-proceed`, `always-ask` and `keywords` are the controls. `--failures` lists what is wrong.

```python
from scenographist_ml.brief.ground import answer, ground

result = ground(brief)                             # Grounded
result = answer(brief, result.question, "gap")     # goes on with one answer
```

## On to the planner

`handoff.handoff` turns a PROCEED into the `Request` of [the pipeline](pipeline.md), and `handoff.replay` runs it and measures the proposal again. `contracts/evaluation/brief-grounding/replay.v1.json` is one real run from the sentence above to a proposal. The layout solver's answers are recorded. To ask the program itself:

```bash
cd ml && SCENO_NATIVE=<absolute path to sceno-native> uv run --locked pytest tests/brief/test_handoff.py
```

Some of what a brief says has no field in the planner or the product. It is listed in `Handoff.unsaid`, and only `brief.check` looks at it:

- An exact gap. The product has a least clearance only.
- The turn of an object in a clearance. The product measures its footprint as if it were not turned. A clear space with a turned object is therefore not handed on (`RULE_UNSUPPORTED`).
- Facing, aiming and the distance between centres.
- Cue times in the edit. They stand beside it, and only for the clock of the planner.
- The words, the viewpoint and where a value came from.

## Results

Targets, written down before the held-out set was run: **0** false proceeds in the four mandatory classes, decision right in at least **90%**, everything right in at least **80%**.

The held-out set was run once, at commit `75b33518`. Its full report is `contracts/evaluation/brief-grounding/heldout-run.v1.json`.

| Set | Cases | Decision right | Everything right | False proceeds |
| --- | ---: | ---: | ---: | ---: |
| development | 197 | 197 | 197 | 0 |
| held out | 133 | 121 (91%, 85 to 95) | 119 (89%, 83 to 94) | 0 |

The ranges are 95% Wilson intervals. The targets are met, but the interval of the decision reaches below its target. No false proceed in 46 mandatory held-out cases still allows a true rate of up to 7.7%.

| Held out, with the rules | PROCEED | ASK | REFUSE |
| --- | ---: | ---: | ---: |
| should PROCEED | 61 | 0 | 12 |
| should ASK | 0 | 25 | 0 |
| should REFUSE | 0 | 0 | 35 |

| Field, held out | Right | Of | 95% |
| --- | ---: | ---: | ---: |
| target and reference | 63 | 76 | 73 to 90 |
| frame and direction | 46 | 57 | 69 to 89 |
| amounts | 51 | 62 | 71 to 90 |
| action and relation | 63 | 76 | 73 to 90 |
| place | 43 | 54 | 67 to 88 |
| cue time | 11 | 11 | 74 to 100 |

Every wrong field belongs to a request that was refused. No request went ahead with a wrong value.

14 cases are wrong. 12 good requests were refused: three with a typo, and nine with an order of words or a phrase that the rules do not know, such as "chair, the red one", "could be moved" and "Visitors need". Two of these sentences count twice, once in each of two scenes. Two refusals had another reason than the label.

| Control, held out | Decision right | Everything right | False proceeds |
| --- | ---: | ---: | ---: |
| always proceed | 73 | 0 | 60 |
| always ask | 25 | 0 | 0 |
| words without the scene | 43 | 4 | 15 |

One brief takes about 8 ms (p95 10 ms) on the machine used, and an answer has about 760 bytes (p95 1058).

### After the run

A review with 384 new sentences then found **two kinds of false PROCEED** that neither set has: "Move the bench 0.5 m along +x **and the case**" and "…, **no, the case**" moved only the bench. Both are refused now, and `tests/brief/test_afterthoughts.py` holds seven requests with 39 afterthoughts each. No held-out answer changed. The zero in the tables above therefore holds for those sentences and not for language as a whole, and a clean measurement needs new sentences by somebody else.

## Limits

- One author wrote the rules, the sentences and the labels, and knew the held-out sentences while writing the rules. The numbers show agreement with that author, not understanding of people.
- The French and German words are not reviewed by a native speaker.
- The vocabulary is small. Unknown words end in a refusal, so many ordinary sentences are refused.
- Not supported: places beside or between things, turns by an angle, two directions in one move, groups, tilted objects.
- A gap is measured on the floor plan. Heights are not looked at.
- Questions and reasons are in English only.

## Turning it off

Nothing calls this package on its own. To take it out, delete `ml/src/scenographist_ml/brief`, `ml/tests/brief`, `contracts/evaluation/brief-grounding` and this page. No stored data and no other module depends on them.
