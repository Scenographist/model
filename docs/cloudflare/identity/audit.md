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
| An answer came | `succeeded` or `failed` | The caller gets `unknown`, and so does the next start |
| No usable answer | `unknown` | The same |

Using up the approval and reserving the action are one line, so one cannot happen without the other.
After any failed write to the journal the ledger stops. Everything answers `AUDIT_UNAVAILABLE` until it has been opened again.

```
decided ──► succeeded | failed            (reads)

reserved ──► started ──► succeeded | failed
    │            └─────► unknown ──► reconciled (applied | not-applied)
    └──► failed (never sent)            ↺ readback, still unknown
```

## After an unclear write

A write is never sent again because its answer was lost. The target is read instead, with `reconcile`:

- The state is the one the plan foresaw: **applied**.
- The state is the old one, and a minute has passed since the answer was lost: **not applied**. The time does not count from the start, because an adapter may send late. Before that it proves nothing, because the write may still arrive.
- Anything else, or no reading: **still unknown**.

A settled write may still arrive: the state that the plan foresaw can come from somebody else. So its target takes no other write until 15 minutes after the answer was lost. A new one gets `TARGET_QUIET` and keeps its approval. This also holds after a restart and after a person's resolution. Other targets stay open.

While one write of the project is unknown, no other write starts. If reading cannot settle it, a person signs an `audit-resolution` with an operator key, with a reference to the evidence, and `resolve` records it.

An adapter may throw `ProviderRefused` only when the provider answered and certainly did not act. Every other error counts as unknown.

## Repeats

The key is a digest of project, environment, actor, operation and the caller's request id. Without a request id it uses the plan.

| The same key again | Answer |
|---|---|
| Finished | `ok`, with `duplicateOf` set to the first audit id |
| Running | `pending` |
| Unknown | `unknown` |
| Certainly not applied | After those 15 minutes, or at once if the provider refused it, it runs again with a new plan and a new approval, linked to the first, with a higher `retryCount` |
| For another action | `IDEMPOTENCY_CONFLICT` |

One plan is reserved once, whoever asks and under whatever request id. The costs reserved in the last 30 days, without those of writes that certainly did not happen, must fit the budget of the project.

The adapter's result is not stored, so a repeat gets no `value`.

## What a record holds

[Schema](../../../contracts/cloudflare/identity/audit/audit-record.v1.schema.json), [a successful write](../../../contracts/cloudflare/identity/audit/examples/write-succeeded.json), [a refusal](../../../contracts/cloudflare/identity/audit/examples/refusal.approval-required.json), [an export](../../../contracts/cloudflare/identity/audit/examples/export.lost-answer-reconciled.json).

Each field takes one narrow form: an alias, a digest, a reference, a fixed word. What does not fit is dropped and counted in `redacted`. Error texts, request bodies, results, paths and provider ids have no field. A provider request id is kept only if it looks like a ray id, because a wider form could hold a token.

A digest of a guessable value can be guessed. Treat the journal as private.

**Versions.** Record, journal header, resolution and export each carry a `/v1` name. A new field or meaning needs a new version. A reader refuses versions it does not know.

## Retention and access

- `retire(before)` drops the oldest records. Nothing younger than 30 days, no unfinished write and no part of an operation is dropped. The header keeps the digest where the rest begins.
- After that, a request id or approval nonce from a dropped record is not recognized any more. Approvals expire within an hour, and plans long before 30 days.
- An export needs a live session of the same project and environment with the `sensitive-read` entitlement. It is recorded too.
- The file has mode 0600 in a folder with mode 0700. Encrypting it is up to the host.

## Recovery

1. Make sure that the old process has ended. Its `.lock` file stays after a crash on purpose.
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

- The chain shows damage and careless edits. Someone who can write the file can also build a new valid chain or cut off its end. Keep the `head` of each export elsewhere and pass it as `expect`.
- The lock and the size check keep two processes on one machine apart. They are no protection on a network drive.
- `fsync` is trusted. A disk that lies about it can lose the last lines.
- One line at a time: writes to the journal wait for each other. An `append` that never returns blocks new work, and sends nothing.
- A readback compares digests. If the plan does not foresee the new state exactly, a person has to settle it.
- The 15 minutes are a choice, not a promise of the provider. Nothing here can recall a request.
- The planner (#89) has its own `Ledger` port with another shape, and brings its own store in memory. Nothing connects it to this ledger yet.
- No durable store for a deployed broker exists yet. It has to implement `JournalStore`, with an `append` that fails when someone else has appended.

## Roll back

Stop the broker, keep the journal, remove the audit directories and this file. Policy then has only `MemoryReservationStore`, which forgets used approvals on restart, so leave writes off.
