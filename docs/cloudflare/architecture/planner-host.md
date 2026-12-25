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
| `requestApproval`, `apply`, `settle`, `unsettled` | What a host offers. A caller names a plan and a request id, nothing else |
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

## Starting it

Records and plans must be on stores that outlive the process, or `connect` throws
`HOST_UNSAFE`. A test says `simulated: true` to use memory. The engine, the ledger and
the plan store must be the real classes. A test also lists every file outside the test
helpers that uses a stand-in.

Give `PLANNER_REASONS` to the ledger, or it drops the planner's words from the records.

## Limits

- `FileJournal` is for one process on one machine. A deployed broker needs its own store, and the owner has to choose the host first (#72).
- The approvals of #83 live in memory. After a restart a plan needs a new one. A plan that was reserved stays used.
- There is no real `StateReader` or `ChangeSender`. The tests use the planner's simulated provider.
- The provider never shows a Worker secret, so such a write always ends as `ACCEPTED_UNSEEN` and a person settles it.
- A change set of the planner is not carried out as one. Each plan needs its own approval.
- All bound fields come from the planner. If it reads a wrong price or owner, the approver sees the wrong one.

## Roll back

Stop the host and keep both journals. Remove `host/` and this file. Nothing else imports it.
