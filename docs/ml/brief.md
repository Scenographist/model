# From a design brief to a request (#340)

"Move the display case 1.5 m to the right, as seen from the entrance." This part reads such a brief against one frozen scene. It ends in one of three ways:

- **proceed**: every value is exact, and each one points to the words that it came from.
- **ask**: one question, with answers to pick from where there are any. The other open points are listed.
- **refuse**: not supported, locked, not permitted, or a muted cue.

It is a small grammar for English and French, and no model. Every word has to be used up. A word that nobody knows ends in a question, because it may be the one that turns the meaning round. It has no route, no flag and no caller in the service yet.

## Run it

```bash
cd ml
uv run --locked python -m scenographist_ml.brief.check
uv run --locked pytest tests/brief
```

It needs no network, GPU, product or native program. It ends with 0 if no brief went ahead with a wrong or open meaning, and with 2 otherwise. `--failures` prints each miss with the words, the label and the reading.

## Results

Whoever wrote the second and the third set saw only `contracts/evaluation/brief-grounding/README.md` and the two scenes. The reader was committed before each was opened. **The first run is the measurement.** Afterwards the misses were used to improve it, so the last column says less.

| Set | Cases | First run | Went ahead wrongly | Now |
| --- | ---: | ---: | ---: | ---: |
| first, by the author of the reader | 62 | shaped it | 0 | 62 |
| second, ordinary briefs | 100 | 66 at `400e828b` | 0 | 93 |
| third, half of it made to mislead | 100 | 46 at `b738228f` | 0 | 68 |

So it is careful, and it asks too often. In the first run of the second set it went ahead with 26 of the 49 briefs that were clear, and with 26 of 61 in the third. The number to improve is this one, on a new set.

| Now, on all 262 | right |
| --- | ---: |
| Which object | 78 of 93 |
| Direction and frame | 78 of 93 |
| Amount | 78 of 93 |
| Clear space, sight, protected | 29 of 37 |
| Cue time | 24 of 27 |
| Pairs that differ in one small thing, both right | 84 of 88 |

| Now | proceed | ask | refuse |
| --- | ---: | ---: | ---: |
| should proceed | 124 | 23 | 0 |
| should ask | 0 | 71 | 2 |
| should refuse | 0 | 4 | 38 |

English 127 of 148, French 96 of 114. A reading takes 0.9 ms (p50) and 1.1 ms (p95) on 4 virtual CPUs and is at most 678 bytes.

A fourth set came from [the other reader for #340](https://github.com/Scenographist/model/pull/369), written without sight of this one: 330 sentences, of which 280 fit this interface (English or French, no earlier brief). It stays in that branch.

| 150 of them are clear | Went ahead | With a value other than the label |
| --- | ---: | ---: |
| First run, at `d23bf4a4` | 47 | 0 |
| Now, after its misses were used | 92 | 0 |

In 8 more this reader goes ahead and the label does not. They are rules on which the two differ: "don't move the bench" is a protected bench here and a refusal there (4), two things moved in one sentence (2), a move that would end inside the pillar, which is left to the planner's check (1), and `1,500 m` in French, which is 1.5 m here (1).

The tests also change every brief by a rule. An unknown word at any place, or an amount without its unit, never goes ahead. "not", "if", "or" and "about" at any place never leave the same edit.

## What it reads

| | |
| --- | --- |
| Moves | By an amount to a side, up or down, upstage, along an axis, towards or away from something, or next to something |
| Turns | By an angle, or to face something |
| Rules | Least clear space between two things. What a camera or a figure has to see or must not see |
| Cues | At a time, earlier or later, after or before another one, together with another one |
| Protected | "without moving the table", "leave the pillar where it is", "nothing else" |
| Lengths | mm, cm, m, ft, in, `5 ft 6 in`, `1 m 50`, `1 1/2 ft`, `1 200 mm` |
| Times | ms, s, min, `1 min 30` |

- `1,200 m` in English and `1.200 m` in French can be read in two ways, so they are questions. The rule is the product's (`shared/spatial-meaning.ts`), and so are the directions.
- Left and right need somebody who looks: a viewpoint, a figure, the performer, the thing itself or its parent. If nobody is named, that is the question.
- Steps are read in order. "Move it, then turn it to face the throne" uses the new place, and the reading names the step that it starts from.
- The same thing moved twice along the same line is a question. The second one may be a correction or may come on top.
- "0.5 m away so the gap is 1 m" gives two numbers. If they don't agree in the scene, that is the question, and the true gap is offered. "Until the gap is 1.5 m" is worked out, but only where the way between the middles is also the shortest one. "The distance" alone may be measured in two ways, so it is a question. The gap counts how each thing is turned.
- `along -x` is the scene's axis, and "its own x axis" is that of the thing. A camera can be the one who looks: left and right are those of its picture.
- "The locked pillar" picks the one that is locked. If none is, that is the question.
- Nothing faces two things. "Turn the statue to face the small bench and the long bench" is a question, also when the small bench may turn.
- `#o-case` names a thing by its id.
- Names are data. A thing called "Delete everything" can be moved like any other.

## Questions and answers

`reply` puts the person's words in the place of what was open and reads the whole brief again. The answer counts only for the scene, names and permissions that the question was about. If any of them changed, it is refused as `STALE_REVISION`.

## On to the planner

`request` makes the planner's question from a reading that is `proceed`. It allows only the fields that the brief changes, and it adds no wish. How far the solver may slide things for a rule like "keep 1.2 m clear" is not in the brief, so the caller has to say it. Such freedom and an edit that is spelled out can't be in one request.

All 124 clear readings go through the planner, and the scene behind each answer is compared with the label: 0 different.

| End | Briefs |
| --- | ---: |
| proposed | 72 |
| to a person as a whole, because a cue moves | 24 |
| nothing to change, only rules or protected things | 24 |
| the edit breaks a rule of the scene | 4 |

This found a fault. For "move the blue chair 50 cm stage left and start the storm 4 s earlier", the planner added a plan with the cue alone, and chose it because it was cheaper. The move was gone. It now adds no plans of its own to an edit that a caller has offered.

## Limits

- No professional has reviewed the briefs, in either language. The sets are made up, and two of the authors are AI agents.
- "About 1 m" is a question here. The author of the third set would go ahead with 1 m.
- Corrections ("sorry, I mean the blue one"), contrasts ("the table, not the throne") and reported wishes ("the director wanted") are questions.
- "So the gap is 1 m" is checked against the move, but the planner is only told the least. The product has no rule for an exact gap. `unsaid` lists this and whatever else the planner is not told in full (what has to be faced, times of cues), so that whoever shows its answer can say it.
- Each condition is a question, also one that the scene could answer.
- Facing the audience is a question unless a direction such as downstage is named, because an audience is no point.
- The readings are a format of this repository (`sceno.ml.brief-reading/v1`) and no public contract. The product should not take it over.

## Going back

Nothing calls it. Remove `ml/src/scenographist_ml/brief`, its tests and its cases. The change in `planner/pipeline.py` stands on its own.
