# Blind review and the product's release rule

This measures whether a specialist improves a designer's work, which no score on made-up rooms can say (#291). It runs offline. **Nobody has reviewed anything yet, and no model has qualified.** Every report in this repository comes from invented people and ends in `blocked`.

## What is still to be decided

The product asks for a gain over two baselines, its rules and Workers AI. Hosted inference was withdrawn, so the answers of the second one can't be recorded. Its replacement is decision D6 in the product's [#439](https://github.com/Scenographist/scenographist/issues/439). Until the product adopts one:

- The plan names that comparator `withdrawn`, with the reason, and every report is blocked by that name.
- Another baseline can be put under `alternative`. It gets its own comparison with `promoting: false`, and it can't change the verdict.

The files of the product that matter here are the same at our pin `0c376906` and at its main `5fd3f6a5` (27 December 2026).

## The parts

| File | What it does |
| --- | --- |
| `contracts/ml/review/plan.v1.json` | Fixed before anything is measured: runner, rooms, split, comparators and the digest of the product's thresholds. |
| `evaluation/preferences.py` | Packets, keys, answers, consents and counts. |
| `evaluation/product_report.py` | From observations to the product's `RunnerSummary`, its `compareToBaselines` and its `releaseGate`. |
| `evaluation/review.py` | The whole path with invented people. |

**The thresholds are never copied.** They are read from the product's `evals/ranker/thresholds.v1.json` on every run. A changed file, another version, or a recipe of the product that names another digest stops the run with `THRESHOLDS_CHANGED`. Someone then has to review the difference and write a new plan.

**The product's rule is right.** The bridge writes it again in Python. `tests/ml/product-report.test.ts` runs the product's own functions on 33 cases, among them each limit and just under and over it, and compares every verdict and every reason. The product's own `evaluate` also wrote `product-scores.v1.json`, and Python has to get the same sums from the same scores.

## A review

1. **Packet.** `build(questions, secret)` gives a packet and a key. The packet has the brief, the rooms as options A to E, and nothing about who made them. The room as it was is always an option, unless it breaks a rule. Each runner gets each place about equally often. An edit that breaks a rule is refused, never shown.
2. **Key.** `write` refuses to put the key beside the packet or into a Git checkout, and only its owner can read it.
3. **Answer.** One of four outcomes, and for each option `accept`, `revise` or `reject`:

   | Outcome | Means |
   | --- | --- |
   | `chosen` | One option is best. With `revise` it needs edits first. |
   | `tie` | Two or more are equally good. |
   | `reject-all` | None can be used. |
   | `insufficient-information` | The brief doesn't say enough. No option is judged. |

   There is no field for a comment, so none can get into Git.
4. **Consent.** Whoever runs the study keeps a ledger: a code for each person, whether they are a professional, for which purposes they agreed, and whether they withdrew. An answer without a consent for `evaluation` stops the count. After a withdrawal the same call gives the counts without that person.
5. **Counts.** The same answer twice counts once. Two different answers by one person to one question stop the count. The report has every outcome, a 95% interval and a row for each family of rooms. One family with more than a quarter of the answers is reported as `family-imbalance`. That limit is ours, not the product's.
6. **Release.** An answer by an invented person, or by someone who is no professional, reaches the product's gate marked `synthetic` and doesn't count there. The best state is `ready-for-owner-decision`. Nothing here releases anything, and deleting a report changes nothing in the product.

## How an edit becomes an observation

- **Coverage** is the share of the brief's wishes and rules that the edited room meets, a wish within 0.1 m or 0.1 s. These are the same distances that `wishes/2` works with, so its 0.93 against 0.65 for the product's formula on the test rooms is no evidence of better design. On the test rooms as they are it is 0.29.
- **Edit survival** repeats the product's test: a further move, a save, and everything is still there.
- **Cost and time** stay `unknown` unless every scored brief has a measured value. An unknown cost blocks.
- **Briefs without a right answer** are counted apart. The product's rule has no word for a correct abstention and would call it a missing answer. An answer to one of them blocks.
- **NDCG** isn't in the report. It stays a diagnostic in the [baseline](baseline.md).
- Families that a model learned from are refused, and so are baselines that had other briefs or other choices.

## Run it

```bash
cd ml && uv run --locked pytest tests/evaluation
```

```bash
cd ml && uv run --locked sceno-ml review --root .. --product <checkout of the product> --check
```

The second one makes the three reports in `sample-reports.v1.json` again, `complete`, `incomplete` and `mismatched`, and compares them.

`sceno-ml review --times` measures a packet. On a shared 4-core cloud CPU, with five invented people:

| Briefs | Answers | Build | Its peak memory | Count | Its peak memory |
| --- | --- | --- | --- | --- | --- |
| 10 | 50 | 7 ms | 0.2 MB | 8 ms | 0.1 MB |
| 30 | 150 | 19 ms | 0.5 MB | 23 ms | 0.2 MB |
| 90 | 450 | 69 ms | 1.8 MB | 77 ms | 0.6 MB |

## Before a real study

Someone has to provide at least 30 reviews by professionals with their consent, rooms with rights for this use, a measured cost for each brief, a trained candidate, and decision D6. None of these exists.
