# What the layout solver misses, and long lists (#341)

```bash
python3 scripts/layout-coverage.py --offline
```

It needs Python 3.12 or later, no packages, and the program built in `native/`. `--torch`, with the Python of `ml/`, also runs the real set ranker. It takes about half a minute and ends with an error if a limit is missed. The rooms, lists and limits are in `contracts/native-compute/fixtures/layout-coverage/manifest.v1.json`, written and committed before the first run.

**Regression follow-up:** the measured coverage and timings below describe the earlier clipped-grid implementation. Re-run the frozen coverage benchmark and update its receipt before using those numbers as evidence for the revised search. The existing planner golden answers are not regenerated to conceal a loss of quality.

## The ten reported cases

[PR 300](https://github.com/Scenographist/model/pull/300) names ten tasks whose label says that an answer exists, and for which the planner has none. **None of the ten has an answer to the request that the planner got.** The request lets an object move by 3 m. The label is about a list of written edits, and those that are allowed move 4.0 to 5.9 m.

| | Cases | Class | Why no permitted move helps | Solver before | Solver now |
|---|---|---|---|---|---|
| Stops in an order | 8 | wrong expected label for this request, proved infeasible | the third stop has to stand right of the second, which is fixed. With its longest move it is still up to 1.41 m short, or level with it in one case | `exhausted` | `infeasible` |
| Something hidden from view | 2 | the same, and an operation that the solver does not have | no solid can get to the line of sight: one is 0.12 m short of it, two are lower than it | `alternatives`, and the gate refuses them all | the same |

None was a fault of the search, of its budget or of a tolerance. The proofs are in fractions and share no code with the solver. In the first group the solver was asked the right question and lacked a proof; it has it now. In the second it is never told the rule, because it has no word for "hidden". The gate of the planner checks that rule, so nothing wrong gets through, but the planner can only say `search-exhausted`.

The labels in the data set are not changed. They answer another question and are right about that. `corrections.v1.json` says, with a version, what the answer to this request is. Whoever counts the ten as failures of the planner should count them as right refusals.

## New rooms

120 new rooms that no other test uses. The reference tries every place in whole millimetres, with rules of its own.

| | Wide rooms | Narrow rooms, before | Narrow rooms, now |
|---|---|---|---|
| Rooms with an answer | 60 | 24 | 24 |
| Answered with the budget of the planner | 60 | 20 | **24** |
| Layouts that break a rule | 0 | 0 | 0 |
| Proofs that deny a place that is there | 0 | 0 | 0 |
| Best choices, by trying everything | 495 | 81 | 81 |
| kept with tries for the whole grid | 495 | 0 | 45 |
| kept with the 2,000 tries of the planner | 479 | 1 | 44 |
| kept in the 24 layouts that the planner takes | 188 | 1 | 24 |
| Regret, median / largest | 0 / 1.16 m | 0.02 / 0.07 m | 0 / 0 m |

A best choice is one that no other place beats on every goal. It counts as kept if a layout that is given is as good on every goal. Regret is what the best layout given loses on the sum of the goals.

- **A zone that is asked for** was not used to choose where to look. A zone of 1.4 m in a room of 8 m was met by luck. The original grid is retained, and the random-search range is clipped to the requested zone only when neither the unchanged layout nor that grid is permitted. Both implementations use the same search budget. This avoids moving the grid and losing an existing exact candidate.
- In narrow rooms the reference and the grid have different places, so not every choice can be kept. In wide rooms they have the same places, so a loss there has a cause: 16 choices are lost to the budget and 291 to the 24 places in the list of the planner.
- The largest regret, 1.16 m, is a room with two movable objects: 2,000 tries do not cover its 14,884 combinations.

These rooms showed the fault with the zones, and the same rooms measure the repair. The change was not adjusted to them, and there was no second try. A proof about the rule stands behind it: a place outside that box breaks the limit.

## Lists longer than 64

The set ranker sees each edit beside the mean of all allowed edits. So its order depends on the whole list.

| Way | Same as the whole list |
|---|---|
| Two passes: add up all, then score each with that mean | yes, bit for bit, in any order and any split |
| Chunks of 64, and the winners against each other | no |
| The 64 best by the wishes, then the ranker | no |

| List | Allowed | Top 3 kept: chunks | Top 3 kept: 64 best | Two passes p50 / p95 | Memory of the two passes | List as text | v1 |
|---|---|---|---|---|---|---|---|
| 1 | 1 | 20 of 20 | 20 of 20 | 0.8 / 1.0 ms | 22 kB | 115 B | answers |
| 16 | 7 | 60 of 60 | 60 of 60 | 2.5 / 2.9 ms | 54 kB | 1.8 kB | answers |
| 63 | 25 | 60 of 60 | 60 of 60 | 8.1 / 8.4 ms | 169 kB | 7.3 kB | answers |
| 64 | 29 | 60 of 60 | 60 of 60 | 8.3 / 8.6 ms | 173 kB | 7.4 kB | answers |
| 65 | 29 | 60 of 60 | 60 of 60 | 8.2 / 8.7 ms | 170 kB | 7.5 kB | `LIMIT_REFUSED` |
| 128 | 50 | 50 of 60 | 60 of 60 | 15 / 16 ms | 327 kB | 14.8 kB | `LIMIT_REFUSED` |
| 1,024 | 447 | **20 of 60** | **21 of 60** | 124 / 127 ms | 2.5 MB | 118 kB | `LIMIT_REFUSED` |

The numbers in the ranker are random, 20 seeds, and it has learned nothing. So this shows what can go wrong, and not how often it would with a trained ranker. The times are of plain Python in float64. The receipt is [layout-coverage.v1.json](evidence/layout-coverage.v1.json).

The real `CompactRanker` in float32, also with random numbers: two passes differ from one by at most 1.8e-7, and always keep the same top 3. Chunks keep 80% at 65, 93% at 128 and 78% at 1,024. Two passes take 2.7 ms at 1,024, the whole list at once 0.8 ms.

Also tested: an edit that is not allowed may hold anything, for it is never read. Equal scores go by id. The list has one digest for the scene, the rights, the edits and what is allowed. If a lock, a revision, the rights or an edit changes between the passes, the result is `STALE_REVISION` and no order.

## Decision

- **v1 stays as it is.** 64 is its limit, and 65 is refused.
- **A successor is worth making if the planner is to rank more than 64 layouts.** It has to use the two passes, or the whole list at once. The winners of chunks and a shortlist are not the same ranker. Whether the scores are good for long lists is another question: the data has at most 64 edits a task. That needs a ranker trained and measured on long lists, and it belongs to the owner of the ranker.
- **The cheaper gain comes first:** the planner drops 291 of 479 good choices when it takes 24 layouts, although v1 has room for 64. With 64 it would keep 280 in place of 188 (tried once, not in the receipt).

## Limits

Everything is synthetic, and the developer of the change wrote the reference too. So this is no independent qualification. The rooms have boxes that slide, distances and zones. They have no ways, sight or cues: those have their own checks in [constraints.md](constraints.md).

## Going back

Revert the commits. The proof and the range of the search are one place each in `sceno-constraints` and in `src/spatial/alternatives`. They have to go together, or the two implementations differ.
