# Engineering memory (#15)

`src/memory/` recalls verified repairs, failed approaches, tests, decisions, dependencies, known limitations, code facts, confirmed bugs, refuted explanations, wrong documents and reviewed pull requests. It returns candidates for a person to review. It can't apply a change, and results never contain a patch.

## From failure to recall

| Step | What must hold |
| --- | --- |
| Failing baseline | Every attempt failed, at the starting commit |
| Reviewed patch | The reviewer approved it and didn't write it |
| Result | Every attempt passed at the tested commit, with the same assertions |
| Independent reproduction | A third principal reproduced the same change in isolation |
| Admission | Approved, not expired, for this record, commit, reviewer and purpose |
| Generation | The active one, in the current epoch, names that admission |
| Applicability | Every file the finding depends on is unchanged |

The first four are checked once, when a record is added. A record that misses any of them is kept as a note, with the reasons, and is never recalled. Model output without an independent reproduction is always a note.

The last three are read from the authority on **every** query. This module stores no rights and grants none.

## What each kind needs, and what it shows

Every kind needs an independent reproduction and a third principal's review, except a decision that no model made: that needs the review only. `summary` holds the words of the author. `establishes` says what the evidence shows, and for a repair that is not that the explanation is right.

| Kind | Also needs | Returned as |
| --- | --- | --- |
| `repair`, `negative` | The chain above, ending in pass or fail | candidate, failed approach |
| `test` | A stable pass at the tested commit | candidate |
| `fact` | A statement on a topic, with quoted lines. The lines are read from Git when the record is added | candidate |
| `bug` | A stable failure at the tested commit, no change | candidate |
| `hypothesis` | The explanation, and the same stable failure before and after acting on it | failed approach |
| `document` | The wrong text, quoted, and a usable fact on the same topic that says otherwise | wrong document |
| `pull-request` | Number, head commit, and a stable pass at that head | candidate |

- **A passing test proves no sentence.** A model may write a fact with green runs and a reviewer. If the quoted lines aren't in the file, it stays a note. Only a fact, a document, a refuted explanation or a person's decision may carry a statement.
- **Contradictions.** Two usable statements on one topic with different values are both disputed, and so is what rests on one of them. So is a statement that repeats a refuted explanation. A replaced record no longer speaks. Only a fact or decision on the same topic replaces a statement, or a hypothesis that refutes it. A record is no answer once it or what it rests on aged out, its admission expired or its file wasn't passed in. It still disputes others, unless a statement with newer evidence meets one that aged out. Values are compared as written, apart from spacing: `10 mW` isn't `10 MW`. Topics are compared as text, so two names for one topic aren't noticed.
- **Age.** The five new kinds carry a date. Bugs and refuted explanations count for 90 days, facts, documents and pull requests for 180, dated decisions for 365. `maxAgeMs` changes that.
- **Why is it gone?** `standing` tells whoever keeps the memory which records are out and why: `not-admitted`, `admission-expired`, `file-changed`, `file-not-checked` (nobody passed in its version), `evidence-too-old`, `no-fact-against-it` or `rests-on-an-unusable-record`. It never mentions a record that the caller may not read, nor one that rests on it.

## When things change

- **Revoked.** The record is gone on the next query, along with every record that rests on it.
- **Replaced.** The newer repair is shown while it is usable. If it falls, the older one returns only if it is still approved in its own right.
- **Disputed.** If the same patch is recorded as working and as failing, both are shown as disputed and neither as an answer.
- **Rolled back.** An epoch lower than one already seen is refused.
- **Sealed task.** Nothing learned from it is recalled, even if it was sealed later.

## Restart

`MemoryCacheFile` saves the evidence and the highest epoch seen. The checkpoint lives outside the directory and names the only state the file may hold, so an older copy is refused. A crash during a save leaves one usable state.

## Product interface

`fromProduct` reads what the product's `LearningLoop.read` or `GenerationStore.read` returns. It has two gaps to fill from elsewhere, because `repair/v1` doesn't record them: the patch author and verifier (owner's qualification catalogue), and the files touched (the index from #9). Repairs without them are left out.

[Product PR #928](https://github.com/Scenographist/scenographist/pull/928) adds a restart-safe `VerifiedMemory`. Checked on 24 December 2026: its head `e95b0ab1` holds `memory-store.mjs`, and the pinned product commit does not. This module therefore assumes the product's memory **does not** survive a restart. If the product memory isn't rebuilt, there is nothing to recall.

## Checks

```bash
node bin/run-tests.mjs tests/memory/memory.test.ts tests/memory/kinds.test.ts tests/memory/product.test.ts
```

One test runs the product's real admission and generation modules, taken from Git objects at the pin. It is skipped unless `SCENO_PRODUCT_PATH` names a clone that holds that commit, so CI skips it.

## Limits

- The product's admission has no subject kind for the five new kinds. With the real authority none of them can be admitted yet, so they stay unusable.
- Reproduction, review and dates are what the record says. The admission covers the whole record, so whoever approves it answers for them.
- All repairs, keys and receipts are synthetic. No real repair has been admitted.
- Receipts are digests. This module doesn't open them.
- Restoring from a backup has been tested on temporary files only, by the author.
