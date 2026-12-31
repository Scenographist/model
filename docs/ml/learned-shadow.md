# Learned scoring in shadow

A learned scorer can run next to the planner, so that somebody can compare the two. Its answer reaches nobody. Today it refuses every request, because no authority for it has been reviewed (`REVIEWED_SHADOW_AUTHORITY` is `None`).

## Which scorer runs where

| Path | Scorer | Learned |
| --- | --- | --- |
| `planner.rank` in `planner/ranking_worker.py` | `wishes/2` | No. The process never loads PyTorch |
| The pipeline, `propose` and `plan-serve` | `wishes/2` | No |
| `planner.learned-shadow` in `ranker/serving.py` | The checkpoint that a signed grant names | Yes, compared with `wishes/2` on the same edits |
| `sceno-ml calibrate` and `measure` | A trained checkpoint | Yes, on frozen files and not on requests |
| `sceno-ml times` | Random numbers, for the time only | No |

`planner.rank` ran `wishes/2` and called it `wishes/1` until #339. The TypeScript side now refuses an answer whose receipt does not name `wishes/2`, the response, the edits, the scene and the source of the process that gave it.

## What has to hold

The process checks all of this before it opens weights, before they score and before it returns anything:

- A closed `sceno.model.ranker-shadow-grant/v1`, signed by a reviewed key, approved by its digest, of the current epoch, not expired and at most 30 days long. The kill switch is off. Whoever asked did not approve.
- Purpose `shadow-scoring`. A grant for training, evaluation, qualification or serving is none for this.
- This account and project, this machine, this source.
- The scene that the caller calls current is the one of the sample, and the edits have the digest that the caller sent.

And of the weights: the checkpoint, tensors, scale of the features, feature names, recipe, data, training grant and calibration are those of the grant. The run ended as trained and was not withdrawn. The manifest, weights and calibration must still be readable regular files with the same bytes as on cold load. The numbers in memory are still those that were read. The first edit passes the hard checks once more.

Whatever fails is a refusal with a code. It holds no learned answer, the warm weights are dropped, and no other scorer steps in. The present order stays, since it comes from elsewhere.

| Code | Meaning |
| --- | --- |
| `SHADOW_NOT_AUTHORIZED` | No reviewed authority, or a grant that does not hold now or not for this |
| `CHECKPOINT_REFUSED`, `CHECKPOINT_INCOMPLETE`, `NOT_TRAINED` | Another checkpoint, or one that is not whole |
| `NOT_CALIBRATED` | Validation found no margin at which it may answer |
| `ARTIFACT_MISMATCH` | A checkpoint file is missing, unreadable or has changed, or weights, scale or lineage differ from the grant |
| `CANDIDATES_CHANGED`, `STALE_REVISION` | Other edits, or the scene moved on |

## The receipt

`scenographist-model.rank-receipt/v1` is the same record on both paths. It names the scorer, the scene, the digest of the edits, the digest of the answer, the runtime and the source. For learned weights it also names the model, features, scale, lineage and grant. On the deterministic path those are `null`. `evidence` is `computed`, `fixture` or `model`. A grant from anything but the reviewed authority gives `fixture`, and the production side accepts only `model`.

The adapter checks the digest of the complete learned reply and checks that its scorer and scene match the receipt before recording anything. The scorer and model IDs must both be the architecture followed by a colon and the first 12 hexadecimal characters of the checkpoint digest. Before recording the comparison, the adapter verifies that it uses the `wishes/2` baseline and that the agreement matches the returned orders.

## Costs of the fixture

The fixture is one hand-written weight in the small architecture, on 4 shared processors without a GPU. These numbers are about the machinery and say nothing about a trained model.

| What | Measured |
| --- | --- |
| New process until it is ready, with PyTorch | 841 to 889 ms, 5 starts |
| First answer after that | 13 to 15 ms |
| Later answers, over the channel | 9 ms on average |
| Opening the checkpoint | 4.3 to 5.1 ms |
| The scorer with its gate, 838 tasks | 2.3 ms in the middle, 3.3 ms at 95% |
| Both scorers and all checks, 838 tasks | 7.0 ms in the middle, 9.7 ms at 95% |
| Most memory | 262 MiB for one task, 279 MiB for 838 |

From `ml/`: `python -m tests.ranker.shadow_fixture --measure FOLDER`, with a new folder each time.

**Not measured:** a trained checkpoint. That needs training, its approval and an authority for this comparison.

## For an operator

It is off: the stages file does not list `planner.learned-shadow`, and nothing in the service starts it. To try it once everything is approved, list it with stage `shadow` and start `learnedShadowSpec` with the folder of the checkpoint and the file of the grant.

To stop it, any one of these is enough: take it out of the stages file, call `switchOff('planner.learned-shadow', why)`, raise the epoch of the authority, or turn on its kill switch. The last two also end warm weights with the next question. To remove it, revert the change: `planner.rank` does not depend on it.

## What still stands between this and an answer for a customer

1. A reviewed authority for training (#219), and preferences from people with permission to train on them.
2. A trained checkpoint with a calibration that found a margin.
3. A reviewed authority for shadow scoring, and a grant for that checkpoint.
4. The second baseline of the product's rule. Workers AI is withdrawn and the owner has not chosen another one (D6). Nothing here puts another model in its place.
5. The product's whole release rule: 0.05 more coverage than both baselines, survival of at least 0.95 and of what the baselines reach, a mean cue error of at most 0.1 s, no hard failure, at most $0.002 for each brief, and 30 professional reviews with at least 60% accepted.
6. The owner's decision after that, and a purpose for serving in the product's admission (product #1183). A shadow grant is none.
