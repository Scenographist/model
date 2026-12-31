# Databases, buckets, namespaces and queues

Creates or configures one stateful resource of an isolated development account,
from an approved plan. A migration only becomes a packet for a person. A deletion
exists for tests in the simulator. Issue #97, on top of the
[change planner](planner.md).

Everything here was run against a simulated Cloudflare. There is no live
transport, and nothing was ever sent to Cloudflare.

## What can be done

| Operation | Call | Permission | Development | Production |
| --- | --- | --- | --- | --- |
| `state.create/d1` | `POST /accounts/{id}/d1/database` | D1 Write | D | H |
| `state.create/r2` | `POST /accounts/{id}/r2/buckets` | Workers R2 Storage Write | D | H |
| `state.create/kv` | `POST /accounts/{id}/storage/kv/namespaces` | Workers KV Storage Write | D | H |
| `state.create/queue` | `POST /accounts/{id}/queues` | Queues Write | D | H |
| `state.create/queue-consumer` | `POST /accounts/{id}/queues/{id}/consumers` | Queues Write | D | H |
| `state.configure/d1` | `PATCH /accounts/{id}/d1/database/{id}` (read replication) | D1 Write | H | H |
| `state.configure/queue` | `PATCH /accounts/{id}/queues/{id}` (delay, retention) | Queues Write | D | H |
| `state.configure/queue-consumer` | `PUT /accounts/{id}/queues/{id}/consumers/{id}` | Queues Write | H | H |
| `state.delete/d1`, `/r2`, `/kv` | `DELETE` on one resource | the same | X, simulator only | none |

The class is the lowest one possible. D is one exact approval for isolated
development, H is a person, X is two people, a proven restore and a policy that
allows destruction. The adapter itself refuses everything that is not isolated
development, whatever was approved. [`recipes.json`](../../../contracts/cloudflare/changes/state-changes/recipes.json)
has the exact bodies.

**There is no recipe for:** SQL, applying a migration, a public bucket, purging or
draining a queue, deleting a queue (nothing says how many messages wait), an R2
jurisdiction or a new storage class (they are request headers), pausing a queue,
several deletions at once, or anything that reads customers' data.

## What it holds to

- **A name is never enough.** A handle stands for a resource only if the inventory
  says so, or if Cloudflare returned its identifier to our own creation. A
  resource that already has the name stops the change with `NAME_TAKEN`. The
  identifier of a bucket is its name, so its creation date has to match as well.
- **One plan, at most one write.** An unclear outcome is looked at, never repeated.
- **Dead letters keep a home.** A consumer needs a dead letter queue that exists
  and is known, because Cloudflare would silently make a missing one. Circles are
  refused (`DLQ_LOOP`), and only one consumer change per account is open at a time
  (`NEIGHBOUR_OPEN`), because two at once could close a circle that neither sees.
  Planning a set also checks the whole proposed chain before storing the plans.
  It refuses unknown destinations, chains beyond ten queues and multiple consumer
  changes for one queue. A queue whose creation is in the set can end the chain.
- **Messages stay in development.** The Worker of a consumer has to be a known one
  of the isolated development environment (`WORKER_NOT_ISOLATED`).
- **What is unknown is not overwritten.** A paused queue, an unknown dead letter
  queue, another kind of consumer or a field this code does not know stops the plan
  with `UNKNOWN_MANAGED_FIELD`. After a write, such a field leaves the outcome
  `unknown` instead of done. A value that does not fit its schema makes the
  resource `inaccessible`, and its text is not stored.
- **A location is a wish.** Cloudflare may choose another place. The state holds
  what was asked for. A jurisdiction is different: Cloudflare has to confirm it.
- **A deletion** needs a resource marked as made for tests, a complete graph with
  no dependents, no content, two people, and a restore test.

## Example: a creation that succeeds

```ts
const plan = await planState({ action: 'create', kind: 'kv.namespace', targetRef, desiredRef, snapshotRef, ownerRef }, ctx);
// a person approves plan.ref and plan.digest, which gives grantRef
await stateCreate({ v: 1, requestId, target: targetRef, resource: 'kv', planRef: plan.ref, grantRef }, ctx);
// status: ok. One POST was sent, and the namespace was read back.
```

## Example: a refusal

Someone made `dev-lab-flags` by hand after the plan was approved:

```ts
await stateCreate({ v: 1, requestId, target: targetRef, resource: 'kv', planRef: plan.ref, grantRef }, ctx);
// status: failed, warnings: ['name-taken']. Nothing was sent, and the namespace stays as it is.
```

## A creation without an answer

The request was sent, the answer never came, and now something has that name. It
may be ours. The plan stays `unknown` and its target `inaccessible`. A person
looks at both in the dashboard and stores a recognition: target, ledger entry,
identifier and creation date. `recognize` takes it only from a human who is not the
actor, only while that creation is open, and only if the resource with that name
has that identifier and date and is what the plan would have made. The decision is
recorded before anything is bound.

## Several changes together

`planStates` puts queue, dead letter queue and consumer in the right order.
`applyStates` stops at the first change that is not done and undoes nothing. Its
receipt takes every change from the ledger. A member that needed no change is read
again each time, so it can become `DRIFTED`. A set with a missing or edited member
is refused (`SET_INVALID`):

| Status | Meaning | Next |
| --- | --- | --- |
| `complete` | Everything is there | Nothing |
| `partial` | Some changes are made and stay | Plan the rest again, with new approvals |
| `open` | One outcome is not known yet | Call again. It looks at that change, and goes on with the approved rest only once it is done |
| `failed`, `not-started` | Nothing was made | Plan again |

## Migrations

`prepareMigration` gives a person an ordered packet, or refuses. It needs:

1. The applied names from the database, and for each a digest from an earlier
   receipt. The database's own table stores no digests (`HISTORY_UNPROVEN`).
2. Files that only add to that history. The rules are the product's own.
3. A verified backup of exactly this state, not older than 24 hours.
4. A test that restored that very backup.

The person runs the product's `npm run db:migrate:remote`. Approval of a Worker
release does not count for it. Afterwards `migrationStatus` compares the
database with the packet. `partial` and `diverged` are not repaired: stop
releases, keep the backup, and prepare a new packet.

`workerCompatibility` checks Durable Object classes and bindings. A new class is
a `migration`: it needs a full deploy, and no earlier version can come back
after it. A class that is deleted, renamed, handed over or replaced, or a data
binding that points somewhere else, is `incompatible`.

## Recovery

| After | What is possible |
| --- | --- |
| A creation | Leave it. The plan names `delete-created` as what recovery would mean, but deleting is not offered outside the simulator |
| A changed setting | A new plan with the old values and a new approval |
| A migration | D1 can be restored to a point in time (30 days on the paid plan, 7 on the free one). That overwrites the database in place, so a person decides |
| A deletion | Only from the backup. Queue messages and KV keys have no history |

## Limits

- The names of the read operations are proposals for #87. The simulator of #74 accepts
  all of these calls, but it is no proof of what Cloudflare does.
- `num_tables`, the consumer's fields and the list of keys were taken from the
  documentation and the simulator, not from a real account.
- The stores for handles, identities, proofs and recognitions are interfaces. The
  ones here keep everything in memory.
- Between the last check and the write someone else can still act. Cloudflare has
  no conditional write for these resources.

## Check it

```bash
npm test -- tests/cloudflare/changes/state-changes/*.test.ts
```

With `SCENO_PRODUCT_PATH` set to a clone of the product, the migration rules are
compared with the product's own code. After changing a contract, run
`node bin/run.mjs src/cloudflare/changes/state-changes/emit-contracts.ts`.
