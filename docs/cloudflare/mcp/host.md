# The server and the jobs on the real parts

Issues #94, #100, #92 and #93. The modules of these issues were first written against ports of their own. Here they run on the real catalogue (#73), sessions (#75), policy (#83), ledger (#84), broker (#106) and simulator (#74). Everything is offline. Nothing here holds a credential or can reach a provider.

| File | Connects |
|---|---|
| `src/cloudflare/mcp/server/host.ts` | Sessions, policy, audit and reads |
| `src/cloudflare/mcp/jobs/host.ts` | Sending and looking up changes, and resources behind handles |
| `src/cloudflare/mcp/jobs/journal.ts` | The queue on disk |
| `fragment.ts` in `mcp/jobs`, `signals/usage` and `signals/incident-evidence` | Our operations in the catalogue |

## One read

1. The gateway asks the policy engine and writes the decision to the ledger.
2. The broker side asks the engine again, in `AuditedPolicy`, and writes a record of its own.
3. The adapter reads. Its own record is named in `evidenceRefs`, next to that of step 2.

**A success:** `worker.names` answers `ok` through the server, policy, ledger, composed broker, transport and simulator, with one request sent.

**A refusal:** the same call with the handle of another session answers `denied`. The ledger says `TARGET_NOT_AVAILABLE`, and no adapter is called.

## Who am I, and what may I do

`identity.inspect` (#75) is answered here and asks no provider. `src/cloudflare/mcp/server/identity.ts` connects it. The view `profile` is an ordinary read. The views `permissions` and `tokenHealth` describe credentials, so each needs the right to sensitive reads and a person's approval for that one view, for as long as the approval lasts. The adapter asks for the approval itself as well.

A session can ask only about its own project. A handle of another session, a handle that is no project, and a session that has ended all get `denied` and no reason.

`tests/cloudflare/mcp/host/inspections.test.ts` puts each view through the 13 checks of `docs/cloudflare/verification/conformance.md` a second time, now through the server, policy and ledger. All 39 hold, and no provider is asked. The answer to the client never says why. The ledger does:

| Check | The function says | The ledger of the host says |
| --- | --- | --- |
| Nobody approved it | `GATE_DENIED` | `APPROVAL_REQUIRED` |
| The session lacks the right | `GATE_DENIED` | `UNKNOWN_OPERATION`: the view is not offered to it |
| The profile does not list it, or lists it for less risk | `OPERATION_NOT_ALLOWED` | `UNKNOWN_OPERATION` |
| A view that does not exist | `REQUEST_INVALID` | `OTHER` |

The other checks give the same in both. A client that is connected gets nothing more once its credential is rotated or revoked, its agent or profile is revoked, or its session runs out. After a revoked profile the status is `unavailable`, because no decision can be recorded without a policy in force.

The broker for provider reads (`broker-release/compose.ts`) still answers `UNAVAILABLE` for it. A host sends the tool to `identityBroker`, as it does with `usage.inspect`.

## One change

1. The gateway asks policy. Without an approval by a person the answer is `denied` with `approval-required`.
2. The job is written to the queue on disk and waits.
3. When its turn comes, the job manager asks policy again. `AuditedPolicy` then reads the target, uses up the approval in the same line that reserves the change, and writes the intent.
4. The queue writes that the sending begins. Only then the change is sent, once.
5. The target is read. The job is `done` when it shows the new state.

What became of a lost answer is decided by the ledger of #84:

| The ledger says | The job ends as |
|---|---|
| Applied, and the target shows it | `done` |
| Refused by the provider, or read back as not applied after 15 minutes, or longer where the host says so | `failed` |
| Never reserved, and the sending ended in this process | `failed`, because nothing can have been sent |
| Never reserved, after a restart, and the queue has no line about a send | `failed`, because nothing can have been sent |
| Never reserved, or reserved and never started, after a restart, but the queue says that a send began | `unknown`. The ledger is an older copy |
| Another write already answered this request | As that write ended, also after a restart |
| Still unknown | `unknown`. It is never sent again. A look can settle it later: `JobManager.reconcileUnknown` |

After a lost answer the ledger keeps the target closed for 15 minutes, also when a readback has settled it, because the change may still land. The jobs make their own `AuditedPolicy` for that reason: the default of #84 says after one minute that a change did not happen. A new change to that target ends as `failed` with `not-sent`, and the ledger names the reason `TARGET_QUIET`. It needs a new plan and a new approval later.

Both journals refuse a line from a writer that did not see the last one. So two queues cannot go on from the same place.

A missing reservation alone proves nothing. The sending may still be under way
after the job manager stopped waiting, another process may be alive, or the
ledger may be an older copy. So there are two witnesses. A change is sent only
after the ledger has the line `started` and the queue has the line `sending`.
After a restart a job ends as `failed` with `change-did-not-happen` only when
all of this holds:

- The ledger has the decision that came before the job was started, so it is not older than that.
- The ledger has no reservation for the plan, and the queue has no line `sending` for the job.
- This process has written a line to both journals. Neither takes a line from a writer that did not see the last one, so an older process that is still alive cannot write any more, and without both lines it sends nothing.

In every other case the job stays `unknown` and the target blocked. A crash
between any two lines is tested. What is not covered: both files put back to an
older copy at once. Keep the `head` of both elsewhere and give it as `expect`.

The ledger never says `succeeded` for asking. The record of the request stays
`decided`, and only the record of the change itself says how it ended.

Right before the change is sent, the adapter looks once more whether the worker
still waits, and whether the engine still offers the operation to this session.
Writing the intent takes time, and a stop or a revocation in that time counts.
The ledger then says `PROVIDER_REFUSED`, because #84 has no word for a change
that the broker itself held back. The job says `not-sent`.

After a crash, both journals are read. A job that waited is cancelled. A job that was started is only looked up. The ledger is asked about every waiting job too: if it knows a write for the plan, the queue was an older copy, and the job is looked up as well. `JobJournal.head` can be kept elsewhere and given back as `expect`, so that a cut queue is noticed.

## What to know

- **Handles belong to one session (#75).** The job manager compares resources by kind and alias, so two sessions cannot change one resource at the same time.
- **A plan and its approval belong to one session as well (#83).** A new connection can read its earlier jobs, also finished ones while the process lives. After a restart only jobs that were open or unknown are known. It cannot carry out one that still waits.
- **The budgets of the profile hold for the project.** `callsPerMinute` and `concurrentCalls` count over all connections. Looking up jobs counts too. One busy agent can use up the minute of the others.
- **Stopping a job** needs the right to make the change, but no new approval. A handle that the session was not given is refused before the job manager is asked. The host tells policy which handles those are (`knows`).
- **An emergency stop also hides `job.get` and `job.cancel`,** because the engine then allows only local operations. Nothing waiting is sent during a stop.
- **An operation of class X cannot be asked for here.** Its recovery evidence has no field yet, so policy refuses it.
- **Reads of class S need an approval,** and so does `usage.inspect`.
- `usage.inspect` works here for all four kinds, because the catalogue allows a local operation a window of 31 days. The data is invented, and no source of real usage or bills is connected.
- `logs.query` is disabled. The provider lists read and write groups for it. Nobody has checked which is enough, or granted one.
- The loader of #73 finds our fragments by itself. Their review records name the pull request in which a person has to review them.
- **Old jobs go only when the host asks.** `JobJournal.retire(before, now)` drops jobs that were made and have ended before that time, from the oldest on, in one swap of the file. It stops at the first job that is open, `unknown` or not old enough, and names it in `heldBy`. Nothing younger than 30 days goes. A line `retired` vouches for the missing front. The record of the change itself stays in the ledger of #84, which has its own retention. The queue then no longer knows the request, but its plan has long expired.
- **`JobJournal.trail(jobRef)` gives every step of a job** with its record in the ledger of #84: the request, the decision to send, and at the end the write itself, or the request or decision that ended the job. After a deadline or a restart nobody decided anything, so the end names the record under which the job was accepted. The answer is the same after a restart. Lines from before this existed give `null`.
- **Let old records go with `retireBoth(...)`** and not with each journal alone. An open job needs its decisions in the ledger to prove that it was never sent, and `Ledger.retire` alone does not know that. `retireBoth` keeps every record that a job in the queue still names, and every job whose change is unknown in the ledger. `heldRecord` names the first record that it kept for that reason.
- A queue file written before the line `sending` existed is refused as damaged. No such file is in use.
- The host must give a session for looking up changes (`reader`). While there is none, a sent job stays `unknown`.
