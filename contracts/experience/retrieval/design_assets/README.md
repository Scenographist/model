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

## Reference handoff

The Python `resolve_reference` entry point binds a selected immutable asset
revision to a current purpose and action, including its source rights. A
consumer supplies the catalogue projection and current rights decision. A
derivation also names its specific use, such as `material-substitution`. The
descriptor must allow that use as well. A match releases attribution, the
selected revision, and the requested use. The full lineage remains internal.
No match, withdrawn rights, an ambiguous descriptor, or missing attribution
returns the same dimensional placeholder.

Consumers resolve again when assembling a new preview or export and must
obtain the original through the product media policy. The result is a
point-in-time receipt and grants no future use.


Saved-slot metadata must match its current dimensional and modality facets.
Preparing this metadata still requires current source authority. Use-specific
consumers pass `derivative_use` to `find` before selecting a substitute and
call `resolve_reference` to release it. Authorization and descriptor
agreement are checked before filtering for attribution and permitted
derivatives. A conflicting authorized descriptor with narrower rights can
therefore withhold a version even when another descriptor advertises a fit.
