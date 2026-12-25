# The planner on the durable ledger

`src/cloudflare/changes/ledger` connects the change planner (#89) to the [audit ledger](../identity/audit.md) (#84). With it, a process that restarts still knows which changes were sent and which grants were used. Everything is offline and simulated, like the two sides it joins.

```ts
const journal = await Ledger.open({ store, project, environment, clock, ids, codes: LEDGER_CODES });
const ledger = new DurableLedger({ projectRef, journals: { development: journal }, home: 'development', plans, actors, budgetMicroUsd });
```

`DurableLedger` implements the planner's `Ledger` port and has no state of its own. An entry is read from the journal and the stored plan. The journal holds digests of the plan, the target and both states, so another plan in the store is found out (`PLAN_MISMATCH`), and a missing one stops everything (`PLAN_MISSING`). Keep plans at least as long as the journal keeps records.

| Planner | Journal |
| --- | --- |
| `reserved` | `reserved` |
| `pending`, `STARTED` | `started` |
| `pending`, `PROPAGATING` and `unknown` | `unknown`, with the code as its reason |
| `succeeded`, `failed` | the same |
| `reconciled` | `reconciled`, `applied` or `not-applied` |

After a restart a reserved change ends as `NOT_STARTED`, and a started one is `unknown` with `NO_ACK`.

## Where the rules differ, the stricter one holds

| Situation | Planner alone | With this ledger |
| --- | --- | --- |
| A change has no known result | Its own target is closed | The whole environment is closed: `RECONCILE_FIRST`, also for a rollback |
| Another change was reserved before that | It goes on | It ends as `RECONCILE_FIRST`, with its approval used up |
| The answer was lost and our own mark was seen | The target is free at once | The target stays closed for 15 minutes after the loss: `TARGET_QUIET` |
| Known costs of 30 days pass the budget | Not checked here | `COST_OVER_BUDGET` |
| An actor or project without a place in the ledger | Not checked here | Refused |

The first and the last three of these use up neither the plan nor the grant. To open the environment again, look at the open change with the same tool and plan, or let a person settle it.

One rule of the journal was made narrower. If the provider did accept the write and it is seen later, no answer was lost, so there is no wait of 15 minutes. The journal knows this from the reason on its own record, so `DurableLedger` refuses a journal that was opened without `LEDGER_CODES`.

## Limits

- `reconcile` takes the word of its caller. In a recovery case that is a statement of a person which the case has checked, but no signature. The signed way is `AuditedPolicy.resolve`, and this ledger understands its result.
- A plan without a known price counts as zero in the budget. Only USD is accepted.
- The journal knows a target by a digest of its handle. A writer that uses the inventory's alias for the same resource is not seen as the same target. It is still held up while a result is unknown.
- One journal that has stopped stops new changes in every environment, until it is opened again. The answer to a write that is already on its way is still recorded, if its own journal works.
- If its own journal fails on exactly that line, the answer is lost. An accepted write then reads as `NO_ACK` and, if it is not seen, as `NOT_APPLIED` after the usual wait. It could still land after that.
- A grant counts once in the project. Two processes with journals of different environments do not see each other's use until they open the journals again, so one process has to hold all of them.
- A code that is not in `codes.ts` is kept as `OTHER`. A test looks for new ones.
- No durable `JournalStore` or `PlanStore` for a deployed broker exists yet. The locks of the edge and recovery changes and the stored cases need one too.

## Roll back

Give the planner no ledger, so that nothing can be sent. Keep the journal and the plans. Do not go back to a ledger in memory: it has forgotten what was sent.
