# Policy: who may do what, once

Issue #83, under the risk classes of #62. Everything here is offline and simulated. The operations in the tests are invented and grant nothing.

The rule is simple: what this engine does not allow is denied. The answer comes from the operation catalogue (#73), the signed project profile (#75), a stored plan (#89) and signatures of people. A model can ask. Nothing it says about risk, role or approval is read.

## Order of checks

| Step | Refusal |
|---|---|
| Is the session live, and is the operation registered? | `SESSION_NOT_LIVE`, `UNKNOWN_OPERATION` |
| Does the target handle belong to this session? | `TARGET_NOT_AVAILABLE` |
| Is the operation on and reviewed, with everything it uses, and is the emergency stop off? | `OPERATION_DISABLED`, `EMERGENCY_STOP` |
| Does it fit this kind of target, and does the profile list it at this risk? | `TARGET_KIND`, `NOT_IN_PROFILE` |
| May this role ask for this class? | `ROLE`, `ENTITLEMENT`, `DESTRUCTIVE_DISABLED` |
| Is there a current plan for this target? | `PLAN_REQUIRED`, `PLAN_INVALID` |
| Do state, preconditions and cost still hold? | `STATE_CHANGED`, `PRECONDITION`, `COST_UNKNOWN`, `COST_OVER_BUDGET` |
| Did the right people approve exactly this? | `RECOVERY_EVIDENCE`, `APPROVAL_REQUIRED`, `APPROVAL_REJECTED`, `APPROVAL_USED` |

`IDENTITY_UNAVAILABLE`, `APPROVAL_UNAVAILABLE` and `STATE_UNAVAILABLE` mean that a fact could not be read. That is a refusal, never a pass.

`discover` runs the checks up to the role with the same code, so it does not list what a call would refuse outright.

## Risk

The class is the highest of five sources: what the operation registered for this environment, the floor for its effect and impact, the kind of target, the plan, and every operation it uses. A source can raise the class. None can lower it. What it uses counts as a write to every kind of target it is registered for. An unknown name counts as X.

| Class | Who may ask | Needs | Slot |
|---|---|---|---|
| L, R | Observer and up | Nothing more | None, `read` |
| S | Observer and up, with the `sensitive-read` entitlement | One grant, up to 1 hour, reusable, for this session and target | `sensitive-read` |
| D | Developer and up, in development only | Plan and one grant | `development` |
| H | Operator | Plan and one person, up to 15 minutes | `development` or `production` |
| X | Operator on the separate destructive list, which is empty by default | Plan, recovery evidence and two different people | `destructive` |

An approver cannot run operations. In preview and production, no write is below H. Writes to DNS, routes, TLS, WAF, Access, secrets, migrations, account security and billing are H in development too, also when the operation has a harmless name but the target is such a resource.

## Approval

```
          approve (H)                     dispatch
 open ───────────────────────► approved ───────────► used
  │  approve, then confirm (X)     │
  ├── reject ──► rejected ◄────────┘ reject
  └── time, new epoch ──► expired
```

1. `requestApproval` builds the request. The broker picks the nonce.
2. The approver sees the whole request and signs all of it. The broker keeps its own copy and compares every byte.
3. `submitApproval` gives the document to an `ApprovalVerifier`. That is a separate component: this process can check a signature and cannot make one.

A request binds: session, subject, role, project, environment, operation and its definition, target, risk, plan digest, prior and later state, artifact, preconditions, rollback reference, plan expiry, cost, recovery evidence, policy revision, profile version, epoch and nonce. If any of them changes, nobody has approved it.

Nobody approves their own request. `person:builder` cannot approve for `agent:builder` either. If an agent has another name than the person behind it, this check cannot see it: give both the same name, or leave that person out of the approvers.

## Dispatch

`dispatch(session, action, effect)` is the only way to an effect:

1. Decide with local facts. A denial ends here, without a provider call.
2. Read the state of the target and decide again.
3. Consume the approval in the reservation store, in one step.
4. Read the state and decide a third time, for exactly what was reserved. A stop, a revocation, a rejection or drift since step 2 ends here. The approval stays used.
5. Run `effect` once.

`stateOf` reads a target again without an effect, for the readback after an unclear write. A `PolicyRefusal` names in `usedApproval` the approval it had already used up.

A state read that takes longer than 30 seconds counts as failed. A plan runs once, whoever asks and whatever was approved. All reserved costs of a project and environment together must fit its budget.

There is no retry. An error from `effect` does not say whether the provider acted. Issue #84 records it as unknown and asks for a read before anything else happens.

Credentials open only while step 2, 4 or 5 runs. The state reads get the `read` slot, for this target and for registered class R reads.

## Success and refusal

[Request](../../../contracts/cloudflare/identity/policy/examples/approval-request.dns-change.json), [approval](../../../contracts/cloudflare/identity/policy/examples/approval.dns-change.json), [decision](../../../contracts/cloudflare/identity/policy/examples/decision.approved.json). The same action a second time: [`APPROVAL_USED`](../../../contracts/cloudflare/identity/policy/examples/refusal.approval-used.json).

## When to call a person

| Reason | Do |
|---|---|
| `STATE_CHANGED`, `PRECONDITION`, `PLAN_INVALID` | Make a new plan from the current state and ask again |
| `SESSION_NOT_LIVE` | Open a new session. If it repeats, look at the credentials and the profile |
| `APPROVAL_USED` after an unclear result | Read the target first. The change may have happened |
| `EMERGENCY_STOP` | The person who engaged it decides |
| `COST_UNKNOWN`, `COST_OVER_BUDGET`, `NOT_IN_PROFILE` | The project owner changes the profile, or the answer stays no |
| `RECOVERY_EVIDENCE` | Prove a restore first |

A lost or leaked approver key: call `revokeSubject('person:…')`. It ends every open request and session. Then remove the key from the verifier. For provider credentials see [profile](profile.md).

## Limits

- `MemoryReservationStore` works for one process and forgets on restart. Open requests also live in memory and end with the epoch, so a restart asks for new approvals and cannot reuse old ones. A durable store is #84.
- There is a moment between the last read and the provider's own write. Where the provider supports a condition on the version, the adapter should send it.
- `state-unchanged` is the only precondition built in. An unknown one is refused.
- `MemoryReservationStore` adds up costs until it is restarted.
- One subject can have 100 open requests in a project, and there are 1,000 places in all.
- An error thrown by `effect` reaches the caller unchanged. `AuditedPolicy` of #84 hides it.
- Only costs in US dollars can be compared with the budget.
- Signatures and approver keys are synthetic. No approval service exists.

## Roll back

Remove the policy directories and this file. Without an engine, #75 opens only the `read` slot.
