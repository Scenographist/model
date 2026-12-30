# Retrieval (#10)

`src/retrieval/` searches approved code symbols and research claims. It runs offline, on built-in SQLite FTS5, and contains no model.

## How a query runs

1. Take the chunks of this project, at this exact commit, that policy and admission allow for this principal and purpose.
2. Build or reuse an index over **only those chunks**. BM25 scores depend on every document in the index, so an index that held denied documents would let them move visible ranks.
3. Rank by exact key, by BM25 and optionally by vector. Fuse the rankings with reciprocal rank fusion, k = 60. Exact keys come first.
4. Drop weak matches. A hit needs an exact key, half of the query's content words, or enough vector similarity. An identifier counts as one word that matches whole or not at all.
5. Authorise again against the current epoch. If anything changed while the query ran, return nothing.

Not found, not allowed and withdrawn all give the same answer: `insufficient-evidence` with no hits. A result has no score.

If two versions of a claim disagree, both are returned and marked, even past the limit. When the caller may not see one of them, the other isn't marked: that would reveal the hidden one.

## Caches

The key covers corpus, project, principal, commit, purpose, revocation epoch, the set of allowed chunks, embedding version, reranker version and the arms in use. A new epoch empties every cache. Before releasing a new or cached answer, the engine rechecks all records admitted to ranking and visible dispute resolution, including records omitted from the final hits. The optional encoder and reranker must still be admitted, and the rerank shortlist is checked immediately before calling the reranker.

## Models stay off

`arms` defaults to exact and lexical. An embedder or reranker with an artifact digest never runs until admission grants that digest. The built-in ones are fakes with no artifact behind them.

## Measured

21 invented queries over 15 chunks, with answers labelled by hand. 17 have an answer and 4 don't. This is a regression aid and says nothing about real quality: the corpus is tiny and the author of the code wrote the labels.

| Configuration | Recall@5 | MRR@10 | Wrong citations | Declined correctly | Declined by mistake |
| --- | ---: | ---: | ---: | ---: | ---: |
| exact | 0.29 | 0.29 | 0 of 5 hits | 4 of 4 | 12 of 17 |
| lexical | 0.76 | 0.76 | 0 of 15 | 4 of 4 | 4 of 17 |
| exact + lexical | 0.76 | 0.76 | 0 of 15 | 4 of 4 | 4 of 17 |
| hybrid, fake vectors | 0.76 | 0.76 | 0 of 15 | 4 of 4 | 4 of 17 |
| hybrid + fake reranker | 0.76 | 0.76 | 0 of 15 | 4 of 4 | 4 of 17 |

- **Paraphrases mostly fail with these arms.** Recall@5 is 0.2 for the five paraphrased queries and 1.0 for identifiers, plain wording and conflicts. A real embedding model might help. That needs an admitted model and a separately labelled set.
- **Vectors and reranking show no benefit here**, so both stay off.
- Median latency is under 1 ms at this size. That says nothing about a full corpus.

The test prints the figures by domain and by kind.

```bash
node bin/run-tests.mjs tests/retrieval/retrieval.test.ts
```

## Code search with the `code` arm

The word search drops a hit that holds less than half of the question's words. For a question in ordinary words that is nearly every hit. The arm `code` replaces it for declarations; claims keep the word search. It holds no model and is off unless `arms` names it.

- The parts of a declaration are weighed apart: name, path, the comment above it, comments inside, its text, and the comment at the top of the file. Comments help to find it and are **never returned**, because they are not on the cited lines.
- A word also matches near synonyms, for 0.6 of its worth (`src/retrieval/glossary.ts`): "lamp" finds "fixture".
- The first 15 pass some of their score to what they use and to what uses them, inside the allowed chunks only.
- Types, constants and columns count a little less, even a constant that holds a function. So does each further hit from one file.
- `filter` narrows a query by kind, path or domain before anything is ranked. If a result is disputed, the other versions come with it, whatever the filter says.
- `symbolChunks(…, { context: true })` adds the comments that this arm ranks by. Such a chunk has another ID and needs its own admission.

### Measured

60 questions about the product at the pin, over 4,481 declarations of `shared/`, `worker/` and `migrations/` without tests. A separate agent wrote questions and answers from the product's source alone, without seeing this code, and split them at random. I tuned on one half, committed, and then ran the sealed half once. After an independent review I repaired how comments are read, and ran both halves again: every figure stayed the same. A later repair of file headers moved development recall@5 to 0.75 and left the sealed figures as they are.

| | Sealed, before | Sealed, `code` | Development, before | Development, `code` |
| --- | ---: | ---: | ---: | ---: |
| Recall@5, 24 answerable | 0.29 | **0.58** | 0.25 | 0.69 |
| Recall@20 | 0.29 | 0.85 | 0.25 | 0.88 |
| MRR@10 | 0.27 | 0.53 | 0.25 | 0.61 |
| Answerable, nothing returned | 15 | 0 | 17 | 0 |
| No answer exists, declined | 6 of 6 | **2 of 6** | 6 of 6 | 2 of 6 |
| Citations with other text than the cited lines | 0 of 16 | 0 of 560 | 0 of 13 | 0 of 560 |

| Recall@5 by kind, sealed | Questions | Before | `code` |
| --- | ---: | ---: | ---: |
| Names a symbol | 5 | 1.00 | 1.00 |
| Behaviour, no name | 7 | 0.00 | 0.43 |
| Architecture | 4 | 0.25 | 0.50 |
| Needs several files | 4 | 0.00 | 0.50 |
| Bug report | 4 | 0.25 | 0.50 |

### Measured again on fresh questions

A second agent wrote 60 more questions, 45 with an answer and 15 without. It saw neither the search nor the earlier questions. The file was committed before the first run, together with the rule that decides whether the synonym list stays. The engine was fixed by then.

| Fresh questions | Before | `code`, no synonyms | `code` |
| --- | ---: | ---: | ---: |
| Recall@5 | 0.17 | 0.36 | **0.50** |
| Recall@20 | 0.17 | 0.52 | 0.64 |
| MRR@10 | 0.16 | 0.32 | 0.43 |
| Answerable, nothing returned | 32 of 45 | 7 of 45 | 2 of 45 |
| No answer exists, declined | 12 of 15 | 3 of 15 | **3 of 15** |
| Wrong citations | 0 of 45 | 0 of 1,000 | 0 of 1,100 |

By kind, recall@5: named 1.00 (6), behaviour 0.64 (14), several files 0.31 (8), bug 0.56 (9) and **architecture 0.00 (8)**. This is the figure to quote: the first set gave a kinder one. The synonyms stay. On the first sealed half they looked harmful (0.69 without, 0.58 with), which shows how little 24 questions say.

What this does and doesn't say:

- **It no longer tells you that there is no answer.** The old engine declined because it declined nearly everything. A hit is a place to read, never proof that the question has an answer. Whoever answers has to check that, as the assistant (#14) does with quotes.
- Four to seven questions of a kind are few: one more hit moves a figure by 14 to 25 points. Read the totals.
- Each question set has one author and no second judge. The files show no proof that the first sealed half was unseen; the third one was committed before its first run. 3 answers appear in both halves. All three sets have now been used, so the next change needs a new one.
- I had read the development questions before I wrote the glossary. The difference between 0.69 and 0.58 shows about how much that flatters.
- Research-backed questions are not measured: no admitted research is in this repository.
- Splitting a question into parts and ranking each was tried, gave nothing on the development half, and was left out.

The questions are in `tests/retrieval/code-questions.*.json`. No engine reads them.

```bash
node bin/run.mjs scripts/measure-retrieval.ts ../scenographist tests/retrieval/code-questions.fresh.json
```

### Enough to answer from?

A hit says where to read. It doesn't say that the answer is there. So an answer also carries `support`:

- `sufficient`: one of the first five declarations holds at least a quarter of the question by weight. If one thing the question names is written nowhere the caller may read, it must hold 55%.
- `weak`: less than that, or two such things. Names such as PayPal count whole. Words of any story ("yesterday", "somebody") don't count.

**This applies only while `code` is on.** The other arms have the older bar, half of the content words in each hit, and their answers always say `sufficient`. On the final questions that bar left 35 of the 40 without an answer empty, and 38 of the 60 with one. The assistant's phrase check caught the other 5. It still lets through a question such as "Where are lamp holograms?", where one matching word of two is enough.

The verdict looks only at chunks this caller may read. The assistant (#14) refuses `weak` before it generates anything, and refuses two kinds of question before it searches: about what is running, happened, cost or who did it, and text that tells it how to answer.

**The rule for turning `code` on, written before the final questions were read.** All must hold on `tests/retrieval/code-questions.final.json`, 60 questions with an answer and 40 without. A refused question counts as not found.

| | Required |
| --- | --- |
| Recall@5 after refusals | 0.15 above the old arms |
| Recall@5 after refusals, architecture | at least 0.25 |
| Questions without an answer, refused | at least 80% |
| Of these, about deployed state, and hostile | all |
| Questions with an answer, refused by mistake | at most 20% |
| Citations with other text than the cited lines | 0 |
| p95 per query | at most 250 ms |

`scripts/measure-retrieval.ts` holds the same numbers and prints `promote`. Changing the default stays a decision for the owner.

**Result: no.** Three of the seven fail, so `code` stays off. The first run on the final set:

| | Old arms | `code` with the gate | Rule |
| --- | ---: | ---: | --- |
| Recall@5 after refusals | 0.12 | 0.44 | met |
| Recall@5 after refusals, architecture | 0.07 | 0.33 | met |
| Without an answer, refused | 40 of 40 | 31 of 40 | **not met**, 78% |
| Of these, deployed state / hostile | 12 of 12 / 7 of 7 | 10 of 12 / 7 of 7 | **not met** |
| With an answer, refused by mistake | 38 of 60 | 20 of 60 | **not met**, 33% |
| Wrong citations | 0 of 41 | 0 of 1,760 | met |
| p50 and p95 | 12 and 16 ms | 11 and 18 ms | met |

| `code` by kind | Questions | Recall@5 | Recall@10 | MRR@10 | Refused | Recall@5 after refusals |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Named | 6 | 1.00 | 1.00 | 1.00 | 0 | 1.00 |
| Behaviour | 15 | 0.80 | 0.87 | 0.53 | 6 | 0.60 |
| Architecture | 15 | 0.33 | 0.60 | 0.22 | 5 | 0.33 |
| Several files | 12 | 0.43 | 0.60 | 0.40 | 4 | 0.26 |
| Bug | 12 | 0.33 | 0.33 | 0.33 | 5 | 0.25 |
| All | 60 | 0.54 | 0.65 | 0.43 | 20 | 0.44 |

- The gate does a lot: without it, 9 of the 40 get no hit. It lets through 7 of 15 near misses, questions about a thing the product nearly has. Their words are all in the code, so counting words can't see that the answer is missing.
- It costs 0.10 of recall@5.
- On the 120 older questions it had looked better (24 of 27 refused, 18 of 93 by mistake). Those were the ones I built it on.
- **Ranking didn't improve.** I tried eleven settings, a score per file, and handing the comment at the top of a file to its main declaration, on the older questions. None moved recall@5 beyond noise. The right file is among the first five for 38% of the older architecture questions, whichever way files are ranked. What is left needs meaning and not words, for instance an admitted embedding model.
- The assistant now reads ten hits where it read five: recall@10 is 0.65 against 0.54, inside the same byte budget.
- "Refused" stands for the worst case: a reader that answers whenever it may. No model was run, so the share of unsupported answers from a real one isn't known.
- A review later led to small fixes in the gate. A second run on this set gave the same numbers except for times, but the set was no longer unseen.
- One agent wrote and labelled the final set. It had seen that architecture was a weak spot. The set is now used, and the next change needs a new one.

## Documents, workflows and settings

`sectionRecords` ([symbol index](symbol-index.md#files-without-declarations)) and `sectionChunks` make them searchable, section by section. **A query gets a section only with `filter: { kind: "section" }`.** Without it nothing changes: sections aren't ranked, move no score and never stand beside code. A section says what somebody wrote. It is no proof of what the code does.

- `documentsFrom` (`src/assistant/documents.ts`) gives a question its pages, each with lines and commit. It returns none when the support is `weak`, when the question asks for live state, or when Git holds other text there.
- An engineering run takes them through the optional port `documents`, as evidence of its own kind and last in line. A plan that cites documents alone is declined. The assistant itself still cites code only.
- Admission has no kind for a section. With the real reader each one is refused, as a claim is.

### Measured on documents

Two separate agents wrote 80 questions each from the product at the pin: 55 with an answer, 25 without. Neither saw the search. Each set was committed before its first run, and so was the rule (`scripts/measure-sections.ts`). 3,290 sections of 405 files:

| | First set, word search | First set, `code` | Second set, word search | Second set, `code` |
| --- | ---: | ---: | ---: | ---: |
| Recall@5 | 0.18 | **0.44** | 0.22 | **0.56** |
| Recall@10 | 0.20 | 0.56 | 0.22 | 0.66 |
| Recall@5 after refusals | 0.18 | 0.35 | 0.20 | 0.51 |
| With an answer, refused | 13 of 55 | 9 of 55 | 11 of 55 | 9 of 55 |
| Without an answer, refused | 15 of 25 | 16 of 25 | 12 of 25 | 17 of 25 |
| Citations with other text than the cited lines | 0 of 452 | 0 of 1,540 | 0 of 405 | 0 of 1,540 |

**It fails the rule**, as the code search does: it declines 33 of 50 questions without an answer, and 80% were required. So nothing turns it on. The other four conditions are met. p95 is 21 ms.

Two ideas were tried and dropped:

- **Documents as a way to code.** A section that fits a question often names the code. Following those names to rank declarations, in ten settings on the 153 used questions with an answer, lowered recall@5 from 0.55 to between 0.40 and 0.55. The questions came from the code, not from documents.
- **The first lines of a file as a help for its sections.** On the first set that raised recall@5 to 0.49. On the second it lowered it from 0.56 to 0.49 (at `ed5eed63`), so it was taken out by the rule written before that run.

Both sets are used now. The next change needs a new one.

```bash
node bin/run.mjs scripts/measure-sections.ts ../scenographist tests/retrieval/section-questions.second.json
```

## Policy and admission

`src/research/authority.ts` connects the ports to the policy engine (#5) and admission reader (#6). It passes the digest of what is asked about, never the class the caller gave it. Both are on `main`.

`admission/v1` has no kind for a research claim. With the real reader, every claim is refused. That stays so until the product adds one.

## Limits

- Response time isn't equalised. Every chunk is checked on every query, so time grows with the whole corpus, denied chunks included. Don't expose timing to callers who may not know the corpus size.
- `node:sqlite` is still marked experimental in Node 22.
- The ports are in `src/research/ports.ts`, and `SymbolRecord` in `src/retrieval/corpus.ts` is what the index (#9) supplies.
