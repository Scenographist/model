# Scene fixtures

Thirteen frozen synthetic cases with expected facts worked out by hand. They are **public smoke tests**: they can show that a checker works, never that a model does.

```ts
import { publicInputs, caseFor, checkClaims } from '../scene/fixtures/index.ts';

const inputs = publicInputs();          // numbered, for the system under test
const c = caseFor(inputs[0].ref);       // manifest and expected facts, for the scorer
const report = checkClaims(c, claims);  // match, mismatch or blocked
```

| Domain | Accepted | Rejected or refused |
| --- | --- | --- |
| Exhibition | Main route of the derived scene | Three-room plan (its 0.6 m opening is too narrow; the others are 1.0 and 1.2 m), side door, conflicting constraints, unknown scale |
| Architecture, games, film, stage | One each | One each |

- **Input digest** and **manifest digest** are both in `lock.ts`. A failed comparison returns a difference. No code path writes an expected value or the lock.
- To correct an answer, publish the next version through `acceptSuccessor`. It needs a review by someone other than the author.
- Units are metres and degrees, right-handed, Y up. Where the scale is unknown, `units` is `null` and nothing may be measured.
- `standardMutations` moves, turns, reorders and relabels a case (answers must hold), or rescales it, drops an identity or breaks its geometry (the check must fail).
- `overlapWithPublic` tells the custodian of sealed cases whether one is a public case that was moved, turned or renamed.

## Disputed cases

| Case | Frozen answer | Dispute |
| --- | --- | --- |
| `exhibition-scene-main-route` | `accept` | It covers opening widths only. The plinth stands on the leg from `s2` to `op-bc`, so the walked route is obstructed, and the product says so too |
| `architecture-door-past-wall-end` | `wall-net-volume` 1.98 m³ | It subtracts the whole door. Only 0.7 m of the door is in the wall, so a true cut leaves 2.106 m³ |
| `exhibition-plan-no-scale` | `objects` 3 | A plan counts `plan.objects`, a scene counts walls too, which would give 11 |

`witnesses.ts` works each of them out again. Every reading has at least two ways to the same answer, and none uses `measure.ts`:

| Case | Reading | Answer | Same as frozen |
| --- | --- | --- | --- |
| `exhibition-scene-main-route` | Every opening on the main route is at least 0.9 m wide | accept: 1.0, 1.0 and 1.2 m. The fourth opening, `op-ac`, is 0.6 m and not on it | yes |
| | A round body 0.9 m wide walks through `op-bc` | reject: the plinth leaves 0.3 m where 0.45 m is needed | no |
| | The same body reaches every stop, by any opening | accept: through `op-bc2`, 0.5 m from the nearest wall | yes |
| `architecture-door-past-wall-end` | Wall left after the cut | 2.106 m³ | no |
| | Wall volume less door volume | 1.98 m³ | yes |
| `exhibition-plan-no-scale` | Entries under `objects` | 3 | yes |
| | Solids in the scene of that plan | 11 | no |

So two frozen answers are right for some readings of a question that does not say which it means. The
1.98 m³ is a difference of two boxes, not the volume of a wall. The witnesses and the frozen answers
come from the same session, so they prepare the review and do not replace it.

```bash
node bin/run.mjs src/scene/fixtures/witnesses.ts
```

prints every case with its version, digests, scene revision, rights and author, and the witnesses with a proposal for version 2.

These answers stay frozen. A successor needs an independent reviewer. Until then every report on these cases carries `disputed`, and a mismatch there says nothing against a checker.

## Limits

- The expected values and the reference checker in `measure.ts` have the same author. `independentReview` is `null` in every manifest until someone else repeats the derivations.
- The product has a rule for the stair case only. A door past its wall end, a blocked capsule and a subject out of frame are checked here, not by the product.
- The exhibition scene is derived from the spatial plan. Its `losses` field lists what changed.
- `scene-type.ts` holds writable drafts of the types in `src/scene/contract/`. The plan types there follow the product's `shared/spatial-eval/contract.ts`.
