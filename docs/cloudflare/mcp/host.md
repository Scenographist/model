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

## One change

1. The gateway asks policy. Without an approval by a person the answer is `denied` with `approval-required`.
2. The job is written to the queue on disk and waits.
3. When its turn comes, the job manager asks policy again. `AuditedPolicy` then reads the target, uses up the approval in the same line that reserves the change, and writes the intent.
4. The change is sent once.
5. The target is read. The job is `done` when it shows the new state.

What became of a lost answer is decided by the ledger of #84:

| The ledger says | The job ends as |
|---|---|
| Applied, and the target shows it | `done` |
| Refused by the provider, or read back as not applied after the settle time | `failed` |
| Never reserved, and the sending ended in this process | `failed`, because nothing can have been sent |
| Never reserved, after a restart | `unknown`, unless the host sets `wholeLedger` |
| Another write already answered this request | As that write ended, also after a restart |
| Still unknown | `unknown`. It is never sent again |

After a lost answer the ledger keeps the target closed for 15 minutes, also when a readback has settled it, because the change may still land. A new change to that target ends as `failed` with `not-sent`, and the ledger names the reason `TARGET_QUIET`. It needs a new plan and a new approval later.

Both journals refuse a line from a writer that did not see the last one. So two queues cannot go on from the same place.

A missing reservation alone proves nothing. The sending may still be under way
after the job manager stopped waiting, another process may be alive, or the
ledger may be an older copy. `wholeLedger` is the word of the host that neither
of the last two is possible: it opened the ledger with `expect`, and it holds a
lock that ends with a process. Without it, a crash in the short time between the
start of a job and its reservation leaves the target blocked until a person has
looked.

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
- `logs.query` is disabled. It needs a permission that can also write, which nobody has verified or granted.
- The loader of #73 finds our fragments by itself. Their review records name the pull request in which a person has to review them.
- The queue journal grows without limit. It has no retention yet.
- The host must give a session for looking up changes (`reader`). While there is none, a sent job stays `unknown`.
