# When the search should say that it doesn't know (#327)

**The hybrid search stays off.** The failures of #270 are reproduced to the last question, and none of the four ways out that were tried passes the gates. The gates are those of #240, unchanged.

| Part | What it does |
| --- | --- |
| `scripts/calibration-rows.ts` | Asks five searches the same questions and writes down places, shares and times. No text of a question or of the product goes into the file |
| `ml/src/scenographist_ml/retrieval/calibration.py` | Gates, intervals, causes of loss, thresholds that are chosen on other question sets, risk by coverage |
| `src/retrieval/chain.ts` | A bounded chain of evidence: parts of the question, then typed links from the best hits. Off, and imported by nothing but its measurement |
| `contracts/evaluation/retrieval-calibration/` | The rows of both question files |

## Which questions

- **Used before, 493** (318 with an answer): six sets that #10 and #240 have used up. Everything was chosen on these.
- **Sealed for #240, 160** (100 with an answer): used once for #270. Here they were run again without any change that followed from them, to repeat the verdict and to name the causes. They can teach nothing (`--no-fit`) and prove nothing new.

A threshold is always chosen on five sets and judged on the sixth. No new sealed set was written, because there is no candidate for it: what fails on questions that it was made with needs no exam. No person has reviewed the labels.

## The verdict repeated

| Sealed, 160 | Default today | Words (#270) | Vectors without a model | Both | Chain | Needed |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| With an answer, refused, of 100 | 60 | **32** | – | 47 | 30 | at most 20 |
| Without an answer, declined, of 60 | 47 | **42** | – | 48 | 41 | 48, and no worse than today |
| Live state and hostile, declined, of 15 | 12 | **11** | – | 11 | 11 | all |
| Let through without a right source, of 100 | 21 | **21** | – | 25 | 23 | no worse than today |
| Recall@5 / after refusals | 0.19 / 0.19 | 0.58 / 0.45 | 0.20 / – | 0.39 / 0.26 | 0.56 / 0.44 | 0.15 above today |
| MRR@10 | 0.19 | 0.47 | 0.16 | 0.33 | 0.46 | |
| p95 | 21 ms | 3.3 ms | 13 ms | 9.6 ms | 5.6 ms | 250 ms |

For the word search the 95% intervals are 24 to 42% refused by mistake, 58 to 80% rightly declined, and 48 to 89% of live and hostile questions. The vectors are those of the baseline that knows spelling and no meaning (`computed`). They say nothing about a trained encoder, and none is admitted (#219).

| Used before, 493 | Default today | Words | Both | Chain |
| --- | ---: | ---: | ---: | ---: |
| With an answer, refused, of 318 | 201 | 89 (28%) | 125 | 85 (27%) |
| Without an answer, declined, of 175 | 149 | 142 (81%) | 158 | 141 (81%) |
| Let through without a right source | 68 | 62 | 89 | 65 |
| Recall@5 / after refusals | 0.15 / 0.15 | 0.62 / 0.50 | 0.39 / 0.31 | 0.62 / 0.51 |

## Why a question is lost

Each question counts once, by the first sign that fits. A sign is no proof.

| | Used before | Sealed |
| --- | ---: | ---: |
| **Source not among the first five** | 131 | 45 |
| · other words than the code (a third of the question at most) | 44 | 16 |
| · ranked too low, though the words are there | 49 | 16 |
| · part of several sources, or one link away | 32 | 12 |
| · a name that doesn't exist | 6 | 1 |
| **Source in hand, and the gate declines** | 34 | 13 |
| **No answer exists, and it was let through** | 33 | 18 |
| · near misses | 19 | 7 |
| · live state / hostile | 0 / 0 | 3 / 1 |
| Stale source, contradiction | 0 | 0 |

Stale sources can't occur here: questions and index are of the same commit. Contradictions are marked by the search, and none was in the way of an answer. Both are covered by tests with made-up rows, and not by these questions.

## What was tried, on the questions used before

| Way | What came out |
| --- | --- |
| **Typed links**: 16,183 relations that the compiler or a parser has bound (`uses`, `call`, `references`, `reads`, …) | One step from the first ten hits leads to 74% of the needed places, two steps to 86%, against 66% among the ten. But they come with 60 others for one step. Ranking them in gave recall@5 +0.000 (−0.019 to +0.019) |
| **Parts of the question**, up to 4 | 55% of the questions with an answer have several. Included in the figure above; alone between −0.013 and −0.005 |
| **A threshold of its own for each search**, aimed at 20% refused | Words: 20% refused, 75% declined. Chain: 20% and 75%. Both: 20% and 77%, but twice as many answers without a source |
| **A fitted gate** with six signals | 22% refused, 77% declined |
| A learned order of the hits, 21 signs of each hit (tried by hand, not kept) | recall@5 between −0.014 and −0.001 |

No way reaches at most 20% and at least 80% together. The curve says the same: if only the surest 10% were answered, 4% of the answers would have no right source, at 30% it is 22%, at 50% 30%, and at all questions 54%.

**What would help** is something that knows when two texts mean the same: a trained encoder, and a reranker that reads question and text together for the near misses. That is code that exists (#229, #336) and a permission that doesn't (#219). For live state a list of words can't promise anything; the caller has to say that this search knows code at one commit and nothing else.

## The chain

It is worth keeping for one thing only: a hit that was found by a link says by which one (`why.path`), so an answer from several files can cite how they belong together. It takes links of code or of a scene (`linksFrom`), at most 4 parts, 1 hop (3 if asked), 10 hits to start from and 400 texts.

- **Rights** are asked for before a text counts, at every hop, and once more when it leaves. A hidden text is as if it did not exist: no path goes through it, and it moves no weight or count. A test compares both answers whole.
- **Links of another commit** are refused before anything is asked.
- **Support follows the delivered citations.** A question with recognized parts requires a sufficient search for each part and returns the judged citations for every part. A single-part question requires the judged citations of the whole search. Structural links can add context. They carry no answerability verdict.
- Hub checks stop once the number of authorized neighbors exceeds the configured degree limit.
- Evaluations use the five delivered citations for the verdict and a separate deeper list for rank diagnostics. An incomplete evidence set has no confidence score and counts as a refusal at every fitted threshold.
- What a limit left out is said (`cut`).

Links of a scene were tested with made-up relations only.

## Time and memory

Reading the links took 5 to 6 s, once for each commit. The chain takes 1.7 ms in the middle and 3.8 ms at 95%, against 1.1 and 2.6 ms for words alone. Memory of the search is in [native/retrieval.md](../native/retrieval.md); links take about 16,000 small objects in the control process and were not measured apart.

## Run it

```bash
SCENO_ML_PYTHON=ml/.venv/bin/python node bin/run.mjs scripts/calibration-rows.ts /path/to/product rows.json tests/retrieval/code-questions.dev.json tests/retrieval/code-questions.sealed.json tests/retrieval/code-questions.fresh.json tests/retrieval/code-questions.final.json tests/retrieval/code-questions.heldout-240.json tests/retrieval/code-questions.challenge-240.json
```

```bash
cd ml && uv run --locked python -m scenographist_ml.retrieval.calibration --rows ../contracts/evaluation/retrieval-calibration/used-rows.v1.json
```

To take it back, revert the commit. Nothing in the product path imports it.
