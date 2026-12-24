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

The key covers corpus, project, principal, commit, purpose, revocation epoch, the set of allowed chunks, embedding version, reranker version and the arms in use. A new epoch empties every cache. A cached answer is still authorised again before it is returned.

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

- **Paraphrases mostly fail.** Recall@5 is 0.2 for the five paraphrased queries and 1.0 for identifiers, plain wording and conflicts. A real embedding model might help. That needs an admitted model and a separately labelled set.
- **Vectors and reranking show no benefit here**, so both stay off.
- Median latency is under 1 ms at this size. That says nothing about a full corpus.

The test prints the figures by domain and by kind.

```bash
node bin/run-tests.mjs tests/retrieval/retrieval.test.ts
```

## Policy and admission

`src/research/authority.ts` connects the ports to the policy engine (#5) and admission reader (#6). It passes the digest of what is asked about, never the class the caller gave it. Neither is on `main` yet, so the test against the real engine is skipped until then.

`admission/v1` has no kind for a research claim. With the real reader, every claim is refused. That stays so until the product adds one.

## Limits

- Response time isn't equalised. Every chunk is checked on every query, so time grows with the whole corpus, denied chunks included. Don't expose timing to callers who may not know the corpus size.
- `node:sqlite` is still marked experimental in Node 22.
- The adapters to #9 (symbols), #5 (policy) and #6 (admission) are not written, because those modules aren't available yet. The ports are in `src/research/ports.ts` and `SymbolRecord` in `src/retrieval/corpus.ts`.
