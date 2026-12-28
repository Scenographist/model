# The native layout solver (#230)

`sceno-constraints` answers the question of [`findAlternatives`](../spatial/alternatives.md) faster, and adds cues. It gives permitted layouts, or proves that there is none, or says that it ran out of tries. It never edits a scene, and it is no certificate of safety or of accessibility.

The rules, statuses, ids, goals and proofs are those of the TypeScript reference. That page explains them. Here is only what differs.

## What a question can hold

| | |
|---|---|
| May change | an object slides in its zone; a cue starts between two ticks |
| Hard limits | passage for a stated body, drawn route, points that must be seen, separation, zone; for cues: window, one after another, no two that change one track at once |
| Always hard | locks, reach, zone of a moved object, no overlap of a moved object |
| Goals | path length, visible share, viewing distance, placement, movement, retiming |

A weight never buys a hard limit: a layout that breaks one is gone before the goals are looked at.

**Unknown is never yes and never a proof.** It has a reason: no scale, a door that nobody measured, an object that is only drawn (`measured: false`), a height or opacity that nobody gave, a line of sight that only grazes, a cue that waits for a person.

An answer without a layout says which of these it is:

| `status` | `open` | Meaning |
|---|---|---|
| `infeasible` | – | **proved**, and the conflict names the limit and the objects |
| `exhausted` | `unmeasured` | one layout surely breaks nothing, but something in it is not known. To measure it can decide |
| `exhausted` | `grid-tried` | every place of the grid surely breaks a limit. Between them nothing is proved. More tries seldom change it; a finer grid can |
| `exhausted` | `budget` | the tries ran out before the grid did |
| `cannot-measure`, `stale` | – | the drawing has no scale, or another revision |

That is five outcomes, and only the first two say something about the scene: proved feasible (`alternatives`), proved infeasible (`infeasible`), search exhausted, missing information (`unmeasured`, `cannot-measure`, `stale`) and unsupported (the question was refused, or it had to leave out a rule that the solver has no word for). `open` came with a later build of the same contract: an answer `exhausted` without it does not say why, and must not be read as `grid-tried`. How many tries failed is never a proof, also not 20,000 of them.

### Unknown, claim by claim (#24)

The same questions go to `src/spatial/routes` and to the Rust solver in debug and release. The answers were worked out on paper before: `contracts/native-compute/fixtures/layout-corpus.v1.json`, with the reason for each.

| What is not known | A way | The drawn route | Sight |
|---|---|---|---|
| Unit, or who vouches for the scale | unknown | unknown | unknown |
| Height of an obstacle across the room | unknown | unknown | yes, it is clear |
| the same, and a door that is too narrow | **no** | **no** | yes |
| Height of the body, under something that hangs | unknown | unknown | – |
| Height of a screen in the line | – | – | unknown |
| the same, and something high behind it | – | – | **no** |
| Height of the eye | refused | refused | refused |
| Width of the door | unknown | unknown | unknown |
| the same, and a case from wall to wall behind it | **no** | **no** | **no** |
| The body touches both sides of the door exactly | unknown | unknown | – |
| The line grazes the top of a screen | – | – | unknown |

A **no** beside an unknown rests only on what is known: it holds with every doubtful thing gone, and with the door anywhere on its wall. Without a scale there is no such proof, so everything stays unknown.

| Claim, both implementations | Right yes | Right no | Rightly unknown | Wrong yes | Wrong no | Missed |
|---|---|---|---|---|---|---|
| Clearance | 10 | 14 | 8 | 0 | 0 | 0 |
| Sight | 8 | 3 | 5 | 0 | 0 | 0 |

The Rust code first said unknown about the way with the case behind the door. Now it proves the no. In 4,800 random scenes with a door that nobody measured it never contradicted the exact reference. In about a quarter of those that the reference proves blocked it still says unknown, because it does not trust any drawn wall there.

If the work of the whole question is too much, it is refused with `WORK_BUDGET`, which is no answer about layouts.

## For a planner or a model that ranks

1. Send the question as text: `layout.solve`. Each layout comes with its id, moves, values, gains and witnesses. The answer names the question by the SHA-256 of its bytes.
2. Put the layouts in any order, and leave out what you like.
3. Send the same text and the order: `layout.confirm`. Every layout is checked again.

An id that is invented, moves that do not belong to it, or a layout that is not permitted is `NOT_FOUND`. The text of the refusal names each rule and the reason, for example `box-column (TOO_CLOSE)`. An order for another question is `STALE`. One bad entry refuses the whole order. So a model decides what is liked, and never what is allowed. An id from another question is checked anew, also if somebody puts the right digest: with more distance, less reach, a smaller zone, a lock, a larger column or a size that is only drawn, the old layout is `NOT_FOUND`.

`scripts/native_planner.py` does this from Python with the standard library only. `src/spatial/alternatives/native.ts` has the types.

## Where it differs from the reference

- Plain `f64` with bounds for its error in place of fractions. Overlap and containment are exact. A line of sight within 1e-9 m of an edge is `GRAZING_RAY`, where the reference may still decide.
- It looks for a way on a grid, and through the middle of doors and gaps. A way that it gives was checked as a swept body. "No way" needs a proof on cells that cover the whole floor. Between the two it says unknown, more often than the reference and never against it.
- Every point of a drawn route has to be in a room, and no cue may be listed twice.
- A field that is misspelt, unknown or there twice is refused, so that a limit cannot vanish by a typing error.
- The budget may be up to 1,000,000 and the grid up to 1,001 places a side. `complete` says that every place of the grid was tried, so `bestLoss` is the best **on that grid**.

## Evidence

- **By hand:** 18 Rust tests with answers worked out on paper: a locked object, a door of 0.89 m for a body of 0.9 m, an impossible distance, overlapping cues, unknown sizes, a goal of weight 1,000 against a hard limit, bad ids, cancelling.
- **Small cases by trying everything:** `scripts/native_planner.py` tries up to 14,883 layouts in whole millimetres, with rules of its own. The number of permitted layouts and the best loss agree in all 5 cases, and in a sixth nothing is permitted and the answer says so.
- **On paper:** ten layout questions in the same file, on a changed target, four equally good places, an impossible distance, a lock, an unknown height, a grid that was tried and tries that ran out. Turned round, the question has the same answer. TypeScript answers the eight that are within its budget, and the Python script counts the permitted places of those with distances only.
- **Against TypeScript:** 50 random questions have the same status, conflicts, ids, moves, values and gains. In 160 random scenes, a yes or no about ways, routes and sight never contradicts the exact reference.
- **A move that is too short:** in 200 random questions, 79 proofs that a limit cannot be met. At 60 places each (12 for a way), in all directions up to the longest move, the exact check of the reference finds the limit broken as well.
- **Damaged questions:** each value of a question that uses every kind of limit and goal is replaced by odd ones. There is always an answer or a refusal.
- **After an automated review**, which found 11 faults: two doors that touch were called too narrow, a solid under the floor blocked every way, touching solids overlapped by 1e-16 m, a line of sight left a room through its corner unseen, a solid that is only drawn could get a yes, and small questions could take minutes or gigabytes. Each has a test. The first four were also in the TypeScript reference, and are repaired there too. The reference still accepts a route outside every room. The reviewer's own checks were then run again: 12,000 random scenes against sampling, 59,400 lines through a corner, and 1,000 places that touch, without a wrong answer. A second automated review found the first two again, and three more: a field that is there twice silently replaced the first one, layouts kept all their witnesses and took 5 GB, and four broken versions of the code that no test noticed. All are repaired.
- 40 damaged versions of this code, all noticed by the Rust tests. The first run left 8 unnoticed, and the tests were made stronger. Of the parts that came with #341, 27 more, all noticed.

These cases were written by the developer of the solver. They are not an independent qualification.

## Does it find what there is? (#341)

`python3 scripts/layout-coverage.py --offline` answers this in about 20 seconds, with the standard library. `native/crates/sceno-constraints/tests/coverage.rs` asks the same in Rust. The references work in whole numbers and share no code with the solver. All scenes are drawn or written by the developer, so this is no independent qualification.

**The ten tasks without an answer.** In [pull request 300](https://github.com/Scenographist/model/pull/300) the planner gave a layout for 71 of 76 and for 77 of 82 tasks that have one. For none of the other ten was there anything to find: `sceno-ml plan-check` lets things move 3 m at most, and each of the ten needs more. The original labels are right and stay as they are. The [cases](../../contracts/native-compute/fixtures/layout-coverage/cases.v1.json) are frozen, and the [log](../../contracts/native-compute/fixtures/layout-coverage/corrections.v1.json) says for each one why, with the reach that it needs.

| Cases | Why nothing is allowed | Before | Now |
|---|---|---|---|
| 8, routes in order | the third stop has to get to the right of the second one, and that is 3.00 to 4.41 m away | `exhausted` | `infeasible`, proved |
| 2, something hidden | nothing that may move gets into the line of sight; at least 3.17 m | unsupported | unsupported; the script proves it with fractions |

With 7 m of reach all ten get a layout. The two counts do not change: 71 of 76 and 77 of 82 within 3 m is all that there is.

**A zone that is out of reach is now proved.** An object that has to get into a zone, and also has to be in its own, needs at least the way to the box around both, and to each side of a convex one.

**Places where something just fits.** The grid and the search look at places without a reason for them. If both find nothing, the solver now tries the places where an object is flush with a zone or another object, or at the distance that a limit asks for, and where a cue starts right after another one. For one object among things that are square to the axes, the nearest permitted place is one of these. The answer counts them apart, as `effort.edges`, with a budget of their own. The field is left out when they were not tried, so every answer that had a layout before is the same to the byte.

| Reference | Has a layout | Found before | Found now | Wrongly proved |
|---|---|---|---|---|
| One box, complete, 1,500 scenes in Rust | 856 | 777 | 856 | 0 |
| One box, complete, 600 scenes in Python | 383 | – | 383 | 0 |
| Two boxes, every place on half metres, 150 scenes | 98 | – | 94; 98 with 20,000 tries | 0 |

The four that are missed say `budget`, which is true. Of 644 scenes in Rust where nothing is permitted, 586 are proved, and the other 58 say that the search ran out. The best layout is 0.05 m farther than the nearest one for 95 of 100 scenes, and up to 4.3 m for a few: `alternatives` means permitted, and not the best there is.

**What is lost on the way to a ranker.** 30 scenes with two wishes that pull apart. On half metres there are 631 places that no other one beats in both. A place counts as kept if the list has one that is no more than 0.1 m worse in either wish.

| Stage | Kept of 631 |
|---|---|
| all layouts of the solver, up to 424 | 624 |
| the first 64 by loss, as version 1 sends them | 454 |
| 64 spread evenly from the least movement to the most | 593 |
| the first 24 by loss | 282 |
| 24 spread evenly | 432 |

**Lists that are longer than 64.** `scripts/wide_scorer.py` gives the compact ranker's score for a list of any length, in two passes over parts of it. The first adds up the mean of the whole list in whole numbers, so parts and order change no bit. The second scores with that mean. A digest over ids, permissions and numbers has to be the same in both. The scores agree with the model itself to 4e-16. The weights are random numbers: this shows that the arithmetic is right, and nothing about how good a choice is.

Measured on 28 December 2026 on 4 shared cores, in plain Python ([all numbers](evidence/layout-coverage-2026-12-28.json)).

| Candidates | Lists | p50 | p95 | Most memory | Numbers read in each pass | Same top five if parts are ranked one by one | Of the top five within the first 64 |
|---|---|---|---|---|---|---|---|
| 1 | 20 | 0.2 ms | 0.2 ms | 9 kB | 0.2 kB | 20 of 20 | all |
| 16 | 20 | 2.1 ms | 2.3 ms | 11 kB | 3.6 kB | 20 of 20 | all |
| 63 | 20 | 7.9 ms | 8.4 ms | 15 kB | 14 kB | 20 of 20 | all |
| 64 | 20 | 8.1 ms | 8.5 ms | 15 kB | 14 kB | 20 of 20 | all |
| 65 | 20 | 8.2 ms | 8.5 ms | 15 kB | 15 kB | 8 of 20 | 98% |
| 128 | 20 | 16 ms | 17 ms | 25 kB | 29 kB | 4 of 20 | 47% |
| 4,096 | 3 | 511 ms | too few | 342 kB | 918 kB | 0 of 3 | none |

**Decision: version 1 keeps its limit of 64, and no successor is proposed.** The loss is in which 64 are sent, and most of it goes away with a better choice of the same number. That choice is a change to the planner and to what a ranker was trained on, so it needs a measurement with the trained ranker first.

**For whoever runs it.** An answer that was `exhausted` can now be `infeasible` or `alternatives`, so recorded answers of an older build are not comparable. To go back, use the program of the commit before; nothing is stored. `effort.edges` is a new field: a reader that refuses unknown fields has to learn it.

## Speed

Xeon 2.80 GHz, one thread, two movable boxes, three goals. Native includes starting the program and reading the JSON. `scripts/native-layouts-benchmark.ts` makes the table.

| Case | Native p50 / p95 | Each layout | TypeScript, each layout |
|---|---|---|---|
| 3 solids, 800 layouts | 10.5 / 11.9 ms | 13 µs | 1.65 ms |
| the same with a way to keep free | 93.3 / 94.3 ms | 117 µs | 4.36 ms |
| 500 solids, 800 layouts | 34.6 / 35.0 ms | 43 µs | 132 ms (6 layouts) |
| 500 solids with a way, 200 layouts | 42.3 / 42.5 ms | 211 µs | 1,729 ms (2 layouts) |
| 3 solids, 200,000 layouts | 1,949 / 1,957 ms | 10 µs | not run |

With 500 solids the reference tried only a few layouts, so its start is shared by few and its time for each is too high by an unknown amount.

More tries find better layouts, up to a point. Two boxes with wishes, one seed:

| Budget | Best loss | Time | Peak memory |
|---|---|---|---|
| 400 | 0.324 | 0.01 s | 15 MB |
| 20,000 | 0.132 | 0.34 s | 15 MB |
| 200,000 | 0.110 | 3.8 s | 117 MB |
| 1,000,000 | 0.121 | 20.9 s | 571 MB |

The last row is worse than the one before: the search is a heuristic, and more tries do not promise a better answer.

## Limits

Objects slide and do not turn. Outlines are polygons with heights; there is no mesh against mesh and no stability. Proofs do not cover two movable objects that are in each other's way. A slanted side that touches another within rounding may count as an overlap: that refuses a place, and never proves that there is none. A plan has at most 1,000 rooms and 1,000 doors, a tick is at most 2^53 − 1, a limit about sight has at most 10,000 points and names at most 1,000 solids and one for each further point, and a goal about sight names at most 100. Work is bounded by steps, and a caller who needs a time limit ends the process. A caller through the process cannot cancel one request.
