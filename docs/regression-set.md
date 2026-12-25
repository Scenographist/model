# Public regression set

Sixty questions with known answers, four in each of fifteen areas. Run a system on them before and after a change to see whether it got worse. The set is `src/evaluation/regression/`; the readable copy is `contracts/evaluation/regression-set.json`.

**It cannot show that a model is good.** One session wrote the questions, the answers and the references, and everything is public. Every case is registered as `public`, so the split and qualification rules refuse it as evidence. No independent or held-out tasks exist yet.

## Use it

```bash
node bin/run.mjs scripts/regression-set.ts --prompts
```

prints the questions without answers. Save the answers as `{"<id>": {"status": "completed", "output": "..."}}`, or `"refused"` with the code as output. Then:

```bash
node bin/run.mjs scripts/regression-set.ts --score answers.json
```

The result has one row per area and per risk. A question without an answer counts as skipped and stays in the denominator. An answer with an unknown status or without text fails as `malformed-response`. There is no overall score, because the areas do not measure the same thing.

## What each case holds

| Field | Meaning |
| --- | --- |
| `id`, set version and start commit | Stable. Change a question, an answer or a tolerance only with a new version |
| `input` | The whole question |
| `expected`, `scoring` | The answer and the rule that compares it |
| `requiredEvidence` | Files the answer has to rest on, or `prompt` |
| `provenance` | Where the facts come from |
| `risk` | What a wrong answer could lead to: `low`, `medium`, `high`, `critical` |
| `split` | Always `public-smoke` |
| `reference` | The second way to the answer |

## References

Each answer was written by hand. A reference then finds it another way and a test compares the two.

| Reference | Cases | Runs in CI |
| --- | ---: | --- |
| `computed`: from the numbers in the question | 20 | yes |
| `catalogue`: from the connector catalogue | 6 | yes |
| `product`: from the pinned product source | 29 | only with `SCENO_PRODUCT_PATH`, otherwise shown as skipped |
| `none`: the right response is to decline | 5 | nothing to run; no program shows that evidence is absent |

A reference guards against slips. It comes from the same author, so it is no independent review. Version 1.0.0 showed it: one answer named the development queue instead of the production queue, and its reference read the same wrong section. Another agent found that by hand. Version 1.1.0 corrects it.

## Results so far

| Answers | Passed |
| --- | ---: |
| References, with the pinned product | 55 of 55; 5 have none |
| The wrong control of every case | 0 of 60 |
| Declining everything with `no-evidence` | 2 of 60 |

No model has been run on the set.

## Limits

- Four cases per area show a break. They are far too few for a rate.
- All cases are short questions. None asks for a patch, a drawing or a long plan.
- Some answers, such as line numbers, belong to one product commit. When the pin moves, the product test names the cases to renew.
- Models may have seen this repository. A good score can be memory.

## Undo

Revert the commit. Nothing else stores this format.
