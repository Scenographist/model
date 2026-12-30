# Depth discontinuities

The optional depth footprint checks a registered CPU correspondence that the original matcher marked `seen` beside an edge. It tests the four nearest target pixel centres. Their bilinear weights are grouped by nearer object ID. A single ID with at least 0.25 support and depth separation beyond four combined standard deviations plus 0.1 mm causes `AT_AN_EDGE`. This is a conservative abstention. The original matcher, including reflectance and unknown-depth refusals, remains the production default.

Use `tiles` only with admitted views inside a bounded worker. It preserves order and carries at most 8,192 queries per tile. Use `checked_witness` to release one result. It checks purpose and both current grant digests before projection, then checks live grants, views, intrinsics and revisions again. An edge abstention clears the world location and landing. The witness is a review artifact. No capture is retained.

## Replay

The frozen baseline reproduces all 2,911,758 queries and all 2,981 wrong answers from #370. The reference comparator abstains for any positive-weight nearer sample even when support falls below 0.25. It is measured with the same four samples and query order. Each synthetic stress case adds its own two camera views. The moving panel is tested after a 35 cm slide and across the revision boundary, with independent translation of the oracle's points.

| Method | Wrong edge | Wrong non-edge | Answered | Precision | Recall | IoU | Peak process RSS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline | 2,876 | 105 | 98.692% | 99.866% | 99.120% | 98.988% | 88.2 MiB |
| Coherent footprint | 1,421 | 105 | 98.506% | 99.933% | 98.938% | 98.872% | 88.1 MiB |
| Multi-sample reference | 1,080 | 105 | 98.252% | 99.949% | 98.615% | 98.565% | 88.7 MiB |

The coherent footprint reduces wrong edge answers by 50.59% with 0.186 percentage points of coverage loss. The doorway and twins cases individually improve by 44.32% and 42.83%. Conservative sampling saves more wrong answers and costs more correct ones. The worst coherent case has 99.880% precision, 98.538% recall and 98.506% IoU. The highest p95 tile time across the original scenes is 50.79 ms for the coherent footprint and 54.97 ms for its baseline. These are elapsed times on the shared Linux CPU. They include vision projection and the visibility calculation. They exclude capture rendering and the independent oracle. Peak RSS includes the process and oracle. No physical GPU was used.

The 95% ellipses hold 90.62–96.03% of independently visible answered points across the four scenes in seeded perturbations. The footprint does not change the recorded uncertainty of a surviving match. The exact geometric and seeded-noise samples are reported separately. The diagnostic record partitions wrong edge answers by four-neighbour silhouette distance and nearer owner/depth change. The silhouette distance is a raster proxy. The controlled camera perturbations retain separate calibration counts.

Per-case precision, recall, IoU, calibration, abstention counts, p50/p95, view and camera digests, stress results and exact thresholds are recorded in [the evidence](evidence/depth-footprint.json) and [the contract](../../contracts/vision/depth-footprint.v1.json).

```sh
cd ml
uv sync --locked
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked mypy
uv run --locked pytest tests/vision/correspondence
OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 uv run --locked python -m tests.vision.correspondence.bench
for mode in baseline coherent multi-sample; do
  OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 uv run --locked python -m tests.vision.correspondence.bench_edges "$mode"
done
```

The measured corpus uses analytic boxes and an independent ray/box visibility oracle. There is no authorized learned model, protected input, or renderer timing in this result. The current path remains the fallback. Removing the optional caller or reverting this addition restores the prior interface.
