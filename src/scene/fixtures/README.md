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

## Disputed case

`exhibition-scene-main-route` expects `accept`, which covers the opening widths only. The plinth stands on the leg from `s2` to `op-bc`, so the walked route is obstructed, and the product says so too. The answer stays frozen. A successor needs an independent reviewer. Until then every report on this case carries `disputed`, and a mismatch there says nothing against a checker.

## Limits

- The expected values and the reference checker in `measure.ts` have the same author. `independentReview` is `null` in every manifest until someone else repeats the derivations.
- The product has a rule for the stair case only. A door past its wall end, a blocked capsule and a subject out of frame are checked here, not by the product.
- The exhibition scene is derived from the spatial plan. Its `losses` field lists what changed.
- `scene-type.ts` is a structural copy of the fields used. Issue #8 owns the real adapter.
