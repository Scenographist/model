# The scene and cue data set

216 made-up tasks for ranking edits to a scene. Each has a frozen scene with its revision, a brief, hard rules, wishes, cues and the edits to choose from. A second file holds the labels. Everything comes from a seed: no private material, no research and no person's opinion is in it.

```bash
cd ml && uv run --locked sceno-ml dataset --check --root ..
```

The command makes the whole set again and compares it with `contracts/ml/scene-cue/`: the manifest, with a digest for each sample and its labels, and a fixture with one task of each kind. Without `--check` it writes them.

| | Families | Samples |
| --- | --- | --- |
| Train | 75 | 150 |
| Validation | 18 | 36 |
| Test | 15 | 30 |

Nine kinds of task, 24 samples each: exhibition, stage, circulation, immersive, lighting, emitter, cues, ambiguous and infeasible.

## Rules

- **Hard rules and wishes are apart.** Edits that break a rule stay in the set, with the reason, as negative examples.
- **Families stay together.** One room and its variants go to one split, by the product's own rule. A repeated family, an equal scene, or a layout whose objects are all within 25 cm of another one's, in two splits, stops the build.
- **Labels can't leak.** A sample never holds a label. Labels of the test split are in a folder of their own, and training still runs where that folder is missing. Retrieval gets training briefs only.
- **No hint in the text.** The kind of task is in the manifest only, because "infeasible" in a sample would give the answer away. Ids are hashes of public inputs, so a program that runs the generator can still work the kind out. Never give ids to a model as a feature. The committed fixture shows labels of training families only.
- **Withdrawal.** A manifest built with a withdrawn source leaves out everything made from it.
- **Training is not granted.** Every sample says so, and the reader refuses any other value.

## The same rules as the product

`tests/ml/scene-cue-parity.test.ts` runs the product's own code at the pin on the fixture: ids, checks, features and splits agree. It needs a clone of the product, see [the product tests](../product-tests.md).

## What it cannot show

The preference is a formula over the same distances that a baseline can compute. It tests ranking code. It says nothing about what a designer prefers, and a model that learns it has learned the formula. A useful training set needs judgements from people, admitted through the research intake with permission to train.

Only 2 of 36 validation samples and 2 of 30 test samples call for no answer. That is too few to judge abstention.
