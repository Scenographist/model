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

Pareto dominance compares each goal directly before calculating the weighted order. A layout must be as good on every goal and better by more than the existing tie tolerance on at least one to dominate another. The weighted ordering retains its tie precision and stable IDs. Tests cover three-way trade-offs, equivalent movements and the recorded brief proposal.

**Unknown is never yes and never a proof.** It has a reason: no scale, a door that nobody measured, an object that is only drawn (`measured: false`), a height or opacity that nobody gave, a line of sight that only grazes, a cue that waits for a person.

An answer without a layout says which of these it is:

| `status` | `open` | Meaning |
|---|---|---|
| `infeasible` | – | **proved**, and the conflict names the limit and the objects |
| `exhausted` | `unmeasured` | one layout surely breaks nothing, but something in it is not known. To measure it can decide |
| `exhausted` | `grid-tried` | every place of the grid surely breaks a limit. Between them nothing is proved. More tries change nothing; a finer grid can |
| `exhausted` | `budget` | the tries ran out before the grid did |
| `cannot-measure`, `stale` | – | the drawing has no scale, or another revision |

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

## Facts about a plan

`plan.facts` answers with what one revision of a route plan says, in metres (#224). It looks for nothing and proposes nothing.

| About | Facts |
|---|---|
| Room | bounds, area, the doors that open to it |
| Door | centre, clear width. The width is null if nobody measured the door |
| Solid | bounds, the rooms whose inside it shares, whether it lies wholly in one. To touch a room is not to be in it |
| Drawn route | length, the rooms at each point, whether doors join its two ends |
| Drawn route and a stated body | yes, no or unknown, with the tight place or what is in the way, and a reason for each unknown |

- The verdict about a body comes from the code that judges the `route` limit of a layout.
- The answer has the digest of the question, the scene and its revision. An older revision gives `stale`, a plan without a scale `cannot-measure`, and then no figure at all.
- `joined` says only that doors are there. It is null if an end of the route is in no room; the TypeScript judge refuses such a route.
- **Tests:** in 150 random plans the rooms, containment and areas are those of the exact polygons in `src/spatial/geometry/polygon.ts`, and in 150 others no yes or no about a route contradicts `assess`. Centimetres, millimetres, inches, feet, and a quarter turn with a move change no fact but the coordinates.
- **Time** for 20 rooms, 500 solids and 20 routes, with a new process each (20 runs, Xeon 2.10 GHz, 28 December): 11.4 ms p50, 12.7 ms p95; 77 kB in, 52 kB out. The exact reference takes 1.1 s for the rooms and 0.9 s for the routes.
- Not in it: any way between two points and lines of sight, which are limits of `layout.solve`; zones; and who may see the plan. The caller sends only what the reader may see.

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
- **A move that is too short:** in 250 random questions, 114 proofs that a limit cannot be met. At 60 places each (12 for a way), in all directions up to the longest move, the exact check of the reference finds the limit broken as well.
- **Damaged questions:** each value of a question that uses every kind of limit and goal is replaced by odd ones. There is always an answer or a refusal.
- **After an automated review**, which found 11 faults: two doors that touch were called too narrow, a solid under the floor blocked every way, touching solids overlapped by 1e-16 m, a line of sight left a room through its corner unseen, a solid that is only drawn could get a yes, and small questions could take minutes or gigabytes. Each has a test. The first four were also in the TypeScript reference, and are repaired there too. The reference still accepts a route outside every room. The reviewer's own checks were then run again: 12,000 random scenes against sampling, 59,400 lines through a corner, and 1,000 places that touch, without a wrong answer. A second automated review found the first two again, and three more: a field that is there twice silently replaced the first one, layouts kept all their witnesses and took 5 GB, and four broken versions of the code that no test noticed. All are repaired.
- 40 damaged versions of this code, all noticed by the Rust tests. The first run left 8 unnoticed, and the tests were made stronger.

- **What it misses:** 120 new rooms, tried place by place, and ten cases where the planner had no answer: [coverage.md](coverage.md).

These cases were written by the developer of the solver. They are not an independent qualification.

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
