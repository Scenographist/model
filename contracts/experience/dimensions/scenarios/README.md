# Visitor scenario comparisons (#446)

The model compares two authorized choices on the same take, scene revision and integer score tick. The single authored visitor-mode axis in these fixtures has standard and quiet choices. Separate controlled proposals move a partition, shift arrival, change eye height or change the grade. A score cue keeps its absolute tick unless the caller explicitly proposes a cue edit. Quiet mode can use an authored permitted replacement. An essential cue falls back to its permitted standard channel when the other choice is unavailable.

The result contains before and after values, units, named dependencies, uncertainty and unavailable reasons. A dependency can be invalidated while its answer remains unavailable. For example, a partition affects the acoustic prediction even when the scene supplies no acoustic observation. The synthetic sightline evaluates a specified vertical segment and does not qualify complex visibility. Camera coverage, solid volume, occupancy and acoustics need their own evidence.

Partition edits change the authored world x coordinate and preserve the y and z offsets. Plan and section witnesses use that full anchor in the authored world frame. A drawing of another frame returns `WRONG_FRAME`. Route length and travel time require the route to be released for the caller's purpose.

The caller supplies the current product revision and authorization decision. The model checks them at entry and immediately before returning. A withheld fact and any dependent result carry no value, source or delta. A comparison does not store a scene, advance a timeline or dispatch a cue. Exact-time replay remains the responsibility of #445.

[Matrix](matrix.v1.json) records the three original gallery, stage and exhibition fixtures at 12 seconds. It includes a controlled change for each of the five examples. Tests enumerate expected dependencies, compare full and incremental values and status, reverse both sides, and check a hidden partition and expired or changed scope.

```sh
cd ml
uv sync --locked
uv run --locked pytest tests/dimensions/scenarios
uv run --locked python -m tests.dimensions.scenarios.report
uv run --locked python -m tests.dimensions.scenarios.report --measure
```

Budget is checked against the maximum number of evaluations before starting, independent of order. Incremental evaluation reuses only the first pass within the same request. Revert this package and its fixtures to roll back.
