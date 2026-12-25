# Engineering memory (#15)

`src/memory/` recalls verified repairs, failed approaches, tests, decisions, dependencies and known limitations. It returns candidates for a person to review. It can't apply a change, and results never contain a patch.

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
node bin/run-tests.mjs tests/memory/memory.test.ts tests/memory/product.test.ts
```

One test runs the product's real admission and generation modules, taken from Git objects at the pin. It is skipped unless `SCENO_PRODUCT_PATH` names a clone that holds that commit, so CI skips it.

## Limits

- All repairs, keys and receipts are synthetic. No real repair has been admitted.
- Receipts are digests. This module doesn't open them.
- Restoring from a backup has been tested on temporary files only, by the author.
