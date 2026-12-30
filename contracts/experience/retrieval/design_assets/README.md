# Design reference retrieval

The offline reference search reads metadata only. It accepts a project and
exact asset-use scope, checks every versioned source with the caller's current
authority, and filters exact millimetres, material, duration and loop before
ranking names. A disputed size cannot satisfy a match. The existing rights
owner supplies authority for preview, derivative use and export separately.
Indexing, model evaluation and training need their own product decisions.

Only released matches include an opaque asset revision, source evidence or
attribution. A no-match result has neither a withheld inventory nor a reason
that depends on whether a hidden record exists. Before a saved template is used,
resolve its exact revision against the current catalogue and ask for derivative
use again. If it is unavailable, the placeholder holds only the requested size.

Run `cd ml && uv run --locked pytest tests/retrieval/design_assets` with the
fictional catalogue in `development.v1.json`. To reproduce the per-modality
receipt, run `uv run --locked python tests/retrieval/design_assets/test_development.py`
from `ml/`. Both measured arms use the same cases and grants. The baseline uses
the facets alone. Their timings include tracing, and memory is peak traced
Python allocation for the run. Actual embeddings, product
wiring and rights-cleared original media are pending. The caller must enforce
current product rights when displaying or applying the result. Revert this
module and its tests to roll back the development slice.
