# Parametric forms and dimensional slices (#473)

The form reader makes an exact rational, counterclockwise profile from explicitly closed vertices and declared length units. It refuses overlaps, crossing edges, repeated corners, reversed orientation and zero height. The current solid operation is vertical extrusion. An interior cut returns the original section. A cut at a cap is reported separately from an out-of-volume cut.

The field reader takes a named 3D frame, exact score ticks, a declared scalar quantity and either a bounded numeric parameter or named choices. A point, a polyline station and a grid slice call the same evaluator. The evaluator is a trusted local function selected by the caller. Fixture output is labelled synthetic, with a source digest. It does not estimate a physical acoustic or lighting quantity.

Slices count all requested cells before allocating the grid, are cancellable every 64 cells, and retain a mask for missing regions. Iso-value previews keep explicit sampled cells within a tolerance and make no interpolated contour. The artwork projection uses three independent output axes and shows collisions for distinct coordinates that land on one 3D point. No reverse mapping from a lossy preview is supplied.

[Replay](replay.v1.json) records the rectangle, volume, section and a shared analytic field point at station 5 m. The tests compare the grid with an independently evaluated formula, verify a hole mask and test scope, cancellation and over-budget grids. The same product-owned clock and revision identity are consumed by the scenario and inspection work.

[Native witness](native-witness.v1.json) came from the existing `mesh.solid` kernel on an independently triangulated closed 2 m by 3 m by 4 m box. It returned 24 m³ within a 5.33e-15 m³ error bound. This cross-check uses a separate mesh representation from the exact profile area and height.

```sh
cd ml
uv sync --locked
uv run --locked pytest tests/dimensions/fields
uv run --locked python -m tests.dimensions.fields.report
uv run --locked python -m tests.dimensions.fields.report --measure
```

The sampled 1D–5D grids had zero scalar error against the independent formula. On the shared CPU, 4,096 samples took 73.74 ms p50 and 74.77 ms p95 with 1,185,416 peak traced bytes. The sample cancellation returned after 64 cells in 1.73 ms and avoided 4,032 cells. Curves use authored chords and a positional error bound. Nonvertical sweeps, solids with profile holes, measured-field calibration, and Studio integration remain open. Revert the isolated package and fixtures to roll back.
