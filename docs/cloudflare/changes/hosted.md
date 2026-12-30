# Executors on the real policy engine and ledger

Issues #96, #97, #98 and #99 each have an executor: releases of a development
Worker, stateful resources, the network edge, and promotion or rollback. Each was
written against a stand-in for the ledger, the approvals and the credentials.
`src/cloudflare/changes/hosted/` connects all four to the real ones: the policy
engine of #83, the ledger of #84 and the host of #106.

Everything still runs against simulated providers. No Cloudflare request is made.

## How a change runs

```text
executor (#96-#99)          has the plan, the approval and its own last check
  -> HostedChanges          is the plan the stored one? does the caller name the right approval?
    -> PlannedChanges (#106)   what the approval binds, target state, prices, ownership
      -> policy engine and ledger (#83, #84)   decided -> reserved -> started
        -> the last check of the executor, with read permits only
        -> what allowed the change, once more
        -> HostedChanges.sender   one write, under one lease that policy opened for this plan
      -> ledger              succeeded, failed or unknown
```

`execute` and `observe` of the planner have an optional `host`. An executor whose
ports have one runs there. Its other rules do not change.

| Part | What it does |
|---|---|
| `HostedChanges` | The host. `for(session)` gives an executor its ports. `reading(...)` lets it look, and never write. |
| `LeasedTransport` | Opens a lease for each request by its path. One approval gives one write. A second one is refused here. |
| `LedgerView` | Lets an executor read the real ledger in the words of the planner. Every method that writes refuses. |
| `EXECUTOR_REASONS` | The words that a last check may put on record. A test compares them with the sources. |

## What is refused

| Case | Answer | Requests |
|---|---|---|
| no approval, or one for another plan | `APPROVAL_REQUIRED`, `GRANT_MISMATCH` | none |
| a copy of the plan that differs from the stored one | `PLAN_INVALID`, `PLAN_MISMATCH` | none |
| another person's session or project | `REQUEST_INVALID` | none |
| the same plan again | `DUPLICATE`, with the first outcome | none |
| the last check objects | `failed` with its word, such as `WORKER_NOT_ISOLATED` | reads only |
| the last check cannot read, or takes too long | `GUARD_UNREADABLE`, `UNREADABLE` | reads only |
| nobody gave a last check | `GUARD_MISSING`, and the approval stays unused | none |
| stopped or signed out during the last check | `NOT_SENT` | reads only |
| the approval, the plan or the limit of a witness ends while the credential is being opened | `NOT_SENT` | reads only |
| an approver is revoked during the last check | `GRANT_MISSING` | reads only |
| the approval came after the host looked, and is not the one that the caller named | `GRANT_MISMATCH`, and that approval is used up | reads only |
| no verified permission, or a token that nobody checked lately | `NOT_SENT`, `STATE_UNAVAILABLE` | none |
| the answer is lost | `unknown`, and `RECONCILE_FIRST` for all others | one write, never two |
| another write loses its answer during the last check of this one | `failed`, `NOT_SENT` | nothing of this one |

An unknown outcome closes only when the target shows what happened.
`HostedChanges.desk(...)` gives the operator's desk for those that stay open, see
[reconciliation.md](reconciliation.md). It waits as long as the kind of resource
needs, for a DNS record more than a day.

## What releases and recoveries remember

`ReleaseDocuments.open({ store, project, environment, expect })` keeps development
releases, recovery cases and known releases on the append-only store of #84, in a
file of its own. It gives the ports `releases`, `cases` and `knownGood`. The ledger
knows every write. Only these documents know which case a write belonged to.

- Each saved step is one line with the whole document. After a crash a new process goes on from the last line, looks at an open write first, and never sends it again.
- After a failed write the store answers `JOURNAL_UNAVAILABLE` to everything until it was opened again, because nobody knows whether the line is there.
- What was approved cannot change, a step cannot be saved twice, and a case or release that has ended stays as it is.
- A case is `verified` only with the sealed receipt of what was observed, and a release is a known one only if such a case stands behind it. A word alone is refused, and so is a receipt that does not fit what the case asked for or that comes before all steps were seen.
- These rules find mistakes and edits by hand. Code of the host that holds the store and makes up a whole history passes them. Whether a change really ran is asked of the ledger.
- The recorded steps of a release stay as they are. It is `done` only with its own receipt.
- `unfinished()` lists what has not ended. Look at it after a start and before a shutdown.
- `retire(before, { clock, ledger })` drops the oldest documents, never within 30 days. It stops at a document that is open, has a change that is unknown in the ledger, belongs to an open incident, is the way back of an open case, or is the newest known release of its service. That one stays even after it has expired, because an incident may need it. So everything after it stays too, until a newer release is verified, also for a service that nobody uses any more. Drop documents before the ledger drops its records.

## As jobs of the MCP server

`changeJobs(...)` is the adapter that a `JobManager` (#100) needs for these changes.
An agent calls the tool of the operation, such as `state.configure`, with a plan
and its approval. The call returns a job at once. A worker of the host carries the
change out later, through the executor and every check above.

- `carries({ hosted, state, edge, release, recovery, around })` names for each kind of target what carries the plan out. A kind that is missing is never sent.
- A job of a release or a recovery ends as `done` when its change was seen. That does not say that the release is healthy. Only its case or release says so, after the health checks.
- Give `ReleaseDocuments.knows` to `EnginePolicy.knows` as well. Then an agent can name a release or a known release of its project, and any other one looks like a wrong handle.
- The job runs only if the operation and the target that policy allowed are those of the plan.
- The queue gets its line `sending` after the last check and right before the write. Without that line nothing is sent. A second write of the same job finds the line there, so it is not sent either.
- What became of a change comes from the ledger, as in [reconciliation.md](reconciliation.md). A lost answer leaves the job `unknown`. After a restart the change is only looked up.
- Give `knowsApproval(engine, sessions)` to `EnginePolicy.knows`, or the server refuses the handle of the approval.
- `job.cancel` ends a job until a worker takes it over to send. From then on it answers `cancel-too-late`, also while the last checks still run and nothing has left. The emergency stop does end it then.
- A plan that needs evidence of a recovery is refused here, because the policy port of the server passes none on. Carry it out through the host itself.

## Decisions

- **The last check runs after `started` is on record.** A process that dies during
  the check leaves an outcome `unknown`, although nothing was sent. That costs a
  look at the target. The other order could lose a write.
- **The host runs the last check.** `PlannedChanges.apply` takes it as `guard`, and
  `needsGuard` says that every plan here has one. Why it stopped a change stands in
  the record of that change.
- **No executor sees a credential.** An adapter gets a handle that stands for
  itself. The transport puts the secret in when the request leaves.
- **Reads need a permission too.** Each target must be assigned to the project, and
  the catalogue must have a class R read for it with that permission group.
  #98 looks at the routes of a zone before a DNS change, so
  `worker.read-routes` now also has the zone as its target.

- **A rejection counts until the last check begins.** From then on the policy engine
  refuses it with `APPROVAL_EXPIRED`, so whoever rejects knows that it came too
  late. The emergency stop and a revoked approver or session still end the write.

## Try it

```bash
node bin/run-tests.mjs tests/cloudflare/changes/hosted/*.test.ts
```

## What is not proven

- No request went to Cloudflare. Each permission group comes from its
  documentation, and no real token was used.
- `release.promote/pages`, `state.delete/*` and `state.configure/r2` have no
  registered operation, so policy cannot approve them. They stay review packets.
- The directory of an adapter says which resource at Cloudflare a handle means. The
  host checks the handle and not that entry. A wrong entry would show only when the
  target is read back, or because the token does not reach it.
- A recovery whose outcome stays open is settled at the reconciliation desk. Its own
  `clear` and `settleCase` cannot change the real ledger.
- Nobody outside of this work has reviewed it.
