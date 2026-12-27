# Model card: scene and cue ranker

**There is no trained model.** This card describes code that is ready to train. No weight in this repository has learned anything, and none is committed.

| | `pairwise-linear/1` | `compact-set/1` |
| --- | --- | --- |
| Purpose | The product's own recipe, `evals/ranker/recipe.v1.json` | A small network that sees the whole choice |
| Parameters | 8 | 5,441 |
| Input | 7 features of the product | 9 scene features and all candidate features, some from the scene graph |
| Structure | One linear layer | Scene and candidate encoders, the mean of all allowed candidates, one scoring head |
| Loss | Pairwise logistic | Listwise softmax |
| Time for one task, random weights | 1.8 ms median | 2.1 ms median |

**Intended use:** ordering edits that have already passed every hard check. **Not for:** deciding what is allowed, structural or fire safety, making edits, or judging people's work.

## What was run

Real forward and backward passes in PyTorch on the CPU, with random weights.

- Outputs of the network agree with the same formulas written in NumPy.
- Every parameter tensor's gradient agrees with finite differences, for both networks and both losses.
- Forbidden and padded places change neither a score nor a gradient. The order of the candidates changes nothing.
- The training loop was run on four points of a straight line, whose answer is known, never on this data set. Warm-up, budgets, early stopping, cancelling and going on after a stop are tested there.

```bash
cd ml && uv run --locked sceno-ml rehearse configs/compact-set.v1.json
```

A rehearsal reads the real splits, runs one epoch forward and backward, and validates. It has no optimizer, and it fails if one weight changed.

## Training

`train` asks for a permission that names the recipe, the data and the code, before it reads a label and again before it writes the result. The only verifier today refuses. Four things are missing:

1. A training purpose and its authority ([219](https://github.com/Scenographist/model/issues/219)). The present admission contract denies training.
2. Preferences from people. On the synthetic formula the baseline scores 0.99, so nothing is left to gain.
3. Permission to train on that data.
4. The owner's approval of one recipe and its budget. Both recipes stop at 2,000 steps or 5 minutes.

## Promotion

Fixed before any training: a gain of 0.05 in NDCG@3 over `wishes/1` at the lower end of the interval, at least 30 unseen families, no refused edit shown, 95% of tasks within 50 ms, and 30 blind reviews. The code then answers `ready-for-owner-decision` at best. It never promotes a model. Today it answers `blocked`.

Whether the ranker may abstain is decided on the validation split: it answers only above a margin at which enough first places were right. With too little evidence there is no such margin.

## Checkpoints

Tensors are in safetensors. A manifest written last holds their digests and shapes, the recipe, code, data, features, environment and permission. Pickle is refused by content, a run that stopped halfway has no manifest and doesn't load, and random weights are marked `initial` and refused as a scorer.
