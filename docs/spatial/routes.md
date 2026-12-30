# Routes, clearance and sight (#24)

`assess(scene, question)` in `src/spatial/routes/index.ts` answers up to four
separate claims. None of them stands in for another.

| Claim | Question |
|---|---|
| `connectivity` | Do declared portals join the rooms? |
| `clearance` | Does this body fit, along a drawn route or by any way at all? |
| `visibility` | Is the line from the eye to each target point free? |
| `framing` | Does a pinhole camera frame the target? |

Every answer is `yes`, `no`, `partial` or `unknown`. Every report lists
accessibility, egress, crowd behaviour and visitor experience as not assessed.

```ts
import { assess, fromSpatialPlan } from '../spatial/routes/index.ts';

const report = assess(fromSpatialPlan(plan), {
  revision: plan.inputRevision,
  travel: { from: [3, 3], to: [9, 3], footprint: { diameterM: 0.9, marginM: 0, heightM: null } },
});
report.claims[1]; // { claim: 'clearance', answer, witnesses, unknowns, assumptions }
```

A **witness** names the ids involved, the place, and the clearance there in
metres. A negative clearance is an overlap. An **unknown** has a code:

`MISSING_SCALE` `STALE_REVISION` `UNMEASURED_PORTAL` `UNKNOWN_HEIGHT`
`UNKNOWN_OPACITY` `MISSING_TARGET` `FLUSH_CONTACT` `GRAZING_RAY` `SEARCH_EXHAUSTED`

## How each answer is reached

**The body** is an upright cylinder of radius ρ, with margin m. It needs r = ρ + m.
Clearance is the distance to the nearest obstacle minus ρ.

**Doors.** For a 0.9 m body with no margin:

| Door | Room each side, centred | Answer |
|---|---|---|
| 0.6 m | 0.3 − 0.45 = −0.15 m | no |
| 1.0 m | 0.5 − 0.45 = 0.05 m | yes; 0.1 m off centre it is −0.05 m and no |
| 1.2 m, plinth 0.3 m behind | | no, naming the plinth |

**Yes** needs a path. A float search proposes one. An exact sweep, in rational
arithmetic and sharing no code with the search, must accept every leg and both ends.

**No** needs a proof. Either no chain of wide enough portals exists, or the grid
bound holds. The distance to the nearest obstacle, c, satisfies |c(p) − c(q)| ≤ |p − q|. Any
point of a path is within h√2/2 of its cell's centre. So a path with c ≥ r only
uses cells with c(centre) ≥ r − h√2/2, and when those cells do not join the start to
the end there is no such path.

**Otherwise** the grid is refined to 300,000 cells and then the answer is `SEARCH_EXHAUSTED`.

**Sight.** Each line is cut against each solid as an upright prism, exactly.
Passing through hides. Only touching is `GRAZING_RAY`.

Every point of the target has to lie on the target, else the answer is `MISSING_TARGET`.
Where the line crosses a room boundary, only a door or a drawn wall settles it. A
bench or a pane of glass there says nothing about the wall, so the answer is unknown.

**Unknown heights and doors.** A yes must hold with every doubtful solid in the
way and every unmeasured door shut. A no must hold with the doubtful solids gone
and every unmeasured door open. Such a door can be anywhere on the stretch of wall
that its two rooms share, so it is opened along all of it, and the parts of
walls that stand along that stretch are left out: those within 0.15 m of it and at most 1 m
deep on either side. Where a wall goes deeper it only meets the stretch, and that part stays. A way may leave a room and come back through another door.
The answer names the doors that could each change it, or all of them when it takes several.
Sight through an unmeasured door, or cut off only by a wall on that stretch, is unknown.

## Run it

```bash
npm test -- tests/spatial/routes/*.test.ts
```

Observed: 34 tests, 34 pass. In the mandatory suite each claim has 6 cases:

| Claim | True yes | True no | False yes | False no |
|---|---|---|---|---|
| connectivity | 5 | 1 | 0 | 0 |
| clearance | 1 | 5 | 0 | 0 |
| visibility | 4 | 2 | 0 | 0 |

120 random layouts were also compared with a separately written lattice search.
Every yes had a clear path, no lattice path contradicted a no, and every way the
lattice found with 5 cm to spare was found.

## Limits

- The reported bottleneck belongs to the path found. A wider path may exist.
- A no from the grid gives an upper bound on the room at the tight place, not its exact size.
- The body is round, the floor is level, and turning a cart or carrying a long object is not covered.
- Beside an unmeasured door, a wall drawn more than 0.15 m off the line where the rooms meet, or more than 1 m deep on one side of it, is taken as fixed. If the door is really in that wall, the answer can be a wrong no.
- When the drawing does not have a corner where a wall ends, an unmeasured door is taken to stay on the straight stretch it is drawn on.
- Openings are clear to full height unless a header is modelled as a solid.
- `fromSpatialPlan` reads the product's flat plan. Object tops are unknown there, so sight past them is unknown.
- Reading rooms and portals from the Experience Graph waits for #20. A canonical Scene has no rooms or portals.
- Recast/Detour was not run.
- Fixtures are synthetic. Nothing here shows that a venue is safe or accessible.

## Incomplete measurements

The hand-derived route in `tests/spatial/routes/acceptance.test.ts` crosses a 2 m opening with a 0.9 m body. The eye is 1.6 m high. Each row changes one source of evidence.

| Fixture | Connectivity | Clearance | Visibility |
|---|---|---|---|
| Measured opening and clear path | yes | yes | yes |
| Missing scale | unknown | unknown | unknown |
| Obstruction with no base or top height | yes | unknown | unknown |
| Obstruction with its base at 1 m and unknown top | yes | no | unknown |
| Missing observer height | yes | yes | unknown |
| Unmeasured opening | yes | unknown | unknown |
| Eye ray along the top of a physically blocking screen | yes | no | unknown |
| Opaque screen beyond an unmeasured opening | yes | no | no |

The known 1 m base is inside the 1.8 m body's vertical span. Any positive thickness from that base intersects the body when the route passes through the screen's footprint. The screen's unknown top can still be below the 1.6 m eye ray. The known opaque screen blocks the last ray in either state of the unmeasured opening. All definitive metric results in the table require a declared scale.

Supply `null` for the observer's y coordinate when its height is missing. Visibility returns `UNKNOWN_HEIGHT` for the observer, with no witness. The same report can retain its travel answers. Nonfinite coordinates still fail validation. Layout constraints and raw native rays require a complete 3D coordinate.

## Roll back

Revert the commit. Nothing outside `src/spatial/routes`, its tests and this page changes.
