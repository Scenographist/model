# Change planner

`src/cloudflare/changes/planner` turns one typed intent into one plan that a person can review, or refuses. It also holds the only path from a plan to an effect, which the executors of #96, #97, #98 and #99 share.

Everything here is offline. There is no Cloudflare client, no token and no way to add one by configuration. Every receipt says `evidence: "simulated"`.

## What it takes and gives

`change.validate` and `change.plan` are class L tools of the [operation catalogue](../architecture/catalog.md) (#73). They use its handles, risk classes, request and result. `fragment.ts` replaces the catalogue's stand-in for them.

| Field | Meaning |
| --- | --- |
| `action` | `create`, `configure`, `update`, `deploy`, `rollback` or `delete` |
| `kind` | one of the 18 kinds in [`kinds.json`](../../../contracts/cloudflare/changes/planner/kinds.json) |
| `target` | the resource |
| `desiredRef` | a typed desired state, [`desired-state.schema.json`](../../../contracts/cloudflare/changes/planner/desired-state.schema.json) |
| `snapshotRef` | a recent observation of the resource |
| `ownerRef` | the ownership claim the caller relies on |

`change.plan` stores the plan and answers with the shared `Plan` of #62 plus the changed paths. The values stay in the stored [`change-plan.schema.json`](../../../contracts/cloudflare/changes/planner/change-plan.schema.json), which the approver reads. A refusal has its reason as the only warning, such as `omitted-field`. `change.validate` runs the same rules, stores nothing, and lists every problem.

The caller cannot give a path, a URL, an account ID, SQL, a command or a secret: the schemas are closed, and a second check names what it found without repeating it.

| Plan field | Why it is there |
| --- | --- |
| `ref`, `digest` | The handle comes from the digest, so a changed plan is another plan. |
| `changeDigest` | Equal for equivalent intents at any time. |
| `beforeDigest`, `afterDigest`, `diff` | State is normalized first: defaults filled in, sets sorted, named lists compared by name. |
| `projectRef`, `scopeRef`, `target` | Project, account, and the resource with its environment. A plan of another project is refused (`PLAN_FOREIGN`). |
| `owner` | The one manager, its state version and a digest of its claim |
| `preconditions` | Checked again before dispatch: state, owner, policy, prices, dependencies, evidence |
| `risk`, `riskReasons`, `approval` | The class, why, and how many people must agree |
| `estimatedCost` | A recorded price, or `unknown` with a reason. Never a guess |
| `dispatch` | `executor`, `review-only` or `none` |
| `verification` | How the outcome is judged: `readback` of `expectedDigest`, or `acceptance-only` for a state that the provider never shows |
| `rollbackRef`, `recovery` | What recovery would aim at. It is always a new change with its own approval. |

Outside development, sending traffic to a Worker version is `release.promote/traffic`, not `worker.deploy/traffic`. The call is the same, but no development grant fits it. A rollback is class H in every environment.

A plan lives as long as the policy says and never longer than 24 hours.

## Example: a plan

A new upload that also drops a binding. The caller had to name the removal, and that alone moves it from class D to H.

```text
update worker.version: app-dev (development)
  plan      ref_plan-6a1bb76ce87ed5707c5946f8887604c45ed1e07b
  project   ref_project-synthetic01, account ref_acct-synthetic01
  class     H (KIND_D, REMOVAL)
  approval  1 person other than the actor, once, for this exact plan
  owner     wrangler, state version 7
  sent by   executor, worker.deploy/version-upload, needs "Workers Scripts Write"
  effects   STAGED_VERSION
  cost      0.00 USD a month (prices c913ebf3374c)
  valid     2026-01-01T00:00:00.000Z to 2026-01-01T00:15:00.000Z
  recovery  restore-previous-state, aims at ref_snap-b2f153d0f6140731c24e1d8d8b18a3a041b77ce1, needs its own approval
  before    78991d718d3f903cc8efb42dace9a0da0288bd5aced9c8e6ea3f9c0f7e44bc23
  after     f3014f95dd1abd1b4dc6c760c895c273963876ac7eabdff199b66421746e8f11
  needs     d1.database ref_db-main010000000
changes:
  ~ /artifactDigest  "aaaa…" -> "bbbb…"
  - /bindings/AI  {"ref":null,"type":"ai"}
```

The digests in the last lines are shortened here. The price is synthetic.

## Example: a refusal

The same change without naming the removal:

```text
OMITTED_FIELD: /bindings/AI would be removed; list it in removes if that is intended
```

## Who owns a resource

Each manager gives a [projection](../../../contracts/cloudflare/changes/planner/manager-projection.schema.json) of what it writes: handles and field names, with a state version. Real Wrangler files, Terraform state and Pulumi checkpoints do not fit the schema and are refused.

There is no winner between two managers. The rules, in order:

1. Every manager must have been read, and every claim needs a state version that was confirmed recently. Otherwise `OWNER_UNVERIFIED`.
2. No two claims may reach the same field. Otherwise `OWNER_CONFLICT`. Two states of one manager count as two.
3. The caller must name the claim that covers every changed field. Otherwise `OWNER_MISMATCH` or `OWNER_PARTIAL`.
4. No claimant may have an unapplied change, also not on other fields. Otherwise `OWNER_PENDING`.

Terraform and Pulumi resources always give a review packet. So do Wrangler-owned settings, routes and queues: a direct edit would be undone by the next deploy. A packet tells a person where to make the change. Nothing applies it.

An existing resource is never adopted, also not when only the name matches.

## Risk

The class is the highest of the kind's floor, the environment, sharing, and every changed field. Each field has its own class, so cutting a change into pieces cannot hide one. In a set, every member carries the class of the worst member, and the budget counts the sum plus what is already approved this month.

| Class | When | Approval |
| --- | --- | --- |
| D | An isolated development resource | One person |
| H | Preview, production, shared resources, removals, DNS, routes, TLS, WAF, Access, settings, secrets, bindings to secrets, migrations, a budget decision | One person |
| X | Any deletion, in every environment; editing or reordering applied migrations; every member of a set with one of these | Two people, evidence of recovery, and a policy that switches class X on |

A removal is more than a missing field. A setting that falls back to its default because it was left out, a set that loses a member and a handle that becomes null count too. Each must be named in `removes`.

An approver is a person and is never the actor. Preview counts as H because the product's preview runs with production settings.

## From a plan to an effect

1. **Check without calls.** The plan is copied and verified on its own, then the policy, operation, prices, ownership, desired state, evidence and grant. A refusal here has made no provider call, and is audited.
2. **Reserve.** The ledger consumes the grant and reserves the target in one step. A plan is reserved once, whoever asks.
3. **Read** the target and its dependencies. The change, dependencies and names are worked out again from what is there and what is wanted. If the plan says anything else, it ends with `PLAN_MISMATCH`: digests alone do not show that a plan hides something. Then everything of step 1 is asked again. Steps 1 to 3 share one time limit.
4. **Store the start, then write once**, within five seconds or not at all.
5. **Read back.** The receipt says `succeeded` only when the wanted state was seen.

A lost answer gives `unknown`. `observe` then only reads, and nothing else may touch that target. It concludes `NOT_APPLIED` only 15 minutes after the write was started, or later for a kind that settles more slowly (one day for DNS). That is a bound, not a proof: an even later write could still follow. If Cloudflare did accept the write, no waiting time leads to `NOT_APPLIED`. It stays open as `ACCEPTED_NOT_SEEN` and the target stays reserved, until the change shows or a person settles the entry in the ledger (#84). A state that is neither old nor new stays `DIVERGED` until a person looks.

The 15 minutes belong to the target, not to the attempt. When the wanted state is seen but no answer came, the entry closes as `APPLIED_WITHOUT_ACK`: somebody else may have made that change, and our own write may still be on its way. Until the time is over every other change of this target is refused as `TARGET_QUIET`, before its approval is used. The ledger has to answer `unanswered(targetRef)` for this. There is no such wait when the provider shows our own mark on the new state, as it does for Worker deployments: one request lands once.

`Ledger.find(planRef)` gives the one entry of a plan, so a process that restarts can tell whether it was ever reserved. A caller of `execute` can add its own last check: it runs after the reads of step 3, only reads, and stops the change with a code.

Migrations of a database have no executor at all. Their plan is a packet, and a person applies it with the product's own `npm run db:migrate:remote`.

If the ledger fails before the start is stored, nothing is sent. If it fails after the write, the entry stays open and `observe` closes it.

**Only for tests:** without `ports.host`, the provider's yes is not stored before the entry closes. If storing the end fails once, the entry looks like a lost answer, and `observe` can call it `NOT_APPLIED` after the waiting time although the provider took it. [The host composition](../architecture/planner-host.md) stores the yes first. So a real host always sets `ports.host`.

## For the issues that write

`applySpec` makes the catalogue entry of a write from the planner's own method, path and permission. `applyTool` takes `{planRef, grantRef}`, checks that the plan is for this very operation and target, and gives the shared result. `Wire` sends one request with one deadline. It tells three outcomes of a write apart: refused, accepted, and no idea.

## Reasons for a refusal

| Reason | Meaning |
| --- | --- |
| `FORBIDDEN_URL`, `_SQL`, `_COMMAND`, `_SECRET` | The desired state holds text that no change may carry |
| `DESIRED_INVALID`, `DESIRED_MISMATCH`, `KIND_UNKNOWN`, `ACTION_UNSUPPORTED` | The request does not fit the contracts |
| `SNAPSHOT_MISSING`, `_STALE`, `_INCOMPLETE`, `_INACCESSIBLE`, `_MISMATCH` | The current state is not known well enough |
| `UNKNOWN_MANAGED_FIELD` | The live resource has something the schema does not know, and an update could lose it |
| `ALREADY_EXISTS`, `NAME_TAKEN`, `NAME_MISMATCH`, `TARGET_ABSENT` | The action does not fit what is there |
| `OMITTED_FIELD`, `REPLACEMENT_REFUSED` | The change would remove something silently, or need a new resource |
| `DEPENDENCY_MISSING`, `DEPENDENCY_ENVIRONMENT`, `DEPENDENTS_EXIST` | Something it needs is not there, belongs to another environment, or still needs it |
| `COST_UNKNOWN`, `COST_OVER_CAP`, `DESTRUCTIVE_DISABLED`, `RECOVERY_REQUIRED`, `OPERATION_BLOCKED`, `OPERATION_CHANGED` | The policy or catalogue does not allow it |
| `SET_OVERLAP`, `SET_SCOPE`, `SET_CYCLE`, `SET_SIZE` | The changes do not form one set |

## What it needs from other issues

`catalogue.ts` reads the published catalogue of #73. An operation that it does not list, or lists with another call, is blocked. The writes of #96 to #99 are listed there, except deleting, configuring an R2 bucket and deploying Pages, which stay blocked.

`ports.ts` lists the other shapes. `testing.ts` has stand-ins for them in memory, for tests only. With the real policy (#83) and ledger (#84) the planner runs in [the host composition](../architecture/planner-host.md).

| Port | Owner | What must hold |
| --- | --- | --- |
| `ApprovalSource` | #83 | Answers only for grants it issued and has not revoked |
| `Ledger` | #84 | Commits before it answers. Consuming the grant and reserving the target is one step. A plan is reserved once, ever. `abandon` refuses a started entry in the same step |
| `SnapshotStore`, `Observer` | #85 | Says "inaccessible", never "absent", when it may not look |

## Limits

- The planner trusts its ports. A ledger that is not durable, or an approval source that invents grants, breaks the guarantees.
- A secret handle is not checked: nothing here knows whether the secret exists or whose it is. Such a plan says `UNVERIFIED_SECRET_REFERENCE`.
- If the process stops between the last check and the write, only the adapter can still refuse. It gets the last moment to send as `notAfter`.
- `isolated` is a fact the snapshot attests. The planner cannot check it.
- The check for secrets is a second line. The closed schemas are the first.
- Permission names and paths are candidates from Cloudflare's documentation, read on 2026-12-24. They were not tried against an account.
- A readback that shows the wanted state counts as success, also when something else made it.
- Cost is only what the price book says. Usage charges are not modelled.

## Undo

The code has no state and nothing calls it yet. Reverting the pull request removes it.

After changing a schema: `node bin/run.mjs src/cloudflare/changes/planner/emit-contracts.ts`.
