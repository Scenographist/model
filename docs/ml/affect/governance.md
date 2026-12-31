# Affect design and commercial claims gates v1

[#551](https://github.com/Scenographist/model/issues/551) provides design and copy checks for [#539](https://github.com/Scenographist/model/issues/539) and the staged evaluation workflow. The Python entry point is `scenographist_ml.affect.governance`. [Machine-readable claims policy](../../../ml/src/scenographist_ml/affect/governance/policy.v1.json) · [Adapter contract](../../../contracts/experience/affect/governance/adapter.v1.json)

## Design policy

`check_design` verifies a closed description of an offline fixture or design review, including modality, allowed activities, authored feelings, sensory conditions, and available alternatives. Creative tension, unease and mixed feelings are valid intentions. The gate refuses unsupported observation, manipulation, targeting, hidden tracking, and biometric or individual emotion inference. Structured feedback requires an explicit opt-in path and cannot change navigation, gallery access or price. The consent adapter handles responses and withdrawal separately under #542.

Every presentation needs a pause and exit. Audio needs captions and a quiet path, motion needs reduced intensity, and intense presentations need both reduced intensity and a quiet path. VR and AR also need a non-headset path and a description of immersive preview limitations. These declarations require verification by the Product adapter and accessibility reviewers. Software fixtures make no legal or physical safety finding. The gate refuses live collection and recruitment. Those need an approved study, a retention and privacy decision, and accessibility review before a separate Product integration.

## Claim wording and permissions

| Evidence kind | What the gate can say | Required evidence |
| --- | --- | --- |
| Authored emotional intent | The design aims to evoke a selected feeling. | Exact author intent for this presentation. |
| Research-supported hypothesis | Reviewed research supports testing for a selected response. | Qualified research, source rights and applicability, supplied through the #540 evidence adapter. |
| Measured physical conditions | A named instrument measurement in its physical unit. | Recorded reading, calibrated instrument and current source rights. |
| Voluntary human self-reports | A contextual cohort summary with sample count and an uncertainty interval. | Voluntary consent, privacy review, a live artifact and an eligible cohort of at least ten. The #542 store supplies the invalidation port. |
| Independently qualified aggregate prediction | A contextual qualified cohort estimate with an uncertainty interval. | Privacy and rights, independent qualification, calibration, held-out evidence and applicability to this exact exposure. |

`check_claim` takes structured inputs and returns controlled wording for review. Every verified fact is looked up under the current project, presentation, evidence-policy digest and exact claim digest. Numeric facts come from that lookup. A submitted claim cannot assert its own authority or insert arbitrary wording. Synthetic material stays labeled and can never be used for commercial claims. The gate cannot produce claims about individual feelings, guaranteed psychological outcomes, diagnosis, medical effects or safety certification. A physical measurement says only what was measured.

`validate_commercial_text` requires exact agreement with that wording, the active #428 offer, and the scoped #431 commercial-readiness output. The required `claims`, `affect-claims` and `release` rows must be owner-approved, and the selected profile must include affect claims. The readiness report is advisory. A separate Product owner callback must authorize the exact claim and copy digests under the current offer and release. A lookup or artifact withdrawal during the copy decision blocks delivery. The caller must enforce the same checks at the actual publication or serving boundary. No live route or Product writer is installed. Paid entitlement remains with Product.

A live review packet needs the Product and Model revisions, current offer, exposure, policy and release digests, exact proposed copy, verifier and experiment receipts, cohort and uncertainty scope, accessibility evidence, privacy and retention approvals, and independent reviewer decisions. Research, privacy and accessibility reviewers check their own evidence. The Product release owner approves the exact copy and profile. Unresolved review blocks live collection and unsupported publication. Qualified counsel owns jurisdiction-specific legal conclusions.

## Sessions 06, 07, 09 and 10

| Session | Adapter contract |
| --- | --- |
| 06 · Study | `check_design` checks offline study design and verified accessibility alternatives. No recruitment or live capture. |
| 07 · Ratings | `check_claim` uses consented, scoped cohort evidence and checks current report validity. Synthetic statistics stay labeled. |
| 09 · Datasets | `check_design` refuses hidden or biometric collection. Rights lookup and consent lineage remain separate gates. |
| 10 · Estimates | `check_claim` requires independent qualification and applicability. `validate_commercial_text` adds current launch, offer and human copy approval. |

## Verification and rollback

```sh
cd ml
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked mypy
uv run --locked pytest tests/affect/governance tests/affect/consent tests/affect/schema
```

The adversarial decision table separates exact input, expected refusals and legitimate tension. An integration test withdraws a fictional participant through the actual #542 store and demonstrates immediate refusal of the derived claim. Another uses the actual offline #431 report and confirms the current no-go prevents owner approval. All positive evidence and test approvals are synthetic or counterfactual. No human review is represented by these fixtures.

`GOV_VERSION`, `GOV_SCOPE`, `GOV_CLAIM`, `GOV_EVIDENCE`, `GOV_COHORT`, `GOV_WITHDRAWN`, `GOV_UNCERTAINTY`, `GOV_LIVE`, `GOV_ACTIVITY`, `GOV_VOLUNTARY`, `GOV_ACCESSIBILITY`, `GOV_DESIGN`, `GOV_RELEASE`, `GOV_SYNTHETIC`, `GOV_COPY` and `GOV_APPROVAL` identify gates. Shared schema reader refusals cover malformed shapes, versions and limits. Refusals do not include proposed copy or participant data.

Revert the PR to remove the checker and contracts. There are no persisted datasets, migrations or released claims to undo.
