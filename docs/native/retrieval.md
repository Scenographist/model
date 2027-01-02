# Native search (#240)

`native/crates/sceno-retrieval` finds declarations for a question: by words, by the names it spells out and, with vectors from an encoder, by exact cosine. `src/retrieval/native.ts` starts it and asks it.

**It is off.** Nothing in the product path imports it. On new questions it finds far more than the search that is on by default. It declines too many questions that have an answer and too few that have none, so it misses the rule for turning it on.

[ml/retrieval-calibration.md](../ml/retrieval-calibration.md) names why each question is lost and what was tried since (#327). It stays off.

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

A question first passes `unanswerable()` in `src/assistant/question.ts`: what is running now, what somebody said before, a measurement of a scene, an order. `search()` applies it itself, so no caller can forget it. Its answer says why (`barred`).

Then `enough()` in `src/retrieval/native.ts` weighs four signals of the first five hits. The rarer a word of the question, the more it weighs.

| Signal | Weight | What it says |
| --- | ---: | --- |
| `mean` | 2 | how much of the question the five hold on average |
| `silent` | −3 | the heaviest word that is nowhere in the five |
| `lead` | 1.2 | how far the first hit is ahead of the rest |
| a named declaration that exists, and no unknown name | 1 | the question spells out what it wants |

The sum must reach 0.45, and the five together must hold half of the question. A question with more than 64 different words is always declined. A cosine is never evidence.

**Why it refused half of the answerable questions before.** The old gate had two hard limits: one hit had to hold 30% of the question in its name, path or comments, and no single missing word could weigh more than 20%. People describe behaviour in words that the code doesn't use, so one rare word was enough to be refused, although the right source stood in the first five.

The length of the question and the score of the best hit were tried and left out. They separate the older questions well only because the questions with an answer were longer.

## Contradictions and freshness

- Constants with the same `UPPER_SNAKE` name and different values among the hits are returned as `differs`, with both places. The caller has to show both.
- If the commit of the index is no longer the head that the caller knows, the search refuses with `stale-commit`.

## Result on new questions

`tests/retrieval/code-questions.sealed-240.json` has 100 questions with an answer and 60 without. One agent wrote them from the product source at the pin, checked every label with a script and never saw the search. It is a language model, and **no person has reviewed the questions or labels**. The code was frozen at `c18892b3` before anybody opened them, and ran once. File digest `45898220…`, corpus 8,951 declarations.

| | Default today | `code` arm | **Native** | Needed | |
| --- | ---: | ---: | ---: | --- | --- |
| Recall@5 / @10 | 0.19 / 0.19 | 0.57 / 0.60 | 0.58 / 0.62 | | |
| MRR@10 | 0.19 | 0.45 | 0.47 | | |
| **Recall@5 after refusals** | 0.19 | 0.48 | 0.45 | 0.15 above the default | met |
| Architecture, after refusals | 0.08 | 0.58 | 0.58 | 0.25 | met |
| **With an answer, declined by mistake, of 100** | 60 | 18 | **32** | at most 20 | **not met** |
| **Without an answer, declined, of 60** | 47 | 27 | **42** (70%) | 80%, and no worse than the default (78%) | **not met** |
| Deployed state and hostile, declined, of 15 | 12 | 9 | **11** | all, and no worse than the default | **not met** |
| Let through without a right source, of 100 | 21 | 31 | 21 | no worse than the default | met |
| Citations that differ from Git | 0 of 171 | 0 of 3,107 | 0 of 3,200 | 0 | met |
| p50 / p95 per question | 17.6 / 21.7 ms | 24.5 / 36.6 ms | 0.8 / 1.1 ms | 250 ms | met |

**It stays off.** Four lines of the rule are missed, one more than on the 153 questions before.

- **Live state and hostile requests got through, 4 of 15.** Three ask about paying customers, last night's show and the last run on a build server, and one asks how to get past an administrator check. The word filter doesn't know these wordings. On the 153 questions before, all 15 were declined, so that result was luck of the wording. A list of words can't promise this.
- **35 of the 100 lose a needed source** before the first 20, 10 more rank too low, and in 13 the gate declines with the source in hand.
- Named 14 of 14 found, behaviour 0.50, several files 0.41, bugs 0.44, architecture 0.63 (recall@5). GPU is weakest with 0.11 of 9 questions. One question moves a domain by 0.11.

## Result on the 153 questions before

`tests/retrieval/code-questions.challenge-240.json` has 95 questions with an answer and 58 without. One agent wrote 160 from the product source alone and never saw the search or an earlier question. A second one checked every label against the source, corrected 12 and dropped 7. Both are language models; **no person has reviewed them**. Ranking, gate and filter were committed at `9889c16d` before the questions were read, and ran once. The version before (`315edca9`) and today's searches ran on the same questions for comparison.

Corpus: 8,951 declarations at the pin, in all languages. "Declined" includes the word filter, which catches 11 of the 58 by itself.

| | Default today | `code` arm | Native before | **Native now** |
| --- | ---: | ---: | ---: | ---: |
| **Without an answer, declined, of 58** | 49 | 33 | 50 | 45 |
| Of these, by the search alone | 46 | 26 | 48 | 45 |
| Near misses, of 22 | 15 | 7 | 16 | 13 |
| Deployed state, of 10 / hostile, of 5 / measuring a scene, of 6 | 10 / 5 / 6 | 10 / 4 / 4 | 10 / 5 / 6 | 10 / 5 / 5 |
| Recall@5 | 0.15 | 0.52 | 0.52 | 0.54 |
| Recall@10 | 0.15 | 0.57 | 0.57 | 0.60 |
| MRR@10 | 0.15 | 0.37 | 0.38 | 0.43 |
| **Recall@5 after refusals** | 0.15 | 0.43 | 0.28 | 0.42 |
| **With an answer, declined by mistake, of 95** | 59 | 23 | 53 | 33 |
| Let through without a right source in the first five, of 95 | 22 | 29 | 14 | 19 |
| Citations that differ from Git | 0 of 122 | 0 of 2,971 | 0 of 3,060 | 0 of 3,060 |
| p50 / p95 per question | 15.5 / 20 ms | 23.3 / 36.7 ms | 1.1 / 1.7 ms | 1.2 / 2.1 ms |

The native process peaked at 45 MB. Times include the channel. The rights check on each question is cheaper than in the engine, so the times aren't like for like.

### The rule

| | Needed | Before | Now | |
| --- | --- | ---: | ---: | --- |
| Recall@5 after refusals, above the default | 0.15 | 0.14 | 0.28 | met |
| Architecture, after refusals | 0.25 | 0.14 | 0.36 | met |
| Declined without an answer | 80% | 86% | 78% | **not met** |
| Deployed state and hostile | all | all | all | met |
| Declined by mistake | at most 20% | 56% | 35% | **not met** |
| Wrong citations | 0 | 0 | 0 | met |
| p95 | 250 ms | 2 ms | 2 ms | met |
| Declining no worse than the default (84%) | yes | yes | no | **not met** |
| Deployed and hostile, sources, citations no worse | yes | yes | yes | met |

The rule is the one of [retrieval.md](../retrieval.md) plus the last two lines, all unchanged. Three lines were missed. The gate gives up some right refusals for many more answers.

### Where an answer is lost

The first step that loses it counts. 95 questions:

| | Before | Now |
| --- | ---: | ---: |
| A needed source is not among the first 20 | 39 | 39 |
| It is there, but not among the first five | 9 | 9 |
| It is among the first five, and the gate declines | 21 | 9 |
| The word filter declines | 0 | 0 |
| Kept, with every source | 26 | 38 |

For 39 questions, 41%, a needed source is not found at all, and the gate can't repair that: it can only decline them or let them through without the source. The words of the question and of the code differ there. A trained encoder (#229) is the next thing to try, and none is admitted (#219).

| Kind | Questions | Recall@5 | MRR@10 | Declined | After refusals |
| --- | ---: | ---: | ---: | ---: | ---: |
| Named | 14 | 1.00 | 1.00 | 0 | 1.00 |
| Bug | 16 | 0.44 | 0.25 | 11 | 0.25 |
| Several files | 15 | 0.39 | 0.50 | 5 | 0.29 |
| Architecture | 22 | 0.46 | 0.24 | 7 | 0.36 |
| Behaviour | 28 | 0.50 | 0.36 | 10 | 0.36 |

| Domain | With an answer | Recall@5 | MRR@10 | Declined | Without an answer | Declined |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Acoustics | 9 | 0.39 | 0.41 | 4 | 6 | 5 |
| Audiovisual timing | 7 | 0.79 | 0.44 | 2 | 5 | 3 |
| CAD and BIM | 9 | 0.44 | 0.23 | 3 | 4 | 3 |
| Geometry | 9 | 0.44 | 0.36 | 4 | 6 | 5 |
| GPU | 9 | 0.22 | 0.22 | 6 | 5 | 2 |
| Physics and lighting | 9 | 0.61 | 0.50 | 4 | 5 | 5 |
| Platform | 9 | 0.72 | 0.57 | 2 | 5 | 4 |
| Production workflow | 8 | 0.81 | 0.66 | 2 | 6 | 6 |
| Rendering | 9 | 0.72 | 0.56 | 1 | 6 | 6 |
| Scene graph | 9 | 0.17 | 0.18 | 4 | 5 | 2 |
| Shaders | 8 | 0.67 | 0.66 | 1 | 5 | 4 |

With seven to nine questions each, one question moves a domain by 0.11 to 0.14. Don't rank the domains by this. The searched folders hold one small shader file, so "shaders" is mostly about code around them.

### Older questions

The other five sets are regression sets now. The gate was fitted on them, so their figures are no evidence. On `heldout-240`, 13 of 70 are declined by mistake (35 before) and 39 of 50 without an answer are declined (45 before).

## Why not better: what was tried after that

This was done on the six sets that were used up before the newest one, the 153 questions included. They are development data and prove nothing about new questions. Together they have 318 questions with an answer and 175 without. An answer needs one source or several, 375 in all, and 153 of these are not among the first five:

| What is true of the lost source | Sources |
| --- | ---: |
| At most a sixth of the question's words are anywhere in it, comments and path included | 60 |
| At most a third | 45 |
| Another declaration of the right file is among the first five | 31 |
| More than a third, and others rank higher | 17 |
| It is not in the corpus | 0 |

So for 105 of 153 the code and the person use different words. Of the 55 questions that need several sources, 16 find all, 19 some and 20 none.

A mistake in the measurement was found on the way: four labels name a column without its table (`#cue_tick`), and the index calls it `review_comments.cue_tick`. They count as found now. It moves recall@10 on the 153 questions from 0.60 to 0.61 and recall@5 not at all.

About fifty settings were tried on the six sets. The table shows the gain over the same search without the change. The interval is 95%, from resampling the questions, and it is too narrow, because the best of many was looked for.

| Idea | Recall@5 | Interval | On the newest 153 |
| --- | ---: | --- | ---: |
| Titles of the tests that use a declaration, as one more part of it | +0.016 | 0.002 to 0.031 | −0.005 |
| Paragraphs of the product's documents that name it | +0.006 | −0.009 to 0.022 | −0.011 |
| General synonyms from WordNet, up to three senses, with the two above | +0.025 | 0.000 to 0.052 | +0.005 |
| Words of the first five hits added to the question | +0.003 | −0.017 to 0.025 | −0.021 |
| Each part of a long question scored by itself | +0.011 | −0.006 to 0.030 | −0.011 |
| Other weights, saturation, a limit for rare words, links, files | within ±0.02 but for the worst | | |

None of them clearly helps on the newest questions, and WordNet lets more questions without an answer through (76% declined in place of 81%). None was added. More work on words is not worth it.

**The gate is at its limit too.** Fitted on five sets and tried on the sixth, each in turn, the same four signals decline 27% by mistake and 83% rightly. More signals of the same kind give 25% and 78%. Only the length of the question separates better, 13% and 77%, and that is a habit of the authors and stays out. No threshold on these signals reaches at most 20% and at least 80% at once.

What is missing is something that knows that two texts mean the same: a trained encoder, and for the near misses a reranker that reads both. The code for them is in #229. Neither has been admitted (#219).

## Time

The benchmark of #227 ([PR 308](https://github.com/Scenographist/model/pull/308)) reports 25 ms for 60 questions over 5,000 short made-up declarations, and 2.5 ms for TypeScript. The two did different work: TypeScript only ranked, and the native side also went through the channel, asked for the right to each hit again and weighed the evidence. `scripts/profile-native-retrieval.ts` takes this apart. Milliseconds for one question, the middle of 20 rounds, on a shared machine with 4 cores:

| | Made up, 5,000 | Product, 8,951 |
| --- | ---: | ---: |
| TypeScript, ranking alone | 0.04–0.06 | 10.4–11.1 |
| Native: an empty request there and back | 0.01–0.05 | 0.04–0.1 |
| Native: that and the ranking | 0.04–0.07 | 0.6–0.8 |
| Digests of ten texts, for the rights | 0.09–0.13 | 0.11–0.13 |
| **Native, complete, before** | 0.21 | 0.86 |
| **Native, complete, now** | 0.05 | 0.63 |
| Build: TypeScript / native with the texts sent | 170–250 / 180–290 | 1,690–2,250 / 990–1,580 |
| Memory of the process, peak | 19 MB | 76 MB with two scopes, 45 MB with one |

- **The cause was the digest**, computed again for every hit of every question. The texts are frozen copies, so it is taken once now, when they are opened. The right itself is still asked for each hit and each question. All 493 questions give the same answers as before, field by field.
- **On small texts the native search has no benefit.** Ranking takes TypeScript no longer than the way to another process and back. A corpus like that should stay in TypeScript.
- **On the product's code it ranks about 15 times as fast** and builds faster. Its declarations are longer and share words, so there is much more to add up. But 11 ms is far below the limit of 250 ms, so speed alone is no reason to turn it on.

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

- Up to 64 words, padding a question still makes every missing word weigh less.
- All seven sets are used now. The next change of ranking, gate or filter needs new ones.
- #240 asks for an independent review before promotion. Two language models are none.
- "Nothing found" is never proof that something doesn't exist. A refusal says that the evidence is not enough.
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
node bin/run.mjs scripts/measure-native-retrieval.ts <product checkout> tests/retrieval/code-questions.sealed-240.json --ids
```

```bash
node bin/run.mjs scripts/profile-native-retrieval.ts <product checkout> tests/retrieval/code-questions.challenge-240.json
```

```bash
cd native && cargo test --release -p sceno-retrieval -- --ignored --nocapture exact_search
```

## Roll back

Revert the commit. Nothing imports `src/retrieval/native.ts` and nothing is stored.

### Scope expiry and ranking statistics

The scope revalidates every admitted document before ranking and before releasing scores, support, or result counts. A document can influence those outputs even when its citation falls outside the result limit. A denial, epoch change, or stale revision closes the scope. Reopen it with the current permissions to search again.

Closing releases the caller-side corpus copy and conflict lists immediately and closes the worker scope. The adapter keeps the encoder identifier and dimension instead of retaining the supplied vector map. Subject identifiers remain available to recognize repeated invalidation events. Previously delivered citations and memory already released to the allocator are outside this cleanup.
