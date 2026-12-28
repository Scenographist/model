# What is covered, and what was checked (#85 to #95)

`contracts/cloudflare/inventory/capabilities/` answers three questions, and a test keeps each answer true:

| File | Question |
| --- | --- |
| `matrix.v1.json` | Which operations cover a service, which provider calls they cause, and what each call needs |
| `official.v1.json` | What Cloudflare's published API description says about every REST call of the catalogue, and about the two token checks |
| `inventories.json` | What the graph says about a whole, an incomplete, a doubled and a contradictory inventory |

Nothing here calls Cloudflare. "Documented" means that the pinned description has the call. It does not mean that
the call worked for a real account.

## Read the matrix

`services` lists each service with its tools, its calls and its `gaps`. `notCovered` names services that have no operation at all.
`calls` has a row for each call: permissions, `account` or `zone` scope, the field that identifies an item, freshness,
risk, paging, retries, error codes, rate class, time limit, feature state, and the names of the fields that may leave
the adapter. All of it comes from the catalogue. `proposals` lists the calls that change something (#96 to #99).

`evidence` says how much is known about a call. One does not follow from another:

| `evidence` | Meaning |
| --- | --- |
| `documented` | The pinned description has the path and the method |
| `simulated` | The simulator of #74 answers it. The simulator was written from the same description, so this tests our side only |
| `provider-verified` | A person tried it on a real account. **No call has this.** [What a person has to do](real-account-check.md) |

A row of `proposals` has the level `proposal-only`: it needs a plan and an approval, and none was ever sent to a provider.
The six calls for optional services are not simulated. Their tests use answers written by hand.

| `official` | Meaning |
| --- | --- |
| `documented` | The description has the call and names permission groups for it |
| `documented-without-permission` | It has the call and names no group. Another official page does: see `R2_TOKENS` |
| `graphql-not-checked` | An analytics query. The description does not contain the GraphQL schema |
| `not-found` | None today. The test fails if one appears |

The matrix shows discovery and telemetry (#85 to #95). The comparison covers more: every REST operation of the
catalogue, also the ones that change something (#96 to #99). A new operation fails the test until the
description was read for it. For the two token checks of the identity module only the path is compared, since
the description names no permission for them.

The test also compares parameters, paging and permission names. The three differences that remain are listed there,
each with its reason.

## What every call has in common

| Provider says | Result | Meaning |
| --- | --- | --- |
| 401, 403 | `unavailable`, `provider-denied` | The token may not see it. Never shown as empty |
| 404 | `not-found` for an assigned resource, otherwise the same as a refusal | Only a lookup of something assigned can say "gone" |
| 429 | `THROTTLED` after the retries, with the provider's `Retry-After` | The same rate class waits as well |
| 408, 5xx | `UNAVAILABLE` after the retries | |
| `success: false` | `failed` | Only the status and the code are kept, never the text |
| Not JSON, or a wrong shape | `failed`, or `malformed-item` next to the rest | |
| A redirect | `failed` | It is never followed |
| A value that the description does not have, such as a new type | The item is `malformed-item`, or the value is `unknown` or shown as a type only | Never read as "off" or "none" |
| A service that the account does not have | As 403 or 404 above | Only `capability.inspect` says `unavailable` or `not-entitled` about a service |
| Fewer pages than there are | `partial`, `listing-incomplete` | Nothing is called absent |

**Freshness.** Each result has `observedAt`. The inventory reads again after 5 minutes, and calls older facts `stale`.
Analytics mark a step as open until one hour after its end. A baseline sets `maxAgeMinutes` for findings.

## Question for the security owner

`logs.query` is disabled because #92 found only a write permission for it. The description pinned here now names
`Workers Observability Read` for the same call, next to the write group. Both spellings are in `official.v1.json`.
On 21 December 2026 Cloudflare also announced an account permission [`Observability Read`](https://developers.cloudflare.com/changelog/post/2026-12-21-observability-and-dashboards-roles/),
which reads Workers Observability and cannot write. It reaches further than one Worker: all analytics, dashboards and Logpush jobs of the account and its zones.
Nothing was changed: whether the read group is enough has to be tried by a person with a real token, and
enabling it is a decision about policy.

## Relations

| Relation | Where the identity comes from |
| --- | --- |
| Worker to D1, KV, R2, queue, Durable Object, Vectorize | The bindings in the settings of the Worker |
| Queue to producer and consumer | The bindings, and the consumers of the queue |
| Queue to dead-letter queue | The consumer |
| Route and custom domain to Worker | The routes of the assigned zone |
| Deployment to version, with its share of traffic | The deployments of the Worker |
| Pages project to Worker | The service bindings of the project |
| Zone to account | The zone itself. A zone that moved loses everything under it |
| D1 to its migrations, bucket to its public addresses | Views of `state.inspect`, not relations |

An edge needs an equal provider identity, or a link that the assignment states. Equal names never make one.

## A second source

On 28 December 2026 the 68 REST calls were compared with Cloudflare's own SDK for TypeScript, the npm package `cloudflare` 7.5.0. It has 65 of them
with the same method and path. The three calls of Workers Builds (`/builds/…`) are only in the pinned description. The SDK is made by the same
provider, so this shows that the calls are still current. It does not show that they work for a real account.

## Update

After a change of an operation that keeps its method and path:

```bash
UPDATE_EXAMPLES=1 node --test tests/cloudflare/inventory/capabilities/matrix.test.ts
```

For a new REST call, pass the pinned edition of `openapi.json` from `github.com/cloudflare/api-schemas`. For a new
edition, first review the change and set its digest in `src/cloudflare/inventory/graph/sources.ts`:

```bash
CLOUDFLARE_OPENAPI=/path/to/openapi.json UPDATE_EXAMPLES=1 node --test tests/cloudflare/inventory/capabilities/matrix.test.ts
```

## Limits

- Permission groups are candidates. No real token was tried.
- The GraphQL datasets, their hour and minute dimensions and the unit of CPU time are not confirmed.
- One person's session chose the grouping and wrote the expected states of `inventories.json`. Nobody else has reviewed them.

## Roll back

Remove the directories `inventory/capabilities` in `src`, `tests` and `contracts`, and this page. No other module imports them.
