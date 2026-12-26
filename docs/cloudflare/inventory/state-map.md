# Storage, queues and Durable Objects (#87)

`state.inspect` explains the storage and delivery parts of one project without
reading what is in them.

Everything here is offline and synthetic. No part of it has talked to
Cloudflare.

## Use it

Import from `src/cloudflare/inventory/state-map/index.ts` only.

```ts
const history = migrationHistory(productFile('deployment/migration-history.json'));
const inventory = createInventory({ ...ports, declaration, readers: { ...READERS, ...STATE_READERS } });
const map = createStateMap({ session: inventory.session, worker, history, schema });
await map.call('state.inspect', { v: 1, requestId, target, view: 'consumers' });
```

`schema` is what the reviewed migrations make. `rehearse` in `rehearse.ts` runs
them in an empty SQLite in memory, after it has checked the digest of each file.
Without it the schema view answers `no-reference`.

## Views

A grant is one of the listed permission groups that an operator has verified.
Risk S needs a sensitive grant for the call as well.

| View | Target | Risk | Permission groups, any one | Without the grant |
| --- | --- | --- | --- | --- |
| `metadata` | D1 | R | D1 Metadata Read, D1 Read | refused |
| `metadata` | R2 | R | Workers R2 Storage Metadata Read, Workers R2 Storage Read | refused |
| `publicAccess` | R2 | R | Workers R2 Storage Read | refused. `metadata` still works |
| `metadata` | KV | R | Workers KV Storage Metadata Read, Workers KV Storage Read | refused |
| `metadata`, `consumers` | queue | R | Queues Metadata Read, Queues Read | refused |
| `metadata` | Durable Object | R | Workers Metadata Read-Only, Workers Scripts Read | refused |
| `namespace` | Worker | R | Workers Metadata Read-Only, Workers Scripts Read | refused |
| `schema`, `migrations` | D1 | S | D1 Read | refused. `metadata` still works |
| `objectHeaders` | R2 | S | Workers R2 Storage Bucket Item Read, Workers R2 Storage Read | refused. `metadata` still works |
| `keyMetadata` | KV | S | Workers KV Storage Read | refused. `metadata` still works |

A refusal makes no provider call. The five kinds are also in `inventory.list`
and `inventory.search`.

## What never leaves

| Not shown | Instead |
| --- | --- |
| Rows, values, objects, messages, Durable Object state | Nothing. No operation can read them |
| Keys | An opaque ref |
| Custom metadata, ETags, file names | Whether a key has metadata |
| Content types | A group such as `image` |
| SQL of a table, index, trigger or view | Whether its digest is the expected one |
| Tables and migrations that the product does not declare | How many there are |
| Queues, Workers and buckets outside the scope | `not-assigned` |

## Public buckets

A bucket can be public in two independent ways, and `publicAccess` shows both:

- `developmentUrl`: the `r2.dev` address is `on`, `off` or `unknown`.
- `domains`: for each custom domain whether it is enabled, and whether its zone is assigned
  here. `domainsKnown` is false if the list may be incomplete. An empty list then proves nothing.
  `domainRef` tells one domain from another, and does not name it.

`zoneState` starts from the assignment and follows what the session has read since. If `inventory.list`
showed that another account holds the zone now, it is `not-assigned`. If the zone is gone or its owner can
no longer be confirmed, it is `unknown`. If nobody read the zones, only the assignment speaks.

A domain can be enabled while its certificate is pending. The view does not show that, so
`yes` means switched on, and not reachable.

If one of the two cannot be read, the answer is `partial` and shows the other. The domains
themselves are not shown. The API description names no permission for these two calls. The
[page about R2 tokens](https://developers.cloudflare.com/r2/api/tokens/) says that Workers R2
Storage Read may see the configuration of a bucket. It does not say this of the smaller
metadata group, so that group is not accepted. Buckets of another jurisdiction are not
supported, as for `objectHeaders`.

## D1 statements

`queries.ts` holds three constant statements, and there is no way to send
another one. None has a blank to fill in. Each operation carries the digest of
its request body, and the transport must check it.

- `d1-schema` reads `sqlite_master`, without the objects of SQLite and D1.
- `d1-migration-table` asks whether `d1_migrations` exists. The next statement
  fails on a database without it, and that failure looks like any other.
- `d1-migrations` reads the ids and names of applied migrations.

They stop at 1,000 rows. A list that reaches the limit is `truncated`, and
nothing is called absent.

D1 records a migration by name. `applied` therefore means that a file of that
name ran, not that its content was the reviewed one. The schema view compares
the result.

## Prefixes

Objects and keys are listed only under the prefixes in the assignment. An empty
prefix does not count. Each answer is checked against the prefix again.
`prefix` in an item is the position of its prefix in the assignment. A prefix
with a space or another unusual character is left out, with the warning
`prefix-not-usable`. One request reads ten pages of 100 in all, whatever the
number of prefixes. What is left then is `listing-incomplete`, or `truncated`
if whole prefixes were not reached.

## Findings

| Code | Meaning |
| --- | --- |
| `name-differs` | The assigned id now has another name than the product uses |
| `delivery-paused` | The queue does not deliver |
| `no-consumer`, `no-producer` | Nothing reads or writes the queue |
| `declared-consumer-absent` | The product declares a consumer that is not there |
| `no-dead-letter`, `dead-letter-outside-scope` | Failed messages are dropped, or go to a queue that is not assigned |
| `consumer-outside-scope` | A Worker that is not assigned reads the queue |
| `migration-table-absent`, `migration-skipped`, `migration-order-differs`, `migration-repeated`, `migration-unexpected` | What the names of applied migrations say about the history |

A queue consumer has no dead-letter queue only if the provider says so with an
empty text. An unreadable entry, a setting that is missing or a count that is higher than
the list gives `unknown`, not a finding. A queue consumer that does not say which
Worker it is, or a Durable Object namespace that does not, could be the declared
one, so nothing is called absent then.

## Provider calls

From Cloudflare's OpenAPI description 4.0.0, read on 2026-12-24. A = `/accounts/{account_id}`.

| Call | Pages |
| --- | --- |
| `GET A/d1/database`, `A/storage/kv/namespaces`, `A/queues`, `A/workers/durable_objects/namespaces` | by number |
| `GET A/r2/buckets`, `A/r2/buckets/{bucket_name}/objects`, `A/storage/kv/namespaces/{namespace_id}/keys` | by cursor |
| `GET A/r2/buckets/{bucket_name}/domains/managed`, `…/domains/custom` | not paged |
| `GET A/queues/{queue_id}/consumers` | not paged |
| `POST A/d1/database/{database_id}/query` | not paged |

An empty page with a cursor is not the end of a list.

## On the bounded transport

`integrated.test.ts` runs every view on the transport of #82 and the simulator
of #74, in production and in preview. It is skipped here until both are merged.
The simulator runs no SQL, so SQLite stands in for it.

- Give that transport `TEMPLATE_TEXTS` for its request bodies.
- A prefix with a slash, such as `media/`, needs #82 at `7dbab61` or later.

## Limits

- The permission groups are candidates. Nobody has checked them against a real
  token. Whether "D1 Read" really refuses a write is also unverified, which is
  why only constants can be sent.
- Buckets of another jurisdiction need the request header `cf-r2-jurisdiction`,
  which the catalogue cannot describe. `objectHeaders` refuses them without a
  call. One that is missing from the list is `unknown`, not `absent`.
- A database with its own `migrations_table` cannot be asked for its migrations,
  because the statement is a constant. The view says `custom-migrations-table`,
  and the schema is then never a `match`.
- An object with an unusual name, such as `order-items`, is compared but not
  listed. The warning is `name-not-shown`.
- A schema is compared by its text. A newer SQLite could word a changed table
  differently, and that would look like drift.
- The transport must send the `prefix` it is given. The answer is checked, but a
  transport that drops it asks for more than was approved.
- A namespace that KV gives no declared name is `undeclared` in the graph.

## Examples

`contracts/cloudflare/inventory/state-map/examples.json` has two successes and a
refusal. A test compares them with what the tool answers.

## Roll back

Remove `src`, `tests` and `contracts` under `cloudflare/inventory/state-map/`
and this file. Nothing in `src/core` or the CLI uses them.
