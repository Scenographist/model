# Model card: scene and cue ranker

**There is no trained model.** This card describes code that is ready to train. No weight in this repository has learned anything, and none is committed.

| | `pairwise-linear/1` | `compact-set/1` |
| --- | --- | --- |
| Purpose | The product's own recipe, `evals/ranker/recipe.v1.json` | A small network that sees the whole choice |
| Input | 7 features of the product | 16 scene features and 28 features of every candidate, with sight lines, waits between cues, lights, locks and open questions |
| Structure | One linear layer | Scene and candidate encoders, the mean of all allowed candidates, one scoring head |
| Loss | Pairwise logistic | Listwise softmax |
| Parameters | 8 | 5,857 |
| Weights on disk | 712 bytes | 25 KB |
| Peak memory of the process | 258 MB, almost all PyTorch | 264 MB |
| One task | 1.9 ms median, 3.3 ms at 95% | 2.5 ms median, 3.9 ms at 95% |
| Tasks in a second, batches of 32 | 506 with features and gate, 132,000 for the network alone | 568 and 67,000 |
| NDCG@3 on validation, 20 random starts | 0.79 on average, 0.75 to 0.83 | 0.82 on average, 0.66 to 0.98 |
| Right edit first in 96 [challenge rooms](dataset.md#the-challenge-rooms), 20 random starts | 31 on average, 13 to 53 | 33 on average, 0 to 84 |

Measured with random weights on a shared 4-core cloud CPU: [cost](evidence/ranker-cost-2026-12-27.json) by `sceno-ml cost`, [time](evidence/ranker-times-2026-12-27.json) by `sceno-ml times` over all 838 tasks. Nearly all of the time goes into the features, not into the network.

**The last two rows are a warning.** On the same tasks a random order scores 0.77, the product's rule 0.75 and the hand-written `wishes/2` 0.999. In the challenge rooms these are 36, 53 and 96 of 96. One lucky start reaches 0.98 without having learned anything. A single good number after training would therefore prove little, so the comparison is made against `wishes/2`, by family and on the test split.

**Intended use:** ordering edits that have already passed every hard check. **Not for:** deciding what is allowed, structural or fire safety, making edits, or judging people's work.

## What was run

Real forward and backward passes in PyTorch on the CPU, with random weights.

- Outputs of the network agree with the same formulas written in NumPy.
- Every parameter tensor's gradient agrees with finite differences, for both networks and both losses.
- Forbidden and padded places change neither a score nor a gradient. The order of the candidates changes nothing.
- The training loop was run on four points of a straight line, whose answer is known. Warm-up, budgets, early stopping and cancelling are tested there.
- Both networks were stopped in the middle of an epoch, written to disk, opened in new objects and run on. The weights equal those of a run that never stopped, bit for bit. That used random numbers with random grades, so there was nothing to learn. No optimizer step was ever made on this data set.

```bash
cd ml && uv run --locked sceno-ml rehearse configs/compact-set.v1.json
```

A rehearsal reads the real splits, runs one epoch forward and backward, and validates. It has no optimizer, and it fails if one weight changed.

## Training

`train` asks for a permission before it reads a label, before it writes each epoch, and before it writes the result. A withdrawal removes the files of this run. Files of an earlier run that this one continued stay where they are, and a `paused` one is refused as a scorer. How to ask for the permission and run it: [training.md](training.md).

Three things are missing:

1. An authority for training that the owner has reviewed ([219](https://github.com/Scenographist/model/issues/219)). The present admission contract denies training, so every grant is refused today.
2. Preferences from people, with permission to train on them. On the synthetic formula the baseline scores 0.997, so a trained ranker has nothing to gain there. A run on it can only show that the machinery works.
3. The owner's approval of one recipe and its budget. Both recipes stop at 2,000 steps or 5 minutes.

## What its order says, and what a release needs

These are two questions, and an answer to one is none to the other.

**The order**, fixed before any training: a gain of 0.05 in NDCG@3 over `wishes/2` at the lower end of the interval, at least 30 unseen families, no refused edit shown, 95% of tasks within 50 ms, no answer missing in more than 10% of the tasks that have one, and 30 blind reviews. The baseline must have answered every task that has an answer. Only answered families count, and a missing answer scores 0. `diagnose` reports objections. It is advice, and at best says `no-objections`.

**A release** follows the product's rule alone, which `product_report.py` repeats and the product's own code confirms. Its 0.05 is a gain in *coverage*, over two baselines. The two can come apart: on the frozen test rooms, a scorer that keeps the first edit of the product's rules and orders the rest better gains 0.13 in NDCG@3 (0.09 at the lower end) and nothing in coverage. The product's rule says `below-thresholds`, and a test holds that. The second baseline is withdrawn and the owner has not chosen another one (D6), so every release is `blocked` today.

How such a scorer runs next to the planner before that: [learned-shadow.md](learned-shadow.md).

When the ranker may answer is decided on the validation split by `sceno-ml calibrate`: only above the margin at which at least 80% of first places were right, at the lower end of the interval. With too little evidence there is no such margin and it never answers. The record names the checkpoint, and `sceno-ml measure` refuses to open the test split without it.

## Scale of the features

Each network subtracts the mean and divides by the spread of every feature. Both come from the allowed candidates of the training split alone and are stored with the weights, so a checkpoint can't be used with another scale. A value more than 10 spreads away is cut off there.

## Checkpoints

Tensors are in safetensors. A manifest holds their digests and shapes, the recipe, code, data, features, environment and permission. Pickle is refused by content, and only `trained` opens as a scorer. Random weights are `initial` and a run that hasn't ended is `paused`. A run that finished no epoch writes nothing. Time already spent counts when a run goes on.

A checkpoint is written into a hidden folder, read back and checked. Then the permission is asked once more, and the folder gets its name in one step that can't replace another checkpoint. So a full disk or a killed process leaves nothing that opens, and the next run in that folder clears the hidden rest. Between the last question and the new name there is no lock on the permission: a withdrawal in that instant counts from the next question on.

How a run ends, the strongest first:

| End | State in `run.jsonl` | Paused epochs of this run | `best` |
| --- | --- | --- | --- |
| Permission withdrawn, run out or unanswered | `revoked` | Removed | None |
| Cancelled, also while the result is being written | `cancelled` | The last two stay | None |
| Out of time | `timed-out` | The last two stay | None |
| Fault, such as a full disk, a killed process or a number that isn't finite | `failed` | The last two stay | None |
| Paused, after a whole epoch | `paused` | The last two stay | None |
| Its own limit of steps, epochs or patience | `finished` | The last two stay | Written |

`ranker/lifecycle.py` writes a line to `run.jsonl` in the run's folder for each change: `running`, `saved` for each epoch, `publishing` with the digest of the result, and the end. A line holds states, counts and digests, and names the digest of the line before it. When several ends come together, the one higher in the table counts.

After a kill, the next look at the folder settles it: `finished` if the whole result already has its name, or else `failed`. A folder is for one run. After `cancelled`, `timed-out`, `failed` and `paused` the run can go on from its last epoch, under a new permission that names that epoch. After `finished` and `revoked` nothing follows. A ranker beside a record opens as a scorer only if the record says that the run finished with exactly it. An empty record refuses it too. A copy in another folder has no record, and then only its own digests count.

**A withdrawal after `finished` is not covered.** The permission is for the training. Taking it back later neither removes a finished ranker nor stops it from opening, and the record has no state for it. Whoever withdraws it has to remove the files, and the admission of model files has to refuse them. Nobody has decided yet what should happen then.

A permission names the run, purpose, recipe, data, code, machine, budget and the epoch to go on from. It is asked before labels are read, before every batch, before every change of a weight, before each validation and right before a checkpoint gets its name. Asking takes 0.3 ms and a line 0.2 ms. Writing a paused `compact-set/1` 14 ms at the median and 49 ms at 95%. A folder takes one run at a time.

## Publishing a completed run

[Model #288](https://github.com/Scenographist/model/issues/288) tests withdrawal, cancellation, expiry and disk failure at the checkpoint boundary. Training first writes and verifies the safetensors and manifest in a private staging directory. It records `publishing`, checks the original grant and time budget, then names the completed files. It checks the grant, cancellation signal and remaining time again before appending the durable `finished` record. The learned scorer requires that record to match the requested digest before opening a run's tensors.

A process killed after naming the files leaves an unscoreable publication. Startup marks the interrupted record failed and removes a complete candidate only when its digest matches the pending publication. A corrupt file is preserved for diagnosis and stays unscoreable. Earlier valid paused epochs and unrelated output directories can be recovered independently. Neither a pause nor a stopped attempt can publish a scorer. Export and subsequent Product admission still require independent authorization.

The CPU fixture injects faults at file writes and synchronization, races writers, and stops between naming and committing the checkpoint. Reproduce from `ml` with `uv run --locked pytest tests/ranker/test_lifecycle.py tests/ranker/test_checkpoint.py tests/ranker/test_report.py`. Keep the patched scorer reader or the existing admission disabled when rolling back the publication change. Discard or reconcile any pending publication before reverting the lifecycle while retaining diagnostics.

## Session 09 expert-pair rehearsal

```bash
cd ml
uv run --locked python -m scenographist_ml.ranker.expert_rehearsal
```

The command compiles the original synthetic expert edits in a temporary directory and opens only the training and
validation partitions with the fixture's rights adapter. There is no input path argument. The same candidate lists go
through `wishes/2`, the linear scorer, the compact scorer, and the relational scorer with and without its relations.
Both relational passes use the same seed and parameter count. A mismatch between either feature builder's mask and
the hard gate fails the rehearsal.

Only explicit preferences count in the losses and in pairwise accuracy. Score ties earn half credit. NDCG@3 covers
judged candidates, and the report counts unjudged first choices separately. A margin checks the whole feasible list
and needs a judged winner to contribute a correctness label. The fixture has four training lists with nine decided
pairs and two validation lists with three decided pairs. This is too little for a usable confidence threshold.
There is no optimizer, holdout read, checkpoint or release receipt. The report binds the source and dataset digests,
seed, batch cap, loss, gradient norms and unchanged model state after normalization. The linear and compact models
derive their scale from the training split alone. The graph prototype uses its existing fixed transform.

The existing [training runbook](training.md) is executable for the authored scene/cue corpus after approval. Its
grant verifier currently accepts only the `authored-synthetic` rights basis and its trainer consumes the frozen
scene/cue format. A reviewed live Rights adapter and trainer integration for Session 09's professional expert pairs,
project and asset lineage checks, and signed dataset and run approvals are still required. The relational prototype
also needs a reviewed trainable recipe and checkpoint contract and an independently scored comparison within the
[frozen cost and quality gates](relational-model-card.md). Keep `planner.rank` on its deterministic scorer.
The learned shadow worker requires a qualified checkpoint and its own separately reviewed authority and scoped grant.
