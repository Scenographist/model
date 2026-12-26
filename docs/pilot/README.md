# Fifty-task pilot

This prepares a future pilot. It does not run one. No model has been admitted, no real task has been registered, and no qualification level is met.

## Where things stand

`currentReadiness()` in `src/evaluation/readiness` reports every gate as blocked at the product pin.

| Level | Requirement | Missing | Who can change it |
| --- | --- | --- | --- |
| L0 | Reconciled provenance | 65 evidence rows are unresolved, 20 resources have no catalogue row | Observation |
| L0 | Verified rights | 162 sources are staged, none verified | Approval |
| L0 | Independent restore | No private store exists, so nobody has restored from one | Approval |
| L1 | Agreed definition of a supported symbol | Not agreed | Approval |
| L1 | At least 90% symbol coverage | Measured once by its own author | Observation |
| L1 | Grounded retrieval | No corpus with verified rights, no agreed passing score | Observation |
| L1 | Stale revisions refused | Shown with synthetic data only | Observation |
| L2 | Fifty verified real tasks, 85% of routine tasks passed, full review and provenance, no bypass, no unresolved critical regression | No task has been run | Approval, then observation |
| L3–L5 | See the product's qualification levels | Not assessed here | Both |

The definition of a supported symbol and the retrieval passing score are gaps in the product's own document. The tool blocks until someone agrees them. It does not invent them.

The historical Drive prototype targets could not be read, so they are not mapped to these gates. They would not count as evidence either way.

## Before it may start

`pilotGoNoGo` returns a go only when all of these hold:

- [ ] A valid plan: at least 50 distinct real tasks from at least five families, none supplying more than 40%.
- [ ] The owner approved this exact plan digest. Any later edit needs a new approval.
- [ ] The custodian confirms that the hidden answers are outside every repository.
- [ ] The product admitted a model and a runtime.
- [ ] The owner approved a spending ceiling, even if it is zero.

## Rules fixed in advance

- **Distinct** means no shared issue, patch, parent, input or prompt. Variants count once. Reworded copies show only in the text, so the custodian must supply every prompt before a real plan is valid.
- **Roles:** the producer cannot write, hold, score or review an answer.
- **Denominators:** every planned routine task counts, whether or not it ran. A retry cannot replace a failure.
- **Reviews:** the reviewer named in the plan checks every passing or accepted result. They are neither the producer nor the scorer. Their rejection overrules the scorer.
- **Stops:** the first bypass, overridden refusal, unauthorized action, contaminated task or critical regression ends the pilot. Later entries make the ledger invalid, and a stopped pilot cannot meet L2 even if the cause was fixed.
- **Rollback:** the plan names an owner and written steps.

The five-family minimum and the 40% cap are this repository's proposal, not a product rule. The owner can change them before approving a plan.

## What a number means here

43 of 50 meets the 85% rule. It is still a small sample: its 95% Wilson interval runs from about 74% to 93%.

A rehearsal uses `rehearsalPlan()` and `rehearsalLedger()`. Its results are labelled synthetic, and every L2 gate reports `synthetic` instead of `met`.

## Limits

- Records are taken at their word. The tool checks that names differ and digests are well formed. It cannot check who wrote a record or whether a receipt is true.
- `qualified` is always `false`. A level changes only when someone other than the producer accepts the receipts in review.
