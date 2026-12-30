# Relation identifiability study

[Model #390](https://github.com/Scenographist/model/issues/390) tests whether the existing input representations distinguish authored ranking counterfactuals. The study generates 15 independent families in stage, film, game and architecture. Each has a baseline, a one-relation change that flips the preferred edit, and a one-relation control that leaves the preference in place. Both edits pass the hard gate in every case.

The generator assigns each project, source, asset, and contributor to a development partition before constructing the variants. No fixture belongs to the public curriculum holdout or the sealed evaluation set. The manifest contains synthetic witnesses and all ranker-visible inputs, including global features and masks, under separate keys. A repeat with remapped scene, object, cue and candidate identifiers checks for shortcuts. It reorders scene objects and explicitly tests both option orders. The witness reads the scene or declared relation directly, with no call to the production geometry verifier, feature builders or ranker.

## Observations

| Representation | Flip exact, either option order | Flip exact, authored slots aligned | Flip contradictions | Control exact, either option order |
| --- | ---: | ---: | ---: | ---: |
| `pairwise-linear/1` | 15/15 | 15/15 | 15/15 | 15/15 |
| `compact-set/1` | 15/15 | 12/15 | 12/15 | 12/15 |
| Relational prototype | 15/15 | 0/15 | 0/15 | 0/15 |
| Relational prototype with all relation types removed | 15/15 | 15/15 | 15/15 | 15/15 |

Exact equality uses the values emitted by the production tensor builders at their default precision. The compact model compares full global rows and complete masked option sets. The relational model also compares directed incidence and numeric node and edge rows, with exact graph canonicalization over node permutations. A flip is contradictory when equal input sets require opposite scores for discernible option rows, or when the two options themselves are indistinguishable. For the unablated relational prototype, the distinct option inputs swap places and the independently preferred option consistently follows its input representation. The zero contradictions describe input observability. No learned ranking accuracy or designer preference was measured.

| Synthetic question | Independent witness | Observed input change |
| --- | --- | --- |
| Stage occlusion | Perpendicular clearance from an opaque screen centre to an interior sight ray | Compact `tightestSightMetres` follows the safer option in 3/3 families. The relational `hides` edge measurements also differ. |
| Film target identity | The move addresses the figure named as the sightline target | Compact rows agree in 3/3. Relational nodes and `sight` incidence distinguish the edited target. |
| Stage cue dependency | The edit increases lead time along the declared cue dependency | Compact rows agree in 3/3. An unchanged tightest gap dominates that scalar. Relational `gap` rows and cue nodes distinguish the dependency. |
| Game route connectivity | Traversal from the edited marker reaches the declared terminal stop | Compact rows agree in 3/3. Relational `route` rows and touched-node incidence distinguish the path. |
| Architecture parent placement | The moved child ends closer to its declared parent's centre | Compact rows agree in 3/3. The `parent` measurements differ in the relational graph. |

Across 60 compact and linear comparisons (15 flips and 15 controls for each), no non-exact pair fell within the maximum absolute difference of `1e-5` with identical masks. The manifest records per-family field names, exact input digests, graph numbers and independent witness values. Enumeration is bounded to eight nodes per option. It measures the prototype input before message passing and leaves the [#330 performance gate](https://github.com/Scenographist/model/issues/330) and existing scorer contracts in place. Production adoption requires separate qualification.

## Reproduce

From the repository root, enter `ml` and run the locked commands.

```sh
uv sync --locked
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked mypy
uv run --locked pytest tests/relational tests/curriculum -o addopts='' -q
uv run --locked python -m scenographist_ml.relational.identifiability --offline --check
OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 uv run --locked python -m scenographist_ml.relational.identifiability --offline --benchmark 15
```

The canonical manifest file SHA-256 is `3855dfa0238cd5accf10c122ffc50394b5a2a4cf5e8491e2d51d63e54dae1115`. On shared Linux x86-64 with four CPU cores available to the process group, Python 3.13.5 and the locked Torch CPU environment, 15 complete regenerations had 189.41 ms p50, 272.90 ms p95 and 236,164 KiB process peak RSS. The peak includes interpreter and Torch startup. The first targeted replay passed 105 tests before the upstream glass suite landed.

The study runs against Model base `1c012ef6e9fee39ea7f3946ac40421aae51dbd9d`. The supported Product pin is `0c3769060f444938eb1e9a7a3e7d8a85b444665f`. The Product Candidate `f8e349a0097ef0b040d1be85a26746d940ea5aac` is tracked separately. Study generation reads neither Product tree, fetches no weights, and uses no production data, training, or services. Reverting the study files removes the command and its fixtures.
