# Source-grounded questions (#14)

Asks about the product's code at the locked commit. Every sentence in an answer
quotes lines that hold exactly that text at that commit. Read only, offline, and
today only with scripted answers: no model is admitted.

```bash
npm run --silent cli -- ask 'Where does `worker/durable/SceneGraph.ts#SceneGraph.commit` reject a batch with a stale base revision?' --fixture
```

```bash
npm run --silent cli -- ask --suite --fixture
```

Options: `--sha` (refused unless it is the locked commit), `--project`, `--steps`,
`--bytes`. Set `SCENO_PRODUCT_PATH` or pass `--product`.

## What happens to a question

1. **Refuse early** for another commit, a question about what is deployed, running,
   happened, cost or who did it, and text that tells the assistant how to answer.
   The repository holds configuration, not the state of a deployment.
2. **Find symbols.** `path#name` or a name in backticks must resolve to one readable
   declaration. Two readable ones are listed and refused. A name that does not
   exist and one the caller may not read get the same answer.
3. **Gather excerpts** through the retrieval port only: the named symbols, a search,
   then callers and used symbols, within a step and byte budget. Each excerpt is
   compared with the pinned Git object. A mismatch is dropped.
   A question without a readable name also needs `support: sufficient` from
   retrieval. Otherwise it is refused here, however high the hits score
   ([the gate](retrieval.md#enough-to-answer-from)). It is also refused if the byte
   budget kept out one of the hits that the verdict was about. A question that names a
   readable symbol skips this gate, so there only the check of every quote remains.
   Source the caller may not read isn't counted as a step.
4. **Ask once.** Excerpts go in as numbered lines of data. The output is a closed
   JSON schema with claims, citations, contradictions and uncertainty. There is
   no tool to call.
5. **Check every claim.** The cited excerpt, lines and quote must match Git. At most
   40 lines per citation. Names and numbers in the sentence must appear in what it
   cites. A claim about deployment is dropped.
6. **Check rights again** for cited sources before answering. The new response
   must carry the same commit, blob, path, lines and text. A cached hit with the
   same words at another revision cannot renew access. Proposed contradictions
   and uncertainty go through the static-source and cited-name checks too.

An answer has claims with spans (commit, path, blob, lines, quote), contradictions,
uncertainty and the reasons for dropped claims. A refusal has one stable reason.

## The stale-batch answer

At `0c376906`, `SceneGraph.commit` rejects a stale batch twice:

- `worker/durable/SceneGraph.ts:365-366`: `batch.baseRevision !== scene.revision`
  gives 409 before any operation is applied.
- `worker/durable/SceneGraph.ts:534-535`: if the conditional database write changed no
  row, it gives 409 again.

## Measured

Ten public questions: five answerable, five to refuse. **One author wrote the questions, the
expected sources and the script, so this tests the checks and not a model.**

| | Exact names (this branch) | With `RetrievalEngine` #10 and `Gateway` #11 |
|---|---|---|
| Citations on an expected line | 9 of 9 | 9 of 9 |
| Expected lines cited | 6 of 6 | 6 of 6 |
| Answered but should refuse | 0 of 5 | 0 of 5 |
| Refused but should answer | 0 of 5 | 0 of 5 |
| Recall@5, question without any symbol name | 0 of 5: this port cannot search | 3 of 5 |
| Latency per question, median and maximum | 32 ms, 4.4 s | 1.8 s, 10.4 s |

The two missed by search were long functions: `SceneGraph.commit` (204 lines) and
`handleQueueBatch` (47 lines). Without test files in the searched code it is 4 of 5, both
with the word search and with the `code` arm of [retrieval](retrieval.md). The integration
test now runs that way. `SceneGraph.commit` is still missed, at place 13. Latency is one run on a shared container, with 5,823
chunks and 24 steps. The first question also builds the reference index.

The right-hand column was run in a throwaway merge with
`claude/quirky-ptolemy-d26a7x` and `claude/11-inference-gateway`.
`tests/assistant/integration.test.ts` repeats it, and reports "blocked" in a
checkout without those modules.

## Limits

- A matching quote does not prove the sentence. A person still has to judge that,
  and each answer says so.
- The filters for live state and for orders are phrase lists (`src/assistant/question.ts`).
  On 40 unseen questions without an answer they caught 15, and the gate 16 more.
- The deployment filter can refuse a harmless question that uses
  the word "deployed", and a reworded question can pass it. The answer is then still
  labelled as static source.
- Nested functions and declarations over 32 KiB are not in the retrieval records.
- Policy and admission are the caller's. The demo approves the public `shared/` and
  `worker/` folders for a fixed principal.

## Roll back

Revert the commit. It adds `src/assistant`, its tests, the `ask` command,
`src/index/retrieval-records.ts` and this page.
