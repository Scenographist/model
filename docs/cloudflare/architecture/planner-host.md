# The planner on the real policy and ledger

Issue #106, with #83, #84 and #89. Code: `src/cloudflare/architecture/broker-release/host/`.
It is a library for a host. This repository starts none, has no credential and calls nothing.

`execute` of the planner is the only way from a plan to a write. `AuditedPolicy.run` is the
only way from an approval to an action. `PlannedChanges` runs the first inside the second.
So a write has one approval, one reservation and one record.

## Parts

| Part | What it does |
|---|---|
| `JournalPlanStore` | Keeps plans on a `JournalStore`, chained and verified. A plan edited under its reference is refused |
| `PlannedChanges.ports` | What the policy engine asks: the plan, the state of its target, the recovery evidence, how long a readback has to wait |
| `requestApproval`, `apply`, `settle`, `unsettled` | What a host offers. A caller names a plan and a request id, and may add a guard, which can only stop the write |
| `StateReader`, `ChangeSender` | The adapter that the host brings. Each gets a lease for one resource, for reading or for the one write |
| `refs.ts` | Names of a project's resources that outlive a session. A plan for anything else is `PLAN_INVALID` |

The planner's `Ledger` port is a view of the entry that the real ledger has already
reserved and started. Its `ApprovalSource` shows what was signed, and nothing once the
approval was rejected, has expired or lost its approver.

## What an approval binds

The reference of a plan is made of the digest of all its fields: account, environment,
resource, operation and its definition, change, artifact, prior state, class, policy,
expiry, owner. The approval binds that reference, and the session, subject, role,
project, environment and target of the policy engine. Any other value is another plan,
and nobody has approved that.

## Guards

Releases, state changes, edge changes and recoveries read dependants, locks and samples once
more right before the write. They hand that check to `apply` as `guard`. The host says with
`needsGuard` which plans need one, and such a plan without a guard is `GUARD_MISSING`, with
its approval unused. There is no default, so a host cannot drop the checks by accident.

## What an outcome means

| Status | Code | Meaning |
|---|---|---|
| `ok` | | The target shows the change. Without a receipt, the answer was lost and a read has shown it |
| `denied` | | Nothing was sent. If the planner refused before the reservation, the approval is still good |
| `failed` | `PROVIDER_REFUSED`, `NOT_SENT` or a word of the planner | Nothing happened, and the approval is used up |
| `unknown` | `NO_ANSWER` | Nobody knows. `settle` reads again. "Not applied" needs the time that this kind of change takes to show |
| `unknown` | `ACCEPTED_UNSEEN` | The provider took it and the target does not show it. Waiting never makes that "not applied". The target or a person settles it |

While a write is unknown, the ledger takes no other write for its target. After a restart,
`unsettled()` lists the plans to settle, and the waiting time starts again.

The provider's yes is recorded as `accepted` before the target is read. So a process that ends
during that read leaves `ACCEPTED_UNSEEN` and not a write that may count as "not applied".
A yes that comes after the deadline is recorded too, and the write stays `unknown` until the
target shows it or a person settles it. Only a yes that comes after the full waiting time, when
the write was already settled, is too late.
Between the yes and its line, a few milliseconds remain. A process that ends there looks like
one that lost the answer: "not applied" needs the full waiting time, and the target stays
quiet meanwhile.

`AuditedPolicy.reconcile` settles by record what `settle` settles by plan, so an operator's
desk or a job needs no plan reference.

## Starting it

Records and plans must be on stores that outlive the process, or `connect` throws
`HOST_UNSAFE`. A test says `simulated: true` to use memory. The engine, the ledger and
the plan store must be the real classes. A test also lists every file outside the test
helpers that uses a stand-in.

Give `PLANNER_REASONS` to the ledger, or it drops the planner's words from the records.

## Limits

- `FileJournal` is for one process on one machine. A deployed broker needs its own store, and the owner has to choose the host first (#72).
- The approvals of #83 live in memory. After a restart a plan needs a new one. A plan that was reserved stays used.
- A rejection counts until the policy engine starts the write, which is before the planner's last reads. After that the engine refuses it and says so. Revoking the approver still works.
- An emergency stop that arrives while the credential for the write is already being handed out comes too late for that one write. Every earlier one stops it.
- The sender gets no credential after `notAfter`. That is checked when the store has opened it, so a slow store does not make a write late. The time on the network still counts to the provider's side.
- There is no real `StateReader` or `ChangeSender`. The tests use the planner's simulated provider.
- The provider never shows a Worker secret. A write that it accepted is `ok`, with `ACCEPTED_NOT_VERIFIABLE` in the receipt: nobody has seen the value. Without an answer a person settles it.
- A stored plan that no longer follows the rules of the planner can be settled, and not approved or carried out. That needs its target and digests to keep their names, so a new format of plans should be merged before any host has stored some.
- A change set of the planner is not carried out as one. Each plan needs its own approval.
- All bound fields come from the planner. If it reads a wrong price or owner, the approver sees the wrong one.

## Roll back

Stop the host and keep both journals. Remove `host/` and this file. Nothing else imports it.
