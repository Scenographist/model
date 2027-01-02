# Linked dimensional inspection (#472)

The model resolves one element across a named route, a calibrated plan and section, world space, a camera image, a cue and a visitor mode. A repeated doorway has two route occurrences at 2 m and 6 m. A caller can select either occurrence or see both candidates. An image selection needs an independently supplied depth and has to reach the same world anchor. All linked coordinates are computed from the current authorized snapshot. Score time and mode can change while the geometry and the absolute cue stay fixed.

The [synthetic replay](replay.v1.json) moves the wall 500 mm in world space. At 1:50 it shifts 10 mm on the plan. The preview includes old and new points, the paired footprint gap, a named sightline and unavailable acoustic evidence. Display zoom and annotation produce no geometry operation. Unknown image depth, stale selection, missing or withheld targets, locks and expired scope have explicit refusals.

The linked replay tests a second, mirrored plan with an independently calculated translation. A 10 mm decrease on the 1:50 sheet moves the partition 500 mm in world x. Its route occurrences move from 1 m and 7 m to 1.5 m and 6.5 m. The existing exact profile and extrusion functions derives 4.8 m³ and 7.2 m³ for a synthetic rectangular bay from its explicit profile and section height. The inspector still reports unavailable volume when it lacks solid evidence.

At the opening of frame 301 at 30000/1001 fps, the timeline keeps its exact cue tick and the visibility calculation changes with the wall. The test respects the replay's half-open wall-clock interval and retains the fractional audio sample offset. Quiet mode changes the authored cue channel while reusing the same geometry. Twice the raster resolution changes image pixels and reopens the same world anchor. A mismatched scene revision, drawing frame or scenario calibration refuses the corresponding edit or witness.

The [pinned Product replay](product-replay.v1.json) exercised the real candidate validator, preview, discard, reviewed accept, inverse and reopen functions on a synthetic scene. It verified exact geometry after undo, preserved untouched fields, and rejected stale revision, deleted target and missing review. The Product pin is `0c3769060f444938eb1e9a7a3e7d8a85b444665f`.

The offline HTML fixture is a text and plan equivalent built from the same receipt. Chromium exercised keyboard-only selection, route occurrences, time and mode, preview and discard with focus restoration, reduced motion, a 320 px viewport and 200 percent text resize. It made zero external requests. Studio wiring and assistive-technology testing in the product remain with the Product owner.

```sh
cd ml
uv sync --locked
uv run --locked pytest tests/dimensions/inspect
uv run --locked python -m tests.dimensions.inspect.report
uv run --locked python -m tests.dimensions.inspect.report --measure
uv run --locked python -m tests.dimensions.inspect.report --html > inspector-preview.html
cd ..
node bin/run.mjs scripts/dimensional-inspector-replay.ts
```

For the Product replay, set `SCENO_PRODUCT_PATH` and `SCENO_PRODUCT_MODULES` to a checkout and dependency install for the supported pin. The fixture script reads Product source from Git objects.

| Objects | First selection p50 / p95 | Full preview p50 / p95 | Peak traced bytes |
|---:|---:|---:|---:|
| 2 | 0.087 / 0.181 ms | 0.376 / 0.527 ms | 9,152 |
| 256 | 0.113 / 0.157 ms | 0.437 / 0.565 ms | 8,872 |

These are 80 synthetic samples per size on the shared CPU. A selection made four spatial queries and a full preview made eight, plus 21 scenario rules. The two cancellation fixtures completed one spatial query and avoided seven. Revert this inspector package and its fixtures to roll back.
