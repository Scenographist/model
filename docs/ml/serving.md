# A learned ranker beside the present scorer

Issue [339](https://github.com/Scenographist/model/issues/339). The answer always comes from the present scorer, `wishes/2`. A trained ranker is compared with it, and what it said goes into a receipt. **No ranker has been trained and nobody has reviewed an authority for one, so today every receipt says `SERVING_NOT_AUTHORIZED` or `NO_MODEL`.**

## Which scorer answered until now

`ranking_worker.py` ran the code of `wishes/2` and wrote `wishes/1` into its answers. `wishes/1` did not count changed cues ([baseline.md](baseline.md)). The label now comes from the constant beside the function, and a test compares the two. Answers of the worker from before this change that say `wishes/1` were made by `wishes/2`. The exception is the old branch of pull request 324, which really holds the first version.

## The process

```bash
python3 -m scenographist_ml.ranker.serving_worker --account A --project P --model ID --checkpoint DIR --grant FILE
```

It serves `planner.rank.shadow` for one account and one project. `src/native-operations/shadow-ranker.ts` starts it and reads its answers. It is in no list of stages, so the route leaves it off until somebody adds it.

1. The permission is checked before a file of the checkpoint is opened, and before PyTorch is loaded.
2. The checkpoint is opened, and every digest is compared with the permission.
3. The hard checks run once. Both scorers get the same edits, those that passed.
4. The permission and the numbers in memory are checked again before the ranker scores.
5. Its first edit goes through the hard checks again. Then the revision and the permission are checked once more, and only then the order is written down.

When one of these fails, the receipt has the code and no order. The answer doesn't change.

## The permission

`sceno.model.ranker-serving-grant/v1` is a document of its own: a permission to train is none to score. It names the checkpoint, weights, scale, features, recipe, data, training code and training permission, the code and machine that score, account, project, budgets, epoch, dates and people. It is signed with Ed25519 over a line with its schema, and the owner approves its digest.

| Purpose | Here |
| --- | --- |
| `evaluation` | Compares beside the present scorer |
| `training` | Refused: `authority.py` reads that one |
| `production-serving` | Refused: nobody has decided about it (product issue 1183) |

`REVIEWED_SERVING` is `None`. No option, variable or request replaces it. The count of requests holds for one process and starts again with a new one.

## Quality of the order, and release

`promotion` in `scorer.py` measures NDCG@3 and says `advisory-passed` at best. The product's rule measures coverage. Both use the number 0.05 for different things. `readiness` shows them side by side, and only the product's `releaseGate` can say `ready-for-owner-decision`. A good NDCG lifts none of its reasons. Missing are the second baseline (decision D6), a measured cost, 30 professional reviews and a trained checkpoint.

## A formula in place of a ranker

`ml/tests/ranker/arithmetic_worker.py` puts a formula where the ranker would be, to test the real channel. Nothing in `src` can start it. Its evidence is `fixture`, and the control side refuses that.

## What the checks cost

Medians of 5 processes with 300 samples each, on a shared 4-core cloud CPU. The numbers in the network are random. This says nothing about a trained ranker.

| Beside the present scorer | Load PyTorch | Open | Median | 95th percentile | Memory |
| --- | --- | --- | --- | --- | --- |
| No ranker | 0 ms | 0.0 ms | 1.9 ms | 3.1 ms | 32 MB |
| Formula | 0 ms | 11.0 ms | 2.5 ms | 4.0 ms | 30 MB |
| `compact-set/1` with random numbers | 967 ms | 10.3 ms | 6.5 ms | 8.7 ms | 673 MB |

Memory in the last row is mostly PyTorch. This machine had the build with CUDA, version 2.16.0 from PyPI, because the CPU build of `uv.lock` was out of reach. The CPU build has yet to be measured.

```bash
cd ml && uv run --locked pytest tests/ranker/test_serving.py tests/evaluation
```

```bash
cd ml && uv run --locked python -m tests.ranker.measure_serving
```

## Going back

Leave `planner.rank.shadow` out of the stages, or start the process without `--model`. `planner.rank` doesn't depend on any of this.
