# Change planner

`src/cloudflare/changes/planner` turns one typed intent into one plan that a person can review, or refuses. It also holds the only path from a plan to an effect, which the executors of #96, #97, #98 and #99 share.

Everything here is offline. There is no Cloudflare client, no token and no way to add one by configuration. Every receipt says `evidence: "simulated"`.

## What it takes and gives

`change.validate` and `change.plan` are class L tools in the envelope of #62. Input:

| Field | Meaning |
| --- | --- |
| `action` | `create`, `configure`, `update`, `deploy`, `rollback` or `delete` |
| `kind` | one of the 17 kinds in [`kinds.json`](../../../contracts/cloudflare/changes/planner/kinds.json) |
| `target`, `targetRef` | the resource; both must be the same handle |
| `desiredRef` | a typed desired state, [`desired-state.schema.json`](../../../contracts/cloudflare/changes/planner/desired-state.schema.json) |
| `snapshotRef` | a recent observation of the resource |
| `ownerRef` | the ownership claim the caller relies on |

The answer is a [`change-plan.schema.json`](../../../contracts/cloudflare/changes/planner/change-plan.schema.json) document. The handles are opaque. The caller cannot give a path, a URL, an account ID, SQL, a command or a secret: the schemas are closed, and a second check names what it found without repeating it.

| Plan field | Why it is there |
| --- | --- |
| `ref`, `digest` | The handle comes from the digest, so a changed plan is another plan. |
| `changeDigest` | Equal for equivalent intents at any time. |
| `beforeDigest`, `afterDigest`, `diff` | State is normalized first: defaults filled in, sets sorted, named lists compared by name. |
| `owner` | The one manager, its state version and a digest of its claim |
| `preconditions` | Checked again before dispatch: state, owner, policy, prices, dependencies, evidence |
| `risk`, `riskReasons`, `approval` | The class, why, and how many people must agree |
| `estimatedCost` | A recorded price, or `unknown` with a reason. Never a guess |
| `dispatch` | `executor`, `review-only` or `none` |
| `rollbackRef`, `recovery` | What recovery would aim at. It is always a new change with its own approval. |

A plan lives as long as the policy says and never longer than 24 hours.

## Example: a plan

A new upload that also drops a binding. The caller had to name the removal, and that alone moves it from class D to H.

```text
update worker.version: app-dev (development)
  plan      plan_5510600b800bfea0eb1d6624f9f957d6b7c44ba9
  class     H (KIND_D, REMOVAL)
  approval  1 person other than the actor, once, for this exact plan
  owner     wrangler, state version 7
  sent by   executor, worker.version.upload, needs "Workers Scripts Write"
  effects   STAGED_VERSION
  cost      0.00 USD a month (prices c913ebf3374c)
  valid     2026-01-01T00:00:00.000Z to 2026-01-01T00:15:00.000Z
  recovery  restore-previous-state, aims at snap_5f26b1e5df2619c6ec64505be38944969ab2fbb8, needs its own approval
  before    9a0d4f968d29a310ff3f1059ab5118b9669ef6126e5e596acaafe594da0b8ae6
  after     6992e2716f9cb725b0fbaafb6a24733053945e74f30ff8bc9fcd6df277448995
  needs     d1.database db_main01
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
4. That manager may have no unapplied change of its own. Otherwise `OWNER_PENDING`.

Terraform and Pulumi resources always give a review packet. So do Wrangler-owned settings, routes and queues: a direct edit would be undone by the next deploy. A packet tells a person where to make the change. Nothing applies it.

An existing resource is never adopted, also not when only the name matches.

## Risk

The class is the highest of the kind's floor, the environment, sharing, and every changed field. Each field has its own class, so cutting a change into pieces cannot hide one. In a set, every member carries the class of the worst member, and the budget counts the sum plus what is already approved this month.

| Class | When | Approval |
| --- | --- | --- |
| D | An isolated development resource | One person |
| H | Preview, production, shared resources, removals, DNS, routes, TLS, WAF, Access, settings, secrets, migrations, a budget decision | One person |
| X | Any deletion, in every environment; editing or reordering applied migrations | Two people, evidence of recovery, and a policy that switches deletion on |

An approver is a person and is never the actor. Preview counts as H because the product's preview runs with production settings.

## From a plan to an effect

1. **Check without calls.** The plan is verified on its own, then the policy, operation, prices, ownership, desired state, evidence and grant. A refusal here has made no provider call, and is audited.
2. **Reserve.** The ledger consumes the grant and reserves the target in one step.
3. **Read** the target and its dependencies. Any difference from the plan ends it. The grant is spent, because the plan is dead anyway.
4. **Store the start, then write once.**
5. **Read back.** The receipt says `succeeded` only when the wanted state was seen.

A lost answer gives `unknown`. `observe` then only reads, and nothing else may touch that target. It concludes `NOT_APPLIED` only after the time in which the write could still land: one minute for most kinds, one day for DNS, plus 30 seconds. A state that is neither old nor new stays `DIVERGED` until a person looks.

If the ledger fails before the start is stored, nothing is sent. If it fails after the write, the entry stays open and `observe` closes it.

## Reasons for a refusal

| Reason | Meaning |
| --- | --- |
| `FORBIDDEN_URL`, `_SQL`, `_COMMAND`, `_SECRET` | The desired state holds text that no change may carry |
| `DESIRED_INVALID`, `DESIRED_MISMATCH`, `KIND_UNKNOWN`, `ACTION_UNSUPPORTED` | The request does not fit the contracts |
| `SNAPSHOT_MISSING`, `_STALE`, `_INCOMPLETE`, `_INACCESSIBLE`, `_MISMATCH` | The current state is not known well enough |
| `UNKNOWN_MANAGED_FIELD` | The live resource has something the schema does not know, and an update could lose it |
| `ALREADY_EXISTS`, `NAME_TAKEN`, `TARGET_ABSENT` | The action does not fit what is there |
| `OMITTED_FIELD`, `REPLACEMENT_REFUSED` | The change would remove something silently, or need a new resource |
| `DEPENDENCY_MISSING`, `DEPENDENCY_ENVIRONMENT`, `DEPENDENTS_EXIST` | Something it needs is not there, belongs to another environment, or still needs it |
| `COST_UNKNOWN`, `COST_OVER_CAP`, `DESTRUCTIVE_DISABLED`, `RECOVERY_REQUIRED`, `OPERATION_BLOCKED`, `OPERATION_CHANGED` | The policy or catalogue does not allow it |
| `SET_OVERLAP`, `SET_SCOPE`, `SET_CYCLE`, `SET_SIZE` | The changes do not form one set |

## What it needs from other issues

`ports.ts` lists the shapes. They are this queue's request. None of the owning issues had published a contract when this was written, so in-memory stand-ins in `testing.ts` are used, for tests only.

| Port | Owner | What must hold |
| --- | --- | --- |
| `Catalogue` | #73 | An unknown or inactive operation blocks |
| `ApprovalSource` | #83 | Answers only for grants it issued and has not revoked |
| `Ledger` | #84 | Commits before it answers. Consuming the grant and reserving the target is one step |
| `SnapshotStore`, `Observer` | #85 | Says "inaccessible", never "absent", when it may not look |

## Limits

- The planner trusts its ports. A ledger that is not durable, or an approval source that invents grants, breaks the guarantees.
- `isolated` is a fact the snapshot attests. The planner cannot check it.
- The check for secrets is a second line. The closed schemas are the first.
- Permission names and paths are candidates from Cloudflare's documentation, read on 2026-12-24. They were not tried against an account.
- A readback that shows the wanted state counts as success, also when something else made it.
- Cost is only what the price book says. Usage charges are not modelled.

## Undo

The code has no state and nothing calls it yet. Reverting the pull request removes it.

After changing a schema: `node bin/run.mjs src/cloudflare/changes/planner/emit-contracts.ts`.
