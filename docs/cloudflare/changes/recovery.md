# Release verification and recovery

`src/cloudflare/changes/recovery` watches one release of the paired frontend and API until it is proven healthy, and prepares the way back when it is not. It is issue #99 and builds on the [planner](planner.md) (#89) and the [Worker release](dev-release.md) (#96).

Everything here is simulated. There is no Cloudflare client and no token, a write leaves only for a simulator, and every receipt says `evidence: "simulated"`. No production command was run.

## What it promises

- A release is healthy only after a separate probe saw the right version, the right pair and enough good requests, after the change. Nothing else makes one healthy: not an accepted call, and not a person.
- A rollback is always a new case with its own plan and its own approval. A failed release never goes back on its own.
- Rolling back a Worker restores no database, no Durable Object data and no frontend. When one of them would not fit, the case halts and says what is needed.
- A call whose answer was lost is looked up, never repeated.

## One case

| Purpose | What it does |
| --- | --- |
| `verify` | Proves that what serves now is healthy. It changes nothing. This is how the first known good release is made. |
| `promote` | Sends the new Worker version its approved shares of the traffic (`limits.stages`), checks each one, then waits for the frontend. With an incident it is a **fix**: it may start from a split or from a bad release, and the approver confirms `FIXES_FORWARD`. When its version has a share already, the case starts by checking that share. |
| `rollback` | Brings back a known good pair. It needs an incident with a start time. |

`openCase` reads the service and writes down a packet that cannot change any more: both releases, Worker version and traffic, D1 and Durable Object history, bindings, assets, the limits, the findings and the steps. `look` reads again and moves the case on. Neither sends a write.

A service has one open case. An incident replaces whatever is open, unless the outcome of its last change is unknown. Without an incident only a case that changed nothing makes room, and never a rollback.

| Status | Meaning |
| --- | --- |
| `open` | The next step or the next check is known. `code` says which. |
| `halted` | It may not start. `needs` says what a person has to do. |
| `failed` | It ended without a healthy release. |
| `verified` | Healthy, with a receipt and a new known good reference. |

Two tools of the [catalogue](../architecture/catalog.md) make the changes. Both are class H in every environment, so no model and no development grant can approve them.

| Tool | Call | Permission |
| --- | --- | --- |
| `release.promote`, `change: "traffic"` | `POST …/workers/scripts/{script}/deployments` | Workers Scripts Write |
| `release.promote`, `change: "pages-rollback"` | `POST …/pages/projects/{project}/deployments/{id}/rollback` | Pages Write |
| `worker.rollback` | `POST …/workers/scripts/{script}/deployments` | Workers Scripts Write |

They take `planRef`, `grantRef` and `knownGoodRef`. The answer stays `pending`, with the handle of the case as the job, until the case is verified. Then it is `ok` and `evidenceRefs` holds the handles of the ledger entry and of the recovery, identity, health and rollback receipts.

**The frontend goes out by hand.** A Pages deploy uploads files first, and the product has a command for that. The case only recognises the result. The person adds a note to the product's command, with the artifact digest and build ID of the release:

```bash
../node_modules/.bin/wrangler pages deploy ../dist/public --project-name scenographist --branch main --force --commit-hash <commit> --commit-message "artifact=<sha256> build=<build id>"
```

Run it from `cloudflare-pages` in the product. The product needs this `--force` only to make its pinned Wrangler target Pages. It has nothing to do with the `force` of a Worker deployment, which this code never uses.

Without the note the running frontend cannot be tied to a release. During a release the case then ends with `OTHER_RELEASE`, and a new case halts with `SERVING_UNKNOWN`.

## Can it go back?

`coverage` answers this for a promotion, before it starts.

| Coverage | Meaning |
| --- | --- |
| `worker-only` | The earlier Worker also fits the new frontend. |
| `paired` | Both sides have to go back. |
| `none` | A migration was added, or the earlier frontend or Worker version is gone, or a secret changed since. A Worker version that still serves counts as gone once it is not among the 100 newest. The only way is forward. The approver sees `NO_WAY_BACK` and has to confirm it. |

The verdict on migrations is the product's own `rollbackReceipt`. A test compares it with the product's code at the pinned commit for 3,600 pairs of releases.

The order of a rollback comes from the API contracts. The frontend goes first when the earlier one understands the API that still runs. When neither order avoids a gap, the finding is `GAP_BETWEEN_SIDES`.

## Stop conditions

These halt a case before anything is sent. Every one is checked again right before each write, after the service is reserved.

| Finding | What a person has to do |
| --- | --- |
| `SERVING_UNKNOWN`, `STATE_UNKNOWN`, `VERSION_CHANGED` | Find out what runs. |
| `SPLIT_TRAFFIC`, `BASELINE_NOT_SERVING` | Finish or take back the other release first. |
| `NOT_KNOWN_GOOD`, when it expires on the way | Verify a release first. References expire. If a bad release serves, a fix is the way out. |
| `MIGRATIONS_PENDING` | Migrate first, with the approval that #97 asks for. |
| `CLASS_MIGRATION`, `CLASSES_AHEAD` | A full deploy. A version upload cannot carry a class migration, and a rollback cannot cross one. |
| `DATABASE_AHEAD`, `HISTORY_DIVERGED`, `MIGRATION_DRIFT` | Fix forward, restore the database, or reconcile it. |
| `BINDING_GONE`, `BINDING_INCOMPATIBLE`, `SECRET_CHANGED` | Compare the bindings. A secret that changed since is not part of the old version. |
| `VERSION_GONE` | Deploy the Worker again from source. Only the 100 newest versions can get traffic, so an older one cannot keep a part of it during a release either. |
| `FRONTEND_GONE`, `ASSETS_MISSING`, `ASSETS_UNKNOWN`, `FRONTEND_OTHER_API` | Deploy the frontend again, or correct its service binding. |
| `PAIR_INCOMPATIBLE`, `OLD_CLIENTS_BREAK` | Roll back both sides, or fix forward. |

These do not stop it, but the approver has to confirm exactly this list for this plan and this case, also when it is empty: `OPEN_TABS_BREAK`, `OPEN_TABS_LOSE_ASSETS`, `DATA_UNUSED`, `UNTRIED_PAIR`, `NO_WAY_BACK`, `GAP_BETWEEN_SIDES`, `FIXES_FORWARD`, `SETTINGS_GO_BACK`, `OLD_BINDING_RETURNS`. `MIGRATED_AHEAD` only informs: the database is newer than the code that is being verified, as it is between migrating and releasing.

These end a case that is on its way: `ERROR_RATE`, `TOO_SLOW`, `OLD_CLIENTS_FAIL`, `UNHEALTHY`, `PAIR_INCOMPATIBLE`, `HEALTH_OVERDUE`, `OTHER_RELEASE`, `OTHER_HAND`, `TOO_MANY_TRIES`, `LIMITS_CHANGED`, `NOT_KNOWN_GOOD`, `PACKAGE_CHANGED`. `OTHER_RELEASE` needs two looks a minute apart, because one can be an old answer. A rollback that ends this way says `RESTORATION_FAILED`.

A share that passed is measured again before every further step, over the latest few minutes. Without an answer nothing more is sent. A plan made before the share had passed is refused (`plan-too-old`). Traffic that somebody else served in between ends the case with `OTHER_RELEASE`, also when it is gone again. If our own change replaced somebody else's, the history says `OVERWROTE_RELEASE`: a release then stops, and a rollback goes on. The same split set by somebody else is not taken for ours (`OTHER_HAND`), because a deployment of ours carries the key of its plan.

The history also says `OLD_CLIENTS_NOT_SEEN` when no older frontend sent a request, and `MIGRATED_AHEAD` when the database moved during a check. An incident keeps its first start, however often a case is opened for it.

An unknown release and an expired reference are refused before anything is read from the provider (`PACKAGE_UNKNOWN`, `NOT_KNOWN_GOOD`), so there is no case for them.

## Production checklist

Nothing in this repository can do these steps. They are for the people who will.

**Roles.** The *owner* runs the release and may not approve it. The *approver* reads the plan, its findings and the way back. The *verifier* reads the probe and the receipt, and is not the owner. The code enforces that the approver is a person other than the caller. It does not record who the verifier was, so write that down.

Before the release:

- [ ] The product's own preflight passes for the target.
- [ ] A known good reference exists and has not expired. If not, run a `verify` case.
- [ ] Migrations are applied and backed up.
- [ ] The approver knows the coverage. With `none`, a fix forward or a database restore is planned.
- [ ] The limits are the current ones: stages, soak time, error rate, response time, time to recover.
- [ ] Nobody else is releasing this service.

During the release:

- [ ] One plan and one approval for each share of the traffic. Do not go on while the code is `CHECKING`.
- [ ] Deploy the frontend only at `PERSON_NEXT`, never earlier.
- [ ] After a lost answer, look. Do not send again while the code is `CHANGE_OPEN` or `OUTCOME_UNKNOWN`.
- [ ] If it stays like that for more than 15 minutes, somebody else may have deployed over it. A person who is not the caller looks at the provider and writes a [settlement](../../../contracts/cloudflare/changes/recovery/settlement.schema.json) for the state they saw. `settleCase` then closes the change. It sends nothing.

After a failure:

- [ ] Write down when the incident began. Recovery time counts from there.
- [ ] Open a `rollback` case. If it halts, follow `needs`. Do not force it: Cloudflare offers `force` when a secret has changed, and this code never uses it.
- [ ] A change without an answer blocks everything else, also a rollback (`OUTCOME_OPEN`), until it shows up or 15 minutes have passed. Traffic stays as it is during that time. If that is too long, a person changes it in Cloudflare and writes a settlement once the 15 minutes are over.
- [ ] A call that died after it reserved the service, but before it sent anything, is cleared by the next call when its case is over or its plan has expired. Nobody has to do anything.
- [ ] When the database is ahead, release a fix: a `promote` case with the incident.
- [ ] After `RESTORATION_FAILED`, people take over. Fix forward and look at the provider.
- [ ] Keep the case, the recovery receipt and the ledger entries with the incident.

## Example: success

```text
promote  ref_case-…  READY         10 percent, plan and approval 1
                     CHECKING      5 minutes of good numbers
                     READY         100 percent, plan and approval 2
                     CHECKING
                     PERSON_NEXT   a person deploys the frontend
                     CHECKING      everything is read once more
                     HEALTHY       verified, new ref_good-…
```

## Example: refusal

```text
rollback ref_case-…  halted  DATABASE_AHEAD
  needs     FORWARD_FIX, RESTORE_DATABASE
  receipt   verdict blocked, reasons d1-migrations-added, d1Added 0003_third.sql
  sent      nothing
```

## Tests

```bash
node --disable-warning=ExperimentalWarning --test 'tests/cloudflare/changes/recovery/*.test.ts'
```

`incidents.test.ts` holds one healthy release and fourteen incidents: a bad first share, a bad full release, an old API contract, failing old tabs, a missing asset, late health, a deployment by somebody else, a version that is gone, a new migration, a drifted database, a lost answer, a failed restoration, two releases at once and a class migration. `guards.test.ts` has the refusals, the exact list of outgoing calls, crashes between the parts and the redaction checks. `review.test.ts`, `review2.test.ts` and `review3.test.ts` have a test for each problem that three independent reviews found, and `states.test.ts` and `adapter.test.ts` the rest of the guards. `outside.test.ts` compares with the product (set `SCENO_PRODUCT_PATH`) and with the simulator of #74, once it is on the branch.

After a change of the schemas or tools, write the contracts again:

```bash
node src/cloudflare/changes/recovery/emit-contracts.ts
```

## Limits

- The product's health receipt has no time and names only the frontend. The probe has to say when it was made and against which Worker version, and that word is all there is.
- Traffic in between is found in Cloudflare's list of latest deployments. When the deployment that a case started from is no longer in it, the case ends with `OTHER_RELEASE`. A frontend that was switched and switched back is not noticed.
- Times are compared with the clock of this machine. If it jumps ahead by more than 15 minutes right after a lost change, that change counts as not applied while it may still land.
- Clearing a dead reservation is safe only if the ledger's `start` accepts a `reserved` entry and nothing else, checked and stored in one step. The ledger for tests does that. A real one has to do it too, or a slow call could still send after it was cleared.
- The probe, the reader of the database history, the asset check, the registry of built packages, and the sources of limits, confirmations and settlements are ports with stand-ins for tests. No real source exists for them yet.
- Cases and known releases survive a restart with `ReleaseDocuments`, see [hosted.md](hosted.md). It is one file for one process, not a store for a deployed broker.
- Cloudflare does not document how the project shows itself after a Pages rollback. The code expects the earlier deployment with its commit and note. If it finds something else, the outcome stays unknown and a person has to look. The first authorized test has to settle this.
- A Worker or frontend that was deployed by hand, without its artifact note, cannot be replaced through a plan. The case halts with `SERVING_UNKNOWN`, and people use the product's own runbook.
- Whether open tabs keep their old assets is not measured. The approver is told that they may not.
- Traffic is split by request, so one browser can meet both versions during a stage.
- A rollback of the frontend is found among the newest 100 production deployments.
- The receipt formats of the product are marked `fixture`. They stay so until the product accepts observed evidence.
