# Audit ledger

Issue #84, under the common rules of #62. Everything here is offline and simulated. The file store is for development and recovery tests.

The ledger answers three questions that a log cannot: may this start, did it happen, and has it been asked before. One ledger belongs to one project in one environment.

## What happens to a request

`AuditedPolicy.run(session, action, effect)` wraps the policy engine of #83:

| Step | Record | If it cannot be written |
|---|---|---|
| Policy says no | `decided` with the reason | The answer is still no |
| Policy says yes | `decided` | No request at all, not even a state read |
| The approval is used up | `reserved` | Nothing is sent |
| Just before the write | `started` | Nothing is sent |
| The provider took it, and nobody has looked yet | `accepted`, if the adapter says so with `Ledger.accept` | The caller gets `unknown`, and so does the next start |
| An answer came | `succeeded` or `failed` | The caller gets `unknown`, and so does the next start |
| No usable answer | `unknown` | The same |

Using up the approval and reserving the action are one line, so one cannot happen without the other.
After any failed write to the journal the ledger stops. Everything answers `AUDIT_UNAVAILABLE` until it has been opened again.

```
decided ──► succeeded | failed            (reads)

reserved ──► started ──► accepted ──► succeeded | unknown
    │            ├─────► succeeded | failed
    │            └─────► unknown (a late `accepted` stays unknown) ──► reconciled (applied | not-applied)
    └──► failed (never sent)            ↺ readback, still unknown
```

## After an unclear write

A write is never sent again because its answer was lost. The target is read instead, with `reconcile`:

- The state is the one the plan foresaw: **applied**.
- The state is the old one, and a minute has passed since the answer was lost: **not applied**. The time does not count from the start of the write, because an adapter may send late. It ends when the readback begins, because a slow one shows an old state. Before that it proves nothing, because the write may still arrive.
- The provider said that it took the write, and the state is still the old one: **still unknown**, however long that lasts and also after a restart. Only the new state or a person settles it.
- Anything else, or no reading: **still unknown**. So is a write whose plan expects the same state before and after, because reading cannot tell the two apart.

A settled write may still arrive: the state that the plan foresaw can come from somebody else. So its target takes no other write until 15 minutes after the answer was lost. A new one gets `TARGET_QUIET` and keeps its approval. This also holds after a restart and after a person's resolution. Other targets stay open.

Both waiting times follow `elapsed`, which only goes forward, and not the clock. After a restart only the clock is left. A loss that lies in its future counts from the restart.

While one write of the project is unknown, no other write starts, also none that was reserved before. That one ends as `RECONCILE_FIRST`, with its approval used up. Writes that were already on their way go on.

If reading cannot settle it, a person signs an `audit-resolution` (v2) with an operator key and a reference to the evidence, and `resolve` records it. The document names the digest of the record that says the answer was lost, so it cannot have been made before. A person who was revoked settles nothing. Every refused resolution is recorded too.

An adapter may throw `ProviderRefused` only when the provider answered and certainly did not act. Every other error counts as unknown.

## Repeats

The key is a digest of project, environment, actor, operation and the caller's request id. Without a request id it uses the plan.

| The same key again | Answer |
|---|---|
| Finished | `ok`, with `duplicateOf` set to the first audit id |
| Running | `pending` |
| Unknown | `unknown` |
| Certainly not applied | After those 15 minutes, or at once if the provider refused it, it runs again on the same target with a new plan and a new approval, linked to the first, with a higher `retryCount` |
| For another action | `IDEMPOTENCY_CONFLICT` |

One plan is reserved once, whoever asks and under whatever request id. The costs reserved in the last 30 days, without those of writes that certainly did not happen, must fit the budget of the project.

The adapter's result is not stored, so a repeat gets no `value`.

## What a record holds

[Schema](../../../contracts/cloudflare/identity/audit/audit-record.v1.schema.json), [a successful write](../../../contracts/cloudflare/identity/audit/examples/write-succeeded.json), [a refusal](../../../contracts/cloudflare/identity/audit/examples/refusal.approval-required.json), [an export](../../../contracts/cloudflare/identity/audit/examples/export.lost-answer-reconciled.json).

Each field takes one narrow form: an alias, a digest, a reference, a fixed word. What does not fit is dropped and counted in `redacted`. Error texts, request bodies, results, paths and provider ids have no field. A provider request id is kept only if it looks like a ray id, because a wider form could hold a token.

A digest of a guessable value can be guessed. Treat the journal as private.

**Versions.** Record, journal header, resolution and export each carry a version in their name. A new field or meaning needs a new version. A reader refuses versions it does not know.

## Retention and access

- `retire(before)` drops the oldest records. Nothing younger than 30 days, no unfinished write and no part of an operation is dropped. The header keeps the digest where the rest begins, and a `RETIRED` record in the chain vouches for the header. A front that is missing without one is `JOURNAL_DAMAGED`.
- After that, a request id or approval nonce from a dropped record is not recognized any more. Approvals expire within an hour. Nothing limits how long a plan may be valid, so one that lives longer than 30 days could be reserved again, with a new approval. #89 should keep plans shorter.
- Retention believes the clock. Run it only when the clock is right.
- An export needs a live session of the same project and environment with the `sensitive-read` entitlement. It is recorded too.
- After each retirement make a new export and keep its `head`. An older one that points before the new start cannot be checked any more and gives `JOURNAL_TRUNCATED`.
- The file has mode 0600. A folder that the store creates has mode 0700, and one that exists keeps its mode. Encrypting it is up to the host.

## Recovery

1. Make sure that the old process has ended. Its `.lock` file stays after a crash on purpose. An old process that still lives stops at its next write, because the lock is not its own any more. Do not rely on that: what it already sent stays sent.
2. Open the journal with `takeOver: true`. The whole chain is verified first.
3. An unfinished last line is dropped and recorded as `TORN_TAIL`. Nobody was told that it was written.
4. Reserved writes end as `NOT_SENT`. Started ones become `unknown`.
5. Call `reconcile` for each of `unresolved()`.

| Refusal | Meaning | Do |
|---|---|---|
| `JOURNAL_DAMAGED` | A line does not verify | Keep the file. Restore a copy, then compare with the last export |
| `JOURNAL_TRUNCATED` | A known record is missing | The same |
| `JOURNAL_FOREIGN` | Another project or environment | Fix the configuration |
| `JOURNAL_LOCKED` | Another process has it | Step 1 |

Never delete a damaged journal to get going again: the unknown writes and used approvals in it would be forgotten.

## Limits

- The chain shows damage and careless edits. Someone who can write the file can also build a new valid chain, cut off its end, or add records to it, a false retirement included. Keep the `head` of each export elsewhere and pass it as `expect`.
- The lock, the size and the last digest are checked before and after each write. That keeps two processes on one machine apart, except for the instant between a check and the rename of a retirement. The other one then stops at its next write. They are no protection on a network drive.
- `fsync` is trusted. A disk that lies about it can lose the last lines.
- One line at a time: writes to the journal wait for each other. An `append` that never returns blocks new work, and sends nothing.
- If the clock was wrong when a loss was written and the broker restarts, the waiting times can be too short by that error.
- A readback compares digests. If the plan does not foresee the new state exactly, a person has to settle it.
- The 15 minutes are a choice, not a promise of the provider. `settleMs` can be a function, for a kind of resource that takes longer. Nothing here can recall a request.
- The planner (#89) has its own `Ledger` port with another shape. [The host composition](../architecture/planner-host.md) makes one entry of this ledger look like it.
- A write that the provider took and that is not visible is `ACCEPTED_UNSEEN`. No waiting time settles it as not applied. Only the target or a person can.
- `FileJournal` is the only durable store, for one process on one machine. A store for a deployed broker has to implement `JournalStore`, set `durable`, with an `append` that fails when its last record is not `previous`.

## Roll back

Stop the broker, keep the journal, remove the audit directories and this file. Policy then has only `MemoryReservationStore`, which forgets used approvals on restart, so leave writes off.
