# Affect research evidence and retrieval

[#540](https://github.com/Scenographist/model/issues/540) supplies the evidence layer for [#539](https://github.com/Scenographist/model/issues/539). It consumes the existing [#4 reconciliation](../../research-intake.md) and [#218 projection](../ingest.md). It stores no second register and has no Drive client, index, model or scene writer.

## Admission and recheck

1. An operator sends an authorized local export through the existing quarantine and reconciliation. The claim cell contains JSON metadata conforming to [`evidence.v1.schema.json`](../../../contracts/experience/affect/research/evidence.v1.schema.json). The original instrument, questionnaire, dataset, standard and full text stay out of the claim body and the repository.
2. The control plane checks access to the project, originals, claim and corrections, then releases the exact `cite` projection. A separate review lookup keyed by project and projected subject supplies a `Review`. The lookup represents a current, recorded human decision on the full-text methods and results and a documented rights decision. A claim cell cannot supply a review. The review binds the claim bytes and the original source digest, and names the reviewer, rights decision and validity window. The projection independently binds the export lineage. Those two digests can name different artifacts.
3. `scenographist_ml.affect.research.retrieve(raw, Scope(...), project=..., clock_ms=..., is_live=..., review_for=...)` reads one live projection. The trusted `is_live(project, digest)` port calls the existing projection gate. The transport must also check the gate before delivering its response. The `review_for(project, subject)` port must remove or replace a decision when withdrawn or superseded. The function checks both sources of authority before returning and persists nothing. When the projection gate sends no items, the caller reports `no-applicable-evidence` without starting a worker. The synthetic fixture must be requested explicitly with `fixture=True`.
4. Only explicit reading and citation permissions qualify a claim. Reproduction and training need recorded decisions too. A denial for either of those uses still permits citation when separately granted. A grant for either use does not authorize the retrieval API to perform it. An unknown, expired or revoked decision blocks qualification. Copyrighted instruments, datasets and standards can be cited as discovery leads without copying them. The API accepts only claim metadata.

The claim record identifies a publication by DOI or reviewed HTTPS permalink, edition or version, original digest, methods location and result location. It also records study design, sample and observation unit, instrument identifier, conditions, confounds, limitations, uncertainty and reuse decisions. A reviewer must resolve the link, compare the pinned original and check that the cited result and method actually support the structured claim. Runtime verification is offline. It verifies the immutable review and projection bindings and cannot discover a retraction by itself. Public access to a paper or a license cell in an export supplies no permission.

## Applicability and conflicts

A query specifies one domain, population, context, medium, exposure, comparator and construct using reviewed terms. All seven must match. The caller must add separate terms for differences that change applicability, such as a headset modality or a relevant population restriction. There is no wildcard, automatic reversal of an exposure and comparator, cross-population inference, or extrapolation from a simulated setting to a built one. Limitations in a paper beyond the coded scope still apply.

- **Causal evidence** currently requires a reviewed randomized primary experiment. The finding applies to its measured conditions and endpoint.
- **Correlational evidence** includes observational and quasi-experimental primary studies and systematic reviews under this conservative policy. Reviews do not inherit causal status from the strongest study.
- **Expert opinion and untested design hypotheses** may be returned as background. They cannot carry an empirical effect or make a query available.
- **No applicable evidence** is an explicit result, including when every candidate is unqualified or out of scope. An observed null or inconclusive result has its own direction value and requires a cited result. A reported interval is optional. Retrieval never invents or pools one.
- **Conflict** withholds all selected findings when a matching source is marked disputed upstream, or when the same scope and instrument have opposing reported directions. The response carries the conflicting citations for review. A null result by itself creates no directional conflict, and separate instruments are not automatically treated as interchangeable.

The result belongs to the authorized project. It retains the exact query scope and exposes the reviewed citation and structured measurements without copying claim prose, notes, original URLs from Drive, or review identifiers. Publish only aggregate counts where cleared. Returned citations are evidence inputs for human reasoning and do not estimate individual visitor emotions. This implementation changes no prompts or model controls.

## Failure codes

Projection shape, scope and digest errors come from the existing Python projection reader. `ACCESS_WITHDRAWN` and `RIGHTS_EXPIRED` refuse a stale request. `EVIDENCE_SHAPE` and `JSON_REFUSED` count malformed claims. `CITATION_REFUSED` counts malformed references, revisions and locators, and `CITATION_MISMATCH` identifies a claim or original that differs from its review. `UNQUALIFIED_METHODS`, `MATERIAL_REFUSED`, `RIGHTS_UNRESOLVED`, `REVIEW_MISSING`, `REVIEW_EXPIRED`, `NOT_A_CLAIM` and `OUT_OF_SCOPE` count candidates that did not become evidence. Failure responses do not include candidate text.

## Source and rights gaps

Zero real claims were qualified in this change. The emotional-experience programme and original Drive register exports were unavailable to this environment. No named rights decisions or source reviews were available. The following public references from the parent issue are discovery leads. No effects, sample sizes, instrument items or permission claims have been inferred from them.

| Domain | Starting point or missing evidence |
| --- | --- |
| Environmental psychology | Russell, affect constructs. Check the original methods, population and measurement terms. [DOI](https://doi.org/10.1037/h0077714) |
| Architectural perception | Bower et al., review of built environment and emotion. Verify review methods and trace eligible primary studies. [DOI](https://doi.org/10.1016/j.jenvp.2019.101344) |
| Neuroarchitecture | Primary studies with reported instruments, samples and setting, and evidence distinguishing physiological measurement from self-report. |
| Aesthetic emotions | Schindler et al., aesthetic emotion measurement. Bradley and Lang, affect measurement. Verify instrument rights separately from article rights. [Schindler DOI](https://doi.org/10.1371/journal.pone.0178899) · [Bradley and Lang DOI](https://doi.org/10.1016/0005-7916(94)90063-9) |
| Soundscape | Axelsson et al., soundscape perception. Check full methods, listening context, comparison and applicability to physical venues. ISO entries are reference pointers only. [DOI](https://doi.org/10.1121/1.3493436) · [ISO 52161](https://www.iso.org/standard/52161.html) · [ISO 75267](https://www.iso.org/standard/75267.html) |
| Light | Primary evidence separating illuminance, distribution, glare, spectral conditions and exposure duration. |
| Color | Studies with measured color conditions, context and culture, plus null findings and instrument permissions. |
| Spatial proportions | Primary evidence that separates scale, enclosure and room proportions, with comparable representations and tasks. |
| Materials | Controlled comparisons that separate texture, appearance and acoustic differences. |
| Immersion | Slater, presence in immersive environments. Check hardware and protocol, then locate comparable studies for physical or non-headset settings. [DOI](https://doi.org/10.1098/rstb.2009.0138) |
| Visitor agency | Studies that distinguish ability to act, perceived control, task effects, access requirements and novelty. |

Across these domains the next intake needs stable full-text editions, exact methods and results locations, applicability and uncertainty fields, and documented reading, citation, reproduction and training decisions. #540 still needs 25 curated primary or review records across at least six domains and independent verification of ten against original sources. The fixtures satisfy neither count. #4 still needs the actual Wave 07 and master register exports and an independent count per population. #218 still needs real, authorized projection evidence. No private source material or real participants were used.

## Reproduction and rollback

```sh
cd ml
uv sync --locked
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked mypy
uv run --locked pytest tests/affect/research tests/ingest --durations=5
```

The example is fictional. With Node 22, the Python suite replays `project-fixture.mjs`, which runs the actual TypeScript reconciliation and projection gate. A separately specified table of outcomes checks opposing results, one observed null, an ungranted row and three absent scopes. It is an independent expected-output fixture, with no external reviewer. The large fixture checks stable citation order with 600 rows and records duration without setting a hardware-dependent assertion. CI and the PR receipt carry the environment, command results and fixture digests.

Revert the PR to remove the API, schema, documentation and tests. The change has no migration, persisted index or changes to the underlying intake or projection contracts.
