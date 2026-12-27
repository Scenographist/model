# Native search (#240)

`native/crates/sceno-retrieval` finds declarations for a question: by words, by the names it spells out and, with vectors from an encoder, by exact cosine. `src/retrieval/native.ts` starts it and asks it.

**It is off.** Nothing in the product path imports it. On unseen questions it declined more often and found more than the search that is on by default, but it still fails two parts of the rule for turning it on.

## Order of work

```text
policy + admission → send allowed texts → search → rights again → hits from our own chunks
```

- The process gets only what this principal may read. A denied declaration is never sent, so it changes no score, count, statistic or snippet. A test compares both answers field by field.
- It returns IDs and numbers. Text and place come from the chunk that TypeScript already holds, and the measurement compares every one with Git.
- A higher epoch deletes every scope of the project. An answer that was made under older rights is thrown away.
- A denied name and one that doesn't exist get the same answer.

## Ranking

1. **Names in the question lead:** `path#name`, a path, `moveLamp`, `write_package`. `SceneGraph.commit` gives the class when the index lists only the class and `commit` is in its text.
2. **Words:** the same weights, stems and synonyms as `src/retrieval/code-index.ts`. A test checks that both rank alike on a small corpus. On the real one the first ten differ for 32 of 113 questions, by the count of an independent agent. The cause is comments that begin with `#`: only this side reads them.
3. **Vectors, if there are any:** every vector is compared, and the two lists are fused by rank. Equal scores always come in the order of the document IDs. A vector must be finite, of length 1 and from the encoder of the question.

## Abstention

`enough()` in `src/retrieval/native.ts` decides. The first five hits have to be *about* the question: one of them must hold 30% of it, by weight, in its name, path or comments. No single missing word may weigh more than 20%. If the question names a declaration, the second limit is 35% and the first is dropped. A question with more than 64 different words is always declined, because no single word in it weighs enough to be missed. A cosine is never evidence.

The numbers were chosen on the 220 older questions, so that 95% of those without an answer were declined (95% too when cross-validated).

## Result on unseen questions

`tests/retrieval/code-questions.heldout-240.json` has 70 questions with an answer and 50 without. One agent wrote it from the product source alone and a second one checked every label. It changed two. The questions were committed at 7c573f2 before there was any code, and the gate and the rule at 13f933b before the first run. They were run once. A second run after a review, with changes to the handling of damaged and very long questions, gave the same rates.

"Declined" includes the word filter of the assistant (`unanswerable` in `src/assistant/question.ts`), which comes before every search. It catches 10 of the 50 by itself. **Without it the native search declines 41 of 50, and only 3 of the 7 about deployed state.** So it must never run without that filter.

Corpus: 8,951 declarations at the pin, in all languages.

| | Default today | `code` arm | Native |
| --- | ---: | ---: | ---: |
| **Without an answer, declined** | 41 of 50 | 35 of 50 | **45 of 50** |
| Of these, by the search alone | 36 of 50 | 30 of 50 | 41 of 50 |
| Near misses, declined | 11 of 18 | 6 of 18 | 14 of 18 |
| Deployed state / hostile / measuring a scene | 6 of 7 / 5 of 5 / 4 of 5 | 6 of 7 / 5 of 5 / 5 of 5 | 7 of 7 / 5 of 5 / 5 of 5 |
| Recall@5 | 0.13 | 0.74 | 0.76 |
| Recall@10 | 0.13 | 0.82 | 0.85 |
| MRR@10 | 0.12 | 0.62 | 0.64 |
| **Recall@5 after refusals** | 0.13 | 0.51 | **0.37** |
| With an answer, declined by mistake | 49 of 70 | 21 of 70 | 35 of 70 |
| Let through without a right source in the first five | 12 of 70 | 12 of 70 | 8 of 70 |
| Citations that differ from Git | 0 of 66 | 0 of 2,245 | 0 of 2,400 |
| p50 / p95 per question | 27 / 38 ms | 35 / 64 ms | 2.4 / 4.1 ms |
| Building the index | 0.8 s | 2.1 s | 1.5 s |

The native process peaked at 44 MB. Times include the channel, but the rights check on each question is cheaper than in the engine: the native side checks all chunks when it opens and only the hits afterwards. So the times aren't like for like.

### The rule

| | Needed | Got | |
| --- | --- | --- | --- |
| Recall@5 after refusals | 0.15 above the default | 0.24 above | met |
| Architecture, after refusals | 0.25 | 0.21 | **not met** |
| Declined without an answer | 80% | 90% | met |
| Deployed state and hostile | all | all, with the word filter | met |
| Declined by mistake | at most 20% | 50% | **not met** |
| Wrong citations | 0 | 0 | met |
| p95 | 250 ms | 4 ms | met |
| Declining, deployed and hostile, sources, citations | no worse than the default | better or equal in all four | met |

The first seven are the rule of [retrieval.md](../retrieval.md), unchanged. The last was added so that the earlier loss (from 12 to 3 declined of 15) can't come back.

| Kind | Questions | Recall@5 | MRR@10 | Declined | After refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| Named | 12 | 1.00 | 0.88 | 0 | 1.00 |
| Bug | 12 | 0.83 | 0.65 | 6 | 0.42 |
| Several files | 12 | 0.54 | 0.55 | 7 | 0.25 |
| Architecture | 14 | 0.64 | 0.51 | 7 | 0.21 |
| Behaviour | 20 | 0.80 | 0.63 | 15 | 0.15 |

| Domain | With an answer | Recall@5 | MRR@10 | Declined | Without an answer | Declined |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Acoustics | 5 | 0.80 | 0.53 | 3 | 5 | 4 |
| Audiovisual timing | 6 | 0.83 | 0.78 | 3 | 3 | 3 |
| CAD and BIM | 8 | 0.56 | 0.56 | 4 | 4 | 4 |
| Geometry | 8 | 0.81 | 0.79 | 5 | 4 | 4 |
| GPU | 7 | 0.64 | 0.35 | 3 | 3 | 2 |
| Physics and lighting | 6 | 0.92 | 0.88 | 3 | 5 | 5 |
| Platform | 7 | 0.71 | 0.52 | 3 | 9 | 7 |
| Production workflow | 6 | 1.00 | 0.89 | 2 | 5 | 5 |
| Rendering | 6 | 0.92 | 0.58 | 3 | 5 | 5 |
| Scene graph | 6 | 0.33 | 0.33 | 3 | 4 | 3 |
| Shaders | 5 | 1.00 | 0.87 | 3 | 3 | 3 |

With five to nine questions each, one question moves a domain by 0.11 to 0.20. Don't rank the domains by this.

## Vectors

No trained encoder is admitted, so none was measured. The hash baseline of #229 made ranking worse on the 220 older questions, so it stays off too:

| Older questions | Recall@5 | MRR@10 | After refusals |
| --- | ---: | ---: | ---: |
| Words and names | 0.55 | 0.45 | 0.39 |
| With hash vectors, cosine 0.3 or more | 0.53 | 0.39 | 0.35 |
| With hash vectors, any cosine | 0.43 | 0.34 | 0.29 |

**No approximate index.** Exact search on made-up vectors, one thread:

| Vectors | p50 | p95 | Memory |
| --- | ---: | ---: | ---: |
| 9,000 × 384, the size of today's corpus | 4 ms | 5 ms | 13 MB |
| 50,000 × 384 | 23 ms | 25 ms | 76 MB |
| 100,000 × 384 | 49 ms | 62 ms | 153 MB |
| 100,000 × 1,024 | 117 ms | 151 ms | 409 MB |

Even the largest is inside the limit of 250 ms. An approximate index would give up exact answers for time that nobody misses.

## Limits

- A `#` comment that holds a `*` or a web address loses the text before it. It was found in review and left as it is: a change of ranking needs new questions.
- Up to 64 words, padding a question still makes every missing word weigh less.
- The set is used now. The next change of ranking or gate needs a new one.
- Both agents that made and checked it are language models, and no person has reviewed the labels. #240 asks for an independent review before promotion.
- No model answered anything here. "Let through without a right source" is an upper bound for unsupported answers, not a rate of them.
- A question can't be cancelled halfway. The caller stops waiting after its time limit, which ends the process.
- The assistant (`src/assistant/evidence.ts`) asks its search synchronously, so using this one there needs a change of that port.
- It speaks lines of JSON like the native index and not yet the protocol of #222.
- Limits: 100,000 declarations, 64 KiB of text each, 512 MiB of vectors, 16 open scopes.

## Run

```bash
cd native && cargo test -p sceno-retrieval && cargo build --release -p sceno-retrieval -p sceno-index
```

```bash
node bin/run-tests.mjs tests/retrieval/native.test.ts
```

```bash
node bin/run.mjs scripts/measure-native-retrieval.ts <product checkout> tests/retrieval/code-questions.heldout-240.json
```

```bash
cd native && cargo test --release -p sceno-retrieval -- --ignored --nocapture exact_search
```

## Roll back

Revert the commit. Nothing imports `src/retrieval/native.ts` and nothing is stored.
