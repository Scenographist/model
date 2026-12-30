# Embedding and reranking (#229)

`ml/src/scenographist_ml/retrieval` turns cleared records and questions into vectors, in batches, on this machine. `src/retrieval/embedding.ts` asks for them and checks the answer.

**No trained model has run.** None is admitted, and nothing here downloads one. What was tested is arithmetic without a model and a small network with made-up weights. Their quality figures say nothing about a trained encoder.

## Parts

| File | What it does |
| --- | --- |
| `embed.py` | What an encoder must be able to do and say about itself. `HashEncoder` is the baseline: words and letter groups, hashed. |
| `bert.py`, `wordpiece.py` | A real BERT encoder and cross-encoder in PyTorch, from safetensors files. It opens nothing without a permit. |
| `batch.py` | Batches, limits, checks, normalisation, and the cache in the store of #218. |
| `rerank.py` | Orders the first hits again. **Off by default**: without a scorer the order stays. |
| `capability.py` | `retrieval.embed`, the request and answer of a worker. |

`evidence` in every identity is `computed`, `fixture` or `model`. A result can't be passed on without it.

## What is bound to a vector

The identity holds name, exact revision, digests of weights, tokenizer and configuration, build, dimension, token limit, pooling and instruction. Its digest, the number type and the digest of the text are part of the cache key. A change of any of them computes again.

A real model needs a `Permit`, which session 3's signed grant (#219) is to supply: the exact files with size and digest, project, purpose, epoch, time and memory. Its list of trusted signers is empty today, so every real model is refused with `MODEL_NOT_ADMITTED`. Project, epoch and time are compared again for every request, before every batch and before the answer goes out. So one process with a real model serves one project at one epoch, and a new epoch needs a new permit.

The instruction of a model goes in front of questions only, never in front of documents.

## Limits that hold

- 5,000 texts per request, 32 rows and 16,384 tokens per batch with the padding, and a memory estimate that is checked before the batch runs.
- A text beyond the token limit is skipped and reported, or cut when the caller asks for that, and then listed as cut. Never cut silently.
- An empty text has no vector. Neither has one whose vector would be zero.
- A wrong shape, dimension or number type, NaN or infinity refuses the whole answer, on both sides.
- Cancelling and the deadline take effect between batches.
- The cache belongs to one project, epoch, use and encoder. A new epoch deletes it. A withdrawal during the work throws the result away.

## Candidates

Read from public model cards and configurations only. No weights were fetched.

| Model | Licence on its card | Size | Dimension | Tokens | Fits this code |
| --- | --- | ---: | ---: | ---: | --- |
| BAAI/bge-small-en-v1.5 at `5c38ec7c` | MIT | 133 MB | 384 | 512 | Yes |
| intfloat/multilingual-e5-small at `614241f6` | MIT | 471 MB | 384 | 512 | No, another tokenizer |
| ibm-granite/granite-embedding-small-english-r2 at `2ab6fa8e` | Apache-2.0 | 95 MB | 384 | 8,192 | No, ModernBERT |
| Alibaba-NLP/gte-modernbert-base at `e7f32e3c` | Apache-2.0 | 298 MB | 768 | 8,192 | No, ModernBERT |
| Qwen/Qwen3-Embedding-0.6B at `97b0c614` | Apache-2.0 | 1,192 MB | 1,024 | 32,768 | No, another network |
| nomic-ai/CodeRankEmbed at `3c4b6080` | MIT | 547 MB | 768 | 8,192 | No, and it needs code from its own repository |
| cross-encoder/ms-marco-MiniLM-L6-v2 at `233902d2` | Apache-2.0 | 91 MB | – | 512 | Yes, as reranker |

I would ask for `bge-small-en-v1.5` first. It is small, has a clear licence and runs in this code. Its limit of 512 tokens cuts long declarations, so `granite-embedding-small-english-r2` is the one to compare it with. A licence on a card is a claim and no review.

## Checked against others

- The network agrees with a second one, written in plain NumPy with 64-bit numbers and without padding, to 1e-5 in every row of a padded batch. So does the pair scorer.
- Word pieces come from Hugging Face's `tokenizers` 0.23.3, the last version before 1.0 and the line that the published models were built with. The earlier code of our own agreed on ordinary text and differed on 16,513 of 20,000 random Unicode texts, because Python's Unicode tables have another version. It is gone.
- **The version matters.** `tokenizers` 1.0.1 gives the same pieces for all 400 product files tried and others for 208 of the 20,000 random texts. So the version is part of the identity of every vector, and an update computes them again.
- `ml/tests/retrieval/parity.py` holds 2,000 made-up texts in eight kinds, and a test holds their tokens. An update that cuts differently fails it. Texts with other tokens than 0.23.3, of 250 each:

  | Kind | Version 1.0.1 | Our earlier code |
  | --- | ---: | ---: |
  | Plain, combining marks, composed letters, nine scripts, punctuation, words of 95 to 105 letters | 0 | 0 |
  | Invisible separators | 0 | 114 |
  | Characters added to Unicode in recent years | 48 | 142 |

- A cut text has the same tokens as with the published file's own truncation.

## Tokenizer files

A permit may name a `vocab.txt` or a `tokenizer.json`.

- A `vocab.txt` doesn't say whether the model keeps capitals. One that holds capitals is refused. It used to be read in lower case without a word, which gives a cased model wrong tokens.
- A `tokenizer.json` is read only when it asks for exactly BERT's arrangement. Another model type, normalizer, special token or template is refused with `TOKENIZER_REFUSED` and never ignored.
- Saved padding and truncation settings are refused. The embedding batch contract sets these limits. A template's advertised special-token IDs must agree with the vocabulary.
- `tokenizers` wants `huggingface-hub`, which it uses only to download. The lock leaves that package out, so `from_pretrained` can't work here.
- Text with half a surrogate pair is refused with `TEXT_REFUSED`.

## Speed

`python -m tests.retrieval.bench`, 4 CPUs (Xeon 2.1 GHz), declarations of the product. Nothing else ran at the time.

| Encoder | Rows per batch | Texts | Texts per second | Tokens per second |
| --- | ---: | ---: | ---: | ---: |
| Hash baseline | 32 | 2,000 | 2,972 | 2.47 M |
| Shape of bge-small, made-up weights | 1 | 64 | 9.8 | 4,868 |
| | 8 | 128 | 11.8 | 5,879 |
| | 32 | 256 | 10.0 | 5,024 |

Peak memory 1.09 GB for the network and 0.67 GB for the baseline. A bigger batch gains little here, because the four cores are busy with one long text already.

Almost all of these texts fill the 512 tokens: the fixture's word list is tiny, so it cuts words into far more pieces than a real one. **At the last speed the 9,000 declarations of the product would take 15 minutes.** The cache makes that a one-time cost per version of a text.

## Threat boundary

- Weights are safetensors only. Pickle, remote code and links are refused, and every file is read once and compared with its digest before anything is parsed.
- Text is data. Nothing in it is run or obeyed.
- The project comes from the authenticated frame of #222 and never from the request text.
- The question of a person is embedded and not kept. No word or trigram outlives the text it came from: nothing is cached for the whole process.
- The rights are checked at the start, before every batch, when a cached vector is used, and once more when the answer is ready. A record that ran out, was withdrawn, or was replaced in the same epoch means no answer at all, also when the vectors were there already (#325).
- A withdrawal may come from another thread. It never waits for a computation. A question alone doesn't depend on records, but it is refused when the epoch rises meanwhile.
- `rerank` gets texts and doesn't know where they come from. Its `check` has to raise when a right ends. It is asked before every batch and before the scores leave.
- Between the last check here and the use of the answer the rights can still change. The caller checks again before it releases anything (#293).

## Limits

- `src/retrieval/embed-worker.ts` asks the real process over the channel of #222 ([how](embedding-worker.md)). It is off, and only the baseline without a model answers.
- `HashEncoder` made search worse when it was tried with #240. It's a floor to beat and not a feature.
- Reranking has never been measured on questions, because no scorer is admitted.

## Run

```bash
cd ml && uv run --locked pytest tests/retrieval
```

```bash
node bin/run-tests.mjs tests/retrieval/embedding.test.ts
```

```bash
cd ml && uv run --locked python -m tests.retrieval.bench texts.json
```

## Roll back

Revert the commit. Nothing imports either side yet, and nothing is stored on disk.
