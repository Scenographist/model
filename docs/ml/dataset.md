# The scene and cue data set

838 made-up tasks for ranking edits to a scene. Each has a frozen scene with its revision, a brief, hard rules, wishes, cues and the edits to choose from. A second file holds the labels. Everything comes from a seed: no private material, no research and no person's opinion is in it.

```bash
cd ml && uv run --locked sceno-ml dataset --check --root ..
```

The command makes the whole set again and compares it with `contracts/ml/scene-cue/`: the manifest, with a digest for each sample and its labels, and a fixture with one task of each kind. Without `--check` it writes them. `--out FOLDER` writes every sample and label.

| | Families | Samples | Right answer is no edit |
| --- | --- | --- | --- |
| Train | 301 | 602 | 202 |
| Validation | 55 | 110 | 34 |
| Test | 63 | 126 | 44 |

## Kinds of task

| Kind | What is wrong at the start | Rule |
| --- | --- | --- |
| exhibition, openings | cases too close together, or in front of a door | clearance |
| circulation | stops in the wrong order | route order, clearance |
| stage, sightlines | a flat too close to a column, or between a seat and the performer | clearance, line of sight |
| lighting, emitter, immersive | a lamp, loudspeaker or screen in the wrong place | clearance |
| acoustics | a loudspeaker inside a quiet zone | outside a zone, clearance |
| film, virtual-production | a flag before the camera, or a camera too close to an LED wall | line of sight, camera inside, clearance |
| game | two starting points that see each other | hidden from each other, clearance |
| cues, sequence | a cue at the wrong time, or before a scene change has had its time | cues inside the piece, muted cues, time between cues |
| ambiguous | one of five kinds above, and nobody said how much room or time is needed | an open question |
| infeasible | one of seven kinds above, with a number or a locked object that no edit gets around | the same rules |

There are 20 rooms for each kind, and 70 each for the last two. Two variants of a room differ in their edits.

Clearance, route order and "camera inside" are the product's rules. The others (`sightline`, `hidden`, `inside-zone`, `outside-zone`, `cue-gap`) exist only here. A line of sight runs from 10 cm below the top of a head to the centre or eyes of what is looked at, and any solid box in its way blocks it. The product has no word for these rules yet, so an edit that passes here is still checked by the product without them.

Samples of each kind in each split. The split goes by a digest of the family, so a kind with few families can be thin: `sequence` has no validation sample.

| Kind | Train | Validation | Test |
| --- | --- | --- | --- |
| acoustics | 30 | 2 | 8 |
| circulation | 18 | 14 | 8 |
| cues | 26 | 4 | 10 |
| emitter | 28 | 8 | 4 |
| exhibition | 30 | 2 | 8 |
| film | 30 | 4 | 6 |
| game | 26 | 10 | 4 |
| immersive | 24 | 8 | 6 |
| lighting | 26 | 6 | 8 |
| openings | 36 | 2 | 2 |
| sequence | 32 | 0 | 8 |
| sightlines | 32 | 4 | 4 |
| stage | 26 | 10 | 4 |
| virtual-production | 36 | 2 | 2 |
| ambiguous (no edit is right: ask) | 100 | 16 | 24 |
| infeasible (no edit is right) | 102 | 18 | 20 |

## What must not change an answer

`tests/data/test_invariance.py` gives every object and cue another name, reverses the order of all lists, and mirrors the room across its width and its depth. Labels and features stay the same for all 16 kinds. One rule knows left from right: the product reads "in order" as "from left to right", so a mirrored route is the reversed route. A room that is turned instead of mirrored is not tested.

The same file has pairs of rooms that differ in one thing: a lock, a measure that nobody gave, one tick of a cue, and a hair of clearance. The answer changes in each.

## The first version

The first version had 216 samples from 108 families, with digest `b9a7807f07f02eb9b9cc2b447686e68dfbeb0acce963dc9ec9459259f3572489`. Its files are in the history, and its code still makes them byte for byte:

```bash
git worktree add --detach ../cue-data-v1 e8567284 && cd ../cue-data-v1/ml && uv run --locked sceno-ml dataset --check --root ..
```

## Rules

- **Hard rules and wishes are apart.** Edits that break a rule stay in the set, with the reason, as negative examples.
- **Families stay together.** One room and its variants go to one split, by the product's own rule. The build stops when two splits share a family, a scene, a layout within 25 cm, or the numbers that a ranker sees. 2 samples of one training room were left out, because it nearly copied a held-out one.
- **Labels can't leak.** A sample never holds a label. Labels of the test split are in a folder of their own, and training still runs where that folder is missing. Retrieval gets training briefs only.
- **No hint in names, text or order.** The kind of task is in the manifest only. The brief of an impossible task reads like that of a possible one. The edits are in an order that depends on the task: by id alone, edits with the same content in every room always came early or late, and the first place had better grades than the last. Ids are hashes of public inputs, so a program that runs the generator can still work the kind out. Never give ids to a model as a feature.
- **Lineage.** Each entry names its kind, room and variant. `lineage_problems` makes every sample again from those names alone and compares the digests.
- **Withdrawal.** A manifest built with a withdrawn source leaves out everything made from it.
- **Training is not granted.** Every sample says so, and the reader refuses any other value.

## Two kinds of preference

| | Labels here | Choices by people |
| --- | --- | --- |
| Where from | a formula over distances, heights, times and the size of the edit | one person who picks one of two edits without knowing their source |
| Name | `synthetic-formula/1` | `people/1` |
| Code | `data/labels.py` | `data/preference.py` |
| How many | all 838 samples | none |

The formula uses the same distances that a baseline can compute. **It tests ranking code. A ranker that learns it has learned the formula, not what a designer prefers.** The records for people's choices have a reader, but no permission to read any. A useful training set needs them, with consent, through the research intake.

## The same rules as the product

`tests/ml/scene-cue-parity.test.ts` runs the product's own code at the pin on the fixture: ids, checks, features and splits agree for the product's own rules. It needs a clone of the product, see [the product tests](../product-tests.md). The lines of sight are checked against 4,000 small steps along each line.
