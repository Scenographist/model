# Linked dimensional inspection (#472)

The model resolves one element across a named route, a calibrated plan and section, world space, a cue and a visitor mode. A repeated doorway has two route occurrences at 2 m and 6 m. A caller can select either occurrence or see both candidates. All linked coordinates are computed from the current authorized snapshot. Score time and mode can change while the geometry and the absolute cue stay fixed.

The [synthetic replay](replay.v1.json) moves the wall 500 mm in world space. At 1:50 it shifts 10 mm on the plan. The preview includes old and new points, the paired footprint gap, a named sightline and unavailable acoustic evidence. Display zoom and annotation produce no geometry operation. Unknown image depth, stale selection, missing or withheld targets, locks and expired scope have explicit refusals.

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
| 2 | 0.031 / 0.049 ms | 0.196 / 0.292 ms | 8,912 |
| 256 | 0.044 / 0.069 ms | 0.205 / 0.301 ms | 8,632 |

These are 80 synthetic samples per size on the shared CPU. A selection made three spatial queries and a full preview made six, plus 21 scenario rules. The two cancellation fixtures completed one spatial query and avoided five. Revert this inspector package and its fixtures to roll back.
