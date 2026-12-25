# Model adaptation (#40)

**Decision on 24 December 2026: no-go.** Nothing may be trained, fine-tuned or exported for training.

## Why

| Needed | State today |
| --- | --- |
| Authority to train | None. The product's `admission/v1` fixes `training` to `denied` at the pinned commit |
| Verified residual errors | None. No model has been run on sealed tasks |
| Results for cheaper options | Synthetic only. In the retrieval check (#10), vectors and reranking added nothing on 21 synthetic questions |
| Sources with a right to train | None recorded or reviewed |
| Fresh independent evaluation tasks | None. No sealed or holdout family exists |
| Owner thresholds and approval | Not given |

The first row is enough on its own. A permission to infer, retrieve or evaluate is never a permission to train.

## What each option has shown

Reviewed again on 25 December 2026. The decision stays **no-go**.

| Option | Evidence today | Decision |
| --- | --- | --- |
| Hosted foundation model | Never called from here. No admission exists | Not comparable |
| Local runtime | The gateway and llama.cpp adapter are tested with fixtures. No model file has been admitted or run | Not comparable |
| Retrieval | Measured on real product code with 45 fresh questions: recall@5 rose from 0.17 to 0.50 without a model. It declines fewer questions that have no answer: 3 of 15, 12 before ([PR 170](https://github.com/Scenographist/model/pull/170)) | **Continue here first** |
| Deterministic tools | They already decide on geometry, exchange, patches and changes. No trial against a model exists | Stay the authority |
| Bounded specialists | Routing is measured, their answers aren't: no model has worked as one | Not comparable |

A retrieval miss is a residual error of retrieval, not of a model. It can't support training. About half of the answers are still outside the first five hits, and none of 8 architecture questions was answered there.

## What to try first

| Cause of the error | Cheaper option |
| --- | --- |
| Knowledge gap | Admitted knowledge, then better retrieval |
| Retrieval miss | Better retrieval |
| Missing tool | Deterministic tool |
| Invalid schema | Output check, then prompt or tool policy |
| Reasoning | Deterministic tool, then prompt or tool policy |
| Calibration | Output check, then prompt or tool policy |

Each option is compared with one frozen, blind baseline on the same residual cases, plus fresh cases the baseline hasn't seen. Adaptation is worth discussing only for errors that remain after all of them.

## How the check works

`src/evaluation/adaptation/decision.ts` reads evidence and returns `no-go`, every blocker, and a table of cheaper options. Each row lists the receipts it rests on. A row without verified evidence recommends nothing.

Its result type has no other value. If the product ever allows training, that needs a separately reviewed authority, a new decision here and new code. It has no way to create a dataset or checkpoint, or to start a job.

## If a study is ever proposed

It has to state its sources with their training rights, separate training and evaluation families, the frozen baseline, the owner's minimum gain and regression limits, a compute limit and the state to return to. The owner's approval names the digest of that exact study, so any change needs a new approval. Describing a study doesn't commission it.

## Checks

```bash
npm test -- tests/evaluation/adaptation/decision.test.ts
```

With `SCENO_PRODUCT_PATH` set, one test confirms that the pinned product still denies training.

## Reconsider when

The product publishes a reviewed training authority, **and** verified errors remain after every cheaper option, **and** the owner has set thresholds.
