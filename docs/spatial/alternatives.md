# Layout alternatives (#35)

`findAlternatives(problem)` returns permitted layouts that meet every hard limit, ordered by goals. It is advisory and never edits a scene.

A faster solver with the same rules, and with cues, is in [docs/native/constraints.md](../native/constraints.md). Nothing calls it yet, and this one stays the reference.

## Hard limits and goals are different things

| Hard | Goal |
|---|---|
| locks, zones and reach of each object | path length |
| no overlap | visible share, counted by eye and point |
| separation | viewing distance against a preferred one |
| passage or drawn route for a stated body | placement against a preferred place |
| points that must be seen | total movement |

A failed limit removes the layout. It is never turned into a penalty. An answer of "unknown", such as an unmeasured door, also removes it and is reported as unknown.

Each goal has a weight and a scale in its own unit. The loss is Σ weight · value / scale; for a share, the value is 1 − share.
Only layouts without hard failures enter the Pareto comparison. A layout leaves the front when another is at least as good on every goal and better by more than the existing tie tolerance on at least one. Allowing a small regression on each goal can create a cycle and remove all three layouts in a near tie. The weighted loss still uses its existing tie tolerance, and ties go by id. The id is a digest of the moves.

## Results

| Status | Meaning |
|---|---|
| `alternatives` | at least one layout passed the independent check |
| `infeasible` | **proved**: no permitted move can meet the limits. The conflict names the limit, the objects and the argument |
| `exhausted` | the budget ran out. A layout may still exist |
| `cannot-measure` | the drawing has no scale |
| `stale` | the question is about another revision |

### What counts as proof

- A solid only takes room or sight away. If a passage, route or sightline is a proven "no" with every movable object removed, it is "no" wherever they stand.
- An object stays inside its zone, and the distance to a convex obstacle is largest at a corner of the zone. If that is too little, no place is far enough.
- A distance grows by no more than the way that is moved, by one object or by both together. If two convex objects overlap, the shortest way out is spent first. So a longest move that is too short is proved.
- A convex object that may move by less than half its width covers its middle at every place it can reach. If that middle alone blocks a way, a route or a line of sight, no place helps.
- A zone that is asked for and is further away than the longest move is out of reach. The way to the box around it is what counts.
- A locked object that is also listed as movable, fixed objects that are too close, and an object larger than the zone a limit asks for are direct contradictions.
- An object larger than the zone it may move in stays where it is. That alone is no contradiction, and the proofs count it as fixed.

Anything else is `exhausted`, not `infeasible`. The proofs cover two movable objects only where their longest moves are too short together, and not where their zones are too small together.

## Method

Three candidates are compared: the unchanged layout, a deterministic 7 × 7 grid per object with the smallest moves first, and a seeded search.
The last two get the same number of tries. Neither looks outside the box around a zone that is asked for. Half of the search looks anywhere in the zone; half looks ever closer to the best layout so far.
`check.ts` judges every layout from its geometry and is not told where it came from. The limit is a count and not a time, so that results repeat on any machine.

## Measured

`node bin/run.mjs src/spatial/alternatives/measure.ts`, 20 seeds each, synthetic room. Two goals pull objects towards preferred places:

| Moving | Tries | Feasible, grid | Feasible, search | Search better | Median gain in loss |
|---|---|---|---|---|---|
| 1 | 25 | 52 % | 68 % | 20 of 20 | 2.21 |
| 1 | 100 | 71 % | 62 % | 20 of 20 | 0.94 |
| 1 | 400 | 71 % | 58 % | 20 of 20 | 0.99 |
| 2 | 25 | 28 % | 60 % | 20 of 20 | 6.49 |
| 2 | 100 | 35 % | 54 % | 20 of 20 | 9.02 |
| 2 | 400 | 41 % | 50 % | 20 of 20 | 6.76 |

**The grid wins when the goal is to move as little as possible and the budget is small.** For one object that only has to step back 0.7 m,
the search was better in 7 of 20 runs at 25 tries (median −0.03 m, worst −0.72 m), 19 of 20 at 100 and 20 of 20 at 400.
Both methods' layouts are ranked together, so the better one is returned either way.

## Product candidates at `0c376906`

The product's generator was run on its public three-room plan. Every layout it proposed passes this checker. At a clear width of 1.3 m it cites
`op-ab` and `op-ac`; this module proves the same two openings too narrow. Without a scale, both decline.

```bash
npm test -- tests/spatial/alternatives/alternatives.test.ts
```

```bash
SCENO_PRODUCT_PATH=../scenographist SCENO_PRODUCT_MODULES=.scratch/product-modules npm test -- tests/spatial/alternatives/product.test.ts
```

Observed: 12 and 3 tests, all pass.

## Limits

- Objects slide. They do not turn, resize or change floor. At most four move at once.
- Path length is that of a path that was found, not of the shortest one.
- The body is an upright cylinder. Wheelchairs and carts that turn are not covered.
- Film framing and stage goals are expressed as visible points and viewing distance; lens framing is not a goal yet.
- Modelled sight and movement are not audience response. No accessibility, egress, crowd or safety judgement is made.

## Roll back

Revert the commit. Only `src/spatial/alternatives`, its tests and this page change.
