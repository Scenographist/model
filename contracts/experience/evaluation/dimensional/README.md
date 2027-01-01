# Public dimensional development evaluation

The public grid includes five single-layer families, both directions for each
of the ten cross-layer families, and gallery and stage-to-film sequences. Each
family has an ambiguity, missing permission and stale source control. The rows
name their synthetic source lineage. Variant and inverse projections of these
inputs remain public development material.

The expected gallery uses a 100 mm calibration per grid step, a quarter-turn
parent transform, exact cue ticks at 24 ticks per second and separate fictional
price and sensory observations. The tests derive the same values independently
from those primitives. The renderer geometry is checked independently of its
presentation. The freeze file fixes the original expected fixture bytes.

Run from the repository root:

```sh
cd ml
uv run --locked pytest tests/evaluation/dimensional
```

The public reference is a deterministic calculation. Retrieval, constrained
planner and learned arms have no observations for this grid. They are unavailable
until run on the same initial conditions with the frozen wall and tool budgets.
Public case scores confer no admission. Domain generalization needs at least two
fresh family-held-out professional reviews for each enabled discipline. The
fixture records zero such reviews and contains no sealed cases or private data.

From ml, export the public machine-readable dashboard with:

```sh
uv run --locked python -m scenographist_ml.evaluation.dimensional.replay ../contracts/experience/evaluation/dimensional
```

The calibration is shared across the fixture scenes, so the report records a
common source even when case lineage labels identify different projections.
The arithmetic arm and fixed-decision controls use stipulated resource
observations. The dashboard records the other arms as unavailable and keeps
each task and family denominator visible.

Each mutant has its own verdict and an error distribution where the compared
values share a measured unit. Spatial residuals use the largest absolute
component in millimetres. Cue residuals are exact fractions of a second.
A category or unit mismatch remains a failed layer without a numerical
residual, so monetary and sensory quantities never share a scale.

## Production boundary replay

[Production challenges](production-boundaries.v1.json) contain 28 synthetic cases with hand-calculated expectations. Each row gives the operation input, reference calculation and expected outcome. The evaluator dispatches operations through the existing projection, dimensional schema and replay runtime. Exact coordinates and score values are compared as reduced fractions. Floating point positions are scored by Euclidean residual in metres against the declared absolute tolerance. Unresolved data, conflicting readings and incompatible variables retain their respective statuses and reasons. The supplemental cases give independent checks for repeated route occurrences, section depth and fold-back, nested image crops and orientation, restricted registration, a shared clock quantum and the last valid scenario value.

The receipt records digests for the challenges and the shared dimensional fixture. Both are pinned by the tests. The evaluator reads the shared gallery contract next to the challenge directory. Supply `--dimensions` when testing a fixture stored elsewhere. The original qualification grid still represents the separate arithmetic replay. The production challenges await independent review and are public development evidence. No held-out qualification result is claimed.

```sh
cd ml
uv run --locked python -m scenographist_ml.evaluation.dimensional.production ../contracts/experience/evaluation/dimensional/production-boundaries.v1.json
uv run --locked pytest tests/evaluation/dimensional
```
