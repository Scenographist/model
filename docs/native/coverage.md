# What the layout solver misses, and long lists (#341)

```bash
python3 scripts/layout-coverage.py --offline
```

It needs Python 3.12 or later, no packages, and the program built in `native/`. `--torch`, with the Python of `ml/`, also runs the real set ranker. It takes about half a minute and ends with an error if a limit is missed. The rooms, lists and limits are in `contracts/native-compute/fixtures/layout-coverage/manifest.v1.json`, written and committed before the first run.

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
| kept with tries for the whole grid | 495 | 0 | 13 |
| kept with the 2,000 tries of the planner | 479 | 1 | 14 |
| kept in the 24 layouts that the planner takes | 188 | 1 | 14 |
| Regret, median / largest | 0 / 1.16 m | 0.02 / 0.07 m | 0 / 0.06 m |

A best choice is one that no other place beats on every goal. It counts as kept if a layout that is given is as good on every goal. Regret is what the best layout given loses on the sum of the goals.

- **A zone that is asked for** was not used to choose where to look. A zone of 1.4 m in a room of 8 m was met by luck. The original grid is retained, and the random-search range is clipped to the requested zone only when neither the unchanged layout nor that grid is permitted. Both implementations use the same search budget. An earlier version of this change also clipped the grid. That kept more best choices in narrow rooms (24 in place of 14, and no regret), but it moved the places of the grid, and the planner then missed an exact answer it had before. So the grid stays, and the price is the smaller gain here.
- In narrow rooms the reference and the grid have different places, so not every choice can be kept. In wide rooms they have the same places, so a loss there has a cause: 16 choices are lost to the budget and 291 to the 24 places in the list of the planner.
- The largest regret, 1.16 m, is a room with two movable objects: 2,000 tries do not cover its 14,884 combinations.

These rooms showed the fault with the zones, and the same rooms measure the repair. The change was not adjusted to them, and the second version was chosen for the recorded answers of the planner, not for these rooms. A proof about the rule stands behind it: a place outside that box breaks the limit.

## Lists longer than 64

The set ranker sees each edit beside the mean of all allowed edits. So its order depends on the whole list.

| Way | Same as the whole list |
|---|---|
| Two passes: add up all, then score each with that mean | yes, bit for bit, in any order and any split |
| Chunks of 64, and the winners against each other | no |
| The 64 best by the wishes, then the ranker | no |

| List | Allowed | Top 3 kept: chunks | Top 3 kept: 64 best | Two passes p50 / p95 | Memory of the two passes | List as text | v1 |
|---|---|---|---|---|---|---|---|
| 1 | 1 | 20 of 20 | 20 of 20 | 1.5 / 1.7 ms | 22 kB | 115 B | answers |
| 16 | 7 | 60 of 60 | 60 of 60 | 4.1 / 4.5 ms | 54 kB | 1.8 kB | answers |
| 63 | 25 | 60 of 60 | 60 of 60 | 8.3 / 12 ms | 169 kB | 7.3 kB | answers |
| 64 | 29 | 60 of 60 | 60 of 60 | 9.1 / 10 ms | 173 kB | 7.4 kB | answers |
| 65 | 29 | 60 of 60 | 60 of 60 | 11 / 16 ms | 170 kB | 7.5 kB | `LIMIT_REFUSED` |
| 128 | 50 | 50 of 60 | 60 of 60 | 14 / 16 ms | 327 kB | 14.8 kB | `LIMIT_REFUSED` |
| 1,024 | 447 | **20 of 60** | **21 of 60** | 105 / 153 ms | 2.5 MB | 118 kB | `LIMIT_REFUSED` |

The numbers in the ranker are random, 20 seeds, and it has learned nothing. So this shows what can go wrong, and not how often it would with a trained ranker. The times are of plain Python in float64. The receipt is [layout-coverage.v1.json](evidence/layout-coverage.v1.json).

The real `CompactRanker` in float32, also with random numbers: two passes differ from one by at most 1.8e-7, and always keep the same top 3. Chunks keep 80% at 65, 93% at 128 and 78% at 1,024. Two passes take 2.0 ms at 1,024, the whole list at once 0.7 ms.

Also tested: an edit that is not allowed may hold anything, for it is never read. Equal scores go by id. The list has one digest for the scene, the rights, the edits and what is allowed. If a lock, a revision, the rights or an edit changes between the passes, the result is `STALE_REVISION` and no order.

## Decision

- **v1 stays as it is.** 64 is its limit, and 65 is refused.
- **A successor is worth making if the planner is to rank more than 64 layouts.** It has to use the two passes, or the whole list at once. The winners of chunks and a shortlist are not the same ranker. Whether the scores are good for long lists is another question: the data has at most 64 edits a task. That needs a ranker trained and measured on long lists, and it belongs to the owner of the ranker.
- **The cheaper gain comes first:** the planner drops 291 of 479 good choices when it takes 24 layouts, although v1 has room for 64. With 64 it would keep 280 in place of 188 (tried once, not in the receipt).

## Limits

Everything is synthetic, and the developer of the change wrote the reference too. So this is no independent qualification. The rooms have boxes that slide, distances and zones. They have no ways, sight or cues: those have their own checks in [constraints.md](constraints.md).

## Going back

Revert the commits. The proof and the range of the search are one place each in `sceno-constraints` and in `src/spatial/alternatives`. They have to go together, or the two implementations differ.

## Session 14 comparison and contact fallback

#372 was merged into #321's feature branch. Its final search preserves the original lattice and the best recorded planner loss of 0.2. The exact heads of #372 and #375 both passed the 67-test planner replay. On the shared 24 feasible narrow rooms they retained 14 and five of 81 best choices, respectively, at the planner budget. Keep #321's integrated branch and use the exact-contact idea from #375 only at the end of an otherwise exhausted single-slide search. Up to 16 checks come from the unused grid allowance. The ordinary grid, random search, successful layouts, result schema and v1 planner cap retain their existing semantics. Every extra proposal goes through the same hard checks. The reported grid effort still describes the original lattice.

On #375's independently enumerated corpus, the selected branch previously found 378 of 383 feasible one-box scenes. The bounded contact checks found all 383. The two-box result stays at 96 of the 98 feasible scenes identified by the reference lattice and the other two report exhausted search. #375 found 383 and 94 on the same fixtures. None returned a broken layout or a proof that denied a witness. Independent fractions and `layout.confirm` checked each of the five recovered one-box layouts. One illustrative layout puts the box exactly against a stationary column at a translation of −3 m by +3 m. The 4.25 m reach still permits it. The previous solver reported `grid-tried` on this layout despite the independent witness.

| Worker on the same corpus | One-box recall | Two-box recall | One-box regret p50 / p95 |
|---|---:|---:|---:|
| #321 before the contact fallback | 378 / 383 | 96 / 98 | 4.92 / 46.96 mm |
| #375 alternate | 383 / 383 | 94 / 98 | 7.46 / 47.44 mm |
| #321 with the contact fallback | 383 / 383 | 96 / 98 | 4.82 / 45.44 mm |

The [matched corpus receipt](../../contracts/native-compute/fixtures/layout-coverage/session14/compare.json) records batch-mean latency distributions and the exact changed-question digests. The [full coverage receipt](../../contracts/native-compute/fixtures/layout-coverage/session14/coverage.json) preserves the ten-case correction log, the 120 narrow and wide rooms, and the set ranking samples. Eight reports are proved infeasible at 3 m. The two hidden-from-view cases have no supported native rule and remain behind the planner's independent check. The original labels were kept. The 120-room replay found 60/60 wide and 24/24 narrow rooms with a reference layout, with zero broken layouts or denied places. Narrow-room regret p95 was 42.7 mm and new-process latency p95 was 101.8 ms.

The larger-list replay used the same global masked mean and reproduced the whole-list score in float64. With the fixture `CompactRanker` in float32, the maximum difference was `1.79e-7` and every top three was kept. Shuffled order, invalid padding, equal scores, changed locks and stale revisions were checked. The table shows live traced Python allocations after one scoring call, its peak traced memory, and encoded input bytes. These measurements were taken on a shared AMD EPYC 9V74 CPU host and screen implementation costs without qualifying a workload for a new limit.

| List size | Valid | Top slots kept by chunk winners / total | Top slots kept by shortlist / total | Two-pass p50 / p95 (ms) | Live allocations | Peak bytes | Input bytes | v1 |
|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | 1 | 20 / 20 | 20 / 20 | 0.85 / 17.11 | 113 | 21,627 | 115 | answers |
| 16 | 7 | 60 / 60 | 60 / 60 | 10.69 / 200.87 | 161 | 53,699 | 1,844 | answers |
| 63 | 25 | 60 / 60 | 60 / 60 | 40.96 / 125.67 | 195 | 169,134 | 7,275 | answers |
| 64 | 29 | 60 / 60 | 60 / 60 | 22.44 / 66.51 | 198 | 172,625 | 7,393 | answers |
| 65 | 29 | 60 / 60 | 60 / 60 | 17.90 / 47.09 | 205 | 170,229 | 7,514 | refuses |
| 128 | 50 | 50 / 60 | 60 / 60 | 42.78 / 97.61 | 236 | 327,481 | 14,786 | refuses |
| 1,024 | 447 | 20 / 60 | 21 / 60 | 402.81 / 791.39 | 635 | 2,478,944 | 118,203 | refuses |

At 1,024 candidates the median best-score regret was 0.001241 for chunk winners and 0.011365 for the shortlist. V1's limit remains 64. Adoption of a successor depends on evidence from the ranker owner on longer representative candidate sets. Random-weight fixtures have no bearing on the quality of a trained ranking.

The selected source implementing this replay was `1986989ffdd99204940a1cdde0d4e7c35decd12f`, supported product `0c3769060f444938eb1e9a7a3e7d8a85b444665f`, release program SHA-256 `c7ac867e07f6b83dd55ea090126bede7579434b80b6c1938469621105c0636d6`. The comparison workers were #321 `91258d963e884ae5ed9e6bb8f06328c527a7667f` and #375 `b2784425a9156bdae86e346be577b20be07d8a6e`. Use the latter checkout's `scripts/layout-coverage.py` as the fixed oracle. The source and raw receipt identify the exact corpus and worker digests.

```bash
python3 scripts/layout-coverage.py --offline --torch --program native/target/release/sceno-native
python3 scripts/layout-coverage-compare.py --fixture-script <375-checkout>/scripts/layout-coverage.py \
  --alternate <375-program> --original <321-before-program> --program native/target/release/sceno-native
```

Revert the contact and ranking commits to restore the previous search. Neither change adds a dependency or modifies a label or planner limit.

## Paired retry of the two remaining layout misses

The fixed #375 reference gives feasible half-metre lattice witnesses for 98 of 150 two-object cases. Model main
`a45a6c4cb31b1f1bc0378f46db27598a70ca2650` finds 96 of those at 2,000 tries. The two other cases report budget
exhaustion. A retry at 4,000 still exhausts both. At 8,000 both yield layouts that pass the fractional reference and
`layout.confirm`. The two-object reference can establish feasibility where it finds a witness. Cases without a lattice
witness stay undecided by this reference.

| Case | Independent translations (x, z) in metres | Confirmed alternative at 8,000 tries |
| --- | --- | --- |
| 93 | (−3.75, +2.75), (0, −2.75) | `alt-fd13356f74d8` |
| 143 | (−0.75, +3), (+2.75, −1) | `alt-ca04d2a4f85c` |

The diagnostic records the independent witness, both question digests and the checked operation list. Replaying the
8,000-try answer against the original question returns `STALE` in both cases. This uses the same confirmation
operation as the Python planner before preview. The planner retains its existing default checks and search budget.
Higher-budget retries need representative coverage and latency evidence before adoption.

```bash
python3 scripts/layout-coverage-compare.py \
  --fixture-script <375-checkout>/scripts/layout-coverage.py \
  --program native/target/release/sceno-native --probe-budget 8000
```

The fixed oracle is [#375 at b2784425](https://github.com/Scenographist/model/tree/b2784425a9156bdae86e346be577b20be07d8a6e).
The two-object corpus digest is `e3f77b9ee467d815ef9bf09117dd97979bba14b72874bdf1f59d031da58a6ea8`.
The release worker had SHA-256 `a5403f851d31264f4a5f92ab0a1fb794a61f1dacb2ecedfbdb3605f0c369ea2e`.
The supported Product pin is `0c3769060f444938eb1e9a7a3e7d8a85b444665f`. The replay is synthetic and provides no
population-level qualification. Revert the diagnostic commit to remove the optional probe.
