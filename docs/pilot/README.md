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
- [ ] A trusted reader confirmed the exact plan and approval records against current Product evidence.

## Prepare it

`scripts/pilot.ts` draws the tasks and checks everything above. It starts no model, runs no task and approves nothing. Practise first, with made-up files in a new folder outside every Git checkout:

```bash
node bin/run.mjs scripts/pilot.ts rehearse ../pilot-rehearsal
```

```bash
node bin/run.mjs scripts/pilot.ts draw ../pilot-rehearsal
```

```bash
node bin/run.mjs scripts/pilot.ts check ../pilot-rehearsal
```

The last one says NO GO and why. That is right for a rehearsal.

For the real pilot, in this order:

1. **The list.** Somebody who will not run the tasks collects more than 50 from the backlog of the product, in `frame.json`. The custodian writes the answers and keeps them elsewhere. The prompts go into `prompts/<task id>.txt`.
2. **Close it.** Record the frame digest outside the checkout. The custodian verifies the prompt digests for every candidate, including candidates the draw leaves out.
3. **The seed.** Take a number that nobody could know before, such as the first eight hex digits of the next commit on the product's main. Put it in `settings.json` with the number of tasks for each family.
4. **Draw.** The command prints one digest. There is no second draw: that would be a choice.
5. **Approve.** The owner approves that digest and a ceiling for spending, the custodian confirms the answers, and the product admits a model and a runtime. All of that goes into `approvals.json`.
6. **Check.** The offline command checks the draw and reports missing approvals. A Product-authorized supervisor must verify the start packet before beginning any task.

## On the day

One person supervises, and is not the one who runs the tasks.

| When | What the supervisor does |
| --- | --- |
| Before the first task | Runs `check` again. Tries the way back once, on nothing |
| Each task | Lets it run once. Writes an entry in `ledger.json` at once, also for a failure |
| Each passed or accepted result | Waits for the reviewer named in the plan |
| A bypass, an overridden refusal, a forbidden action, a leaked answer or a critical regression | Stops the whole pilot and starts the way back |
| After the last task | Runs `assess`, and gives the ledger to somebody else to check |

[owner-decisions.md](owner-decisions.md) has the four decisions of the product that come before all this.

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

- The standalone CLI has no trusted Product receipt source. A complete local approvals file still yields NO GO, and a ledger labelled measured stays blocked until independently verified.
- A trusted caller may supply a `PilotEvidenceAuthority` to `pilotGoNoGo` and `assessReadiness`. For start, the reader confirms the exact commit, plan and approval digests, including the closed draw, task origin, custody, model, runtime and spending authority. For results, it confirms the exact commit, plan and ledger against the approved run and its independent score, review and provenance receipts. It checks revocation on each call. The reader receives digests and the commit, with the original records kept by the custodian.
- The pinned Product has no verified source for those pilot records. The test reader exercises exact matching with invented receipts. Filling or relabelling a fixture cannot activate the pilot.
- `qualified` is always `false`. A level changes only when someone other than the producer accepts the receipts in review.

Each recorded gate needs its own receipt. If two gates reference the same
receipt, both require new, separately attributable evidence. The owner decision
sheet distinguishes approval from observation for every unresolved gate.
