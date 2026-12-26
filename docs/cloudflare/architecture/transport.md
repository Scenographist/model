# Provider transport

One call in, one bounded result out. The transport (#82) turns an operation of
the [catalogue](catalog.md) into a fixed request, sends it through an injected
`wire`, and says what is certain about the answer. It has no address, no network
code and no default that could reach a provider.

Import from `src/cloudflare/architecture/transport/index.ts` only.

```ts
const transport = new BoundedTransport({ catalog, wire, clock, templates, credentials, refs, supply, audit, writes, random, newId });
const result = await transport.request('inventory.list/zone', scope, input, signal);
```

`scope` comes from the policy engine, never from the caller. `input` is the
request of the tool, and is checked again here. The call throws a `Refusal` only
for an unknown operation or an input that is not valid. Everything else is a
result. Whoever returns it still runs `checkResult` of the catalogue, and records
a `Refusal`, since the transport has nothing to record yet.

`tests/cloudflare/architecture/transport/support.ts` wires it to the
[simulator](../verification/simulator.md) in a few lines.

## One call

```mermaid
stateDiagram-v2
  [*] --> Checked: operation, input and filter are valid
  Checked --> Recorded: audit.begin
  Checked --> Unavailable: the record fails
  Recorded --> Denied: handle, scope value, template, credential or permit missing
  Recorded --> Sent: credential leased
  Sent --> Read: a read is answered
  Sent --> Waiting: a read gets 429, 408, 5xx, no answer
  Waiting --> Sent: at most twice, inside the deadline
  Waiting --> Unavailable: no tries or no time left
  Sent --> Unknown: a write without a clear answer
  Read --> Done: projected and checked
  Denied --> [*]: audit.end
  Unavailable --> [*]
  Unknown --> [*]: reconcile, never repeat
  Done --> [*]: audit.end
```

## Errors

| What happened | Read | Write |
| --- | --- | --- |
| 401, 403, 404 | `denied` `DENIED` | the same |
| Other 4xx, or `success: false` with any status | `failed` `PROVIDER` | the same |
| 429 | retried, then `unavailable` `THROTTLED` | `unavailable` `THROTTLED`, not retryable: the grant is used up |
| 408, 5xx, lost connection | retried, then `unavailable` `UNAVAILABLE` | `unknown` |
| No answer in time | retried, then `unavailable` `TIMEOUT` | `unknown` |
| 3xx, no real status, cut off, too large, wrong shape | `failed` `PROVIDER` | `unknown` |
| GraphQL data with errors | `partial`, warning `provider-partial` | not possible |
| GraphQL errors only | `failed` `PROVIDER`, or `denied` for the code `authz` | not possible |
| Cancelled before sending | `unavailable`, warning `cancelled` | the same |
| Cancelled after sending | `unavailable`, warning `cancelled` | `unknown`, warning `cancelled` |
| Handle unknown, expired or somebody else's | `denied` `STALE` | not possible |
| Audit record not written | `unavailable`, warning `audit-unavailable` | `unknown` if it was sent |

A 404 looks like a 403, so nobody learns what exists outside a grant. Messages
of the provider are dropped. A null or missing dataset is a failure, never zero.

`unknown` means that the write may have happened. The transport keeps the
request id and refuses it from then on. Only reconciliation (#100) can decide
what comes next, by reading.

## Budgets

| Budget | Value |
| --- | --- |
| Provider pages for one job, continuations included | `paging.maxPages`, at most 10 |
| Records on one page | the asked limit, at most `paging.pageSize`. If the provider gives more, up to what the result has room for |
| Tries for one page | `retries.max` more, at most 2, for safe reads only |
| Requests in one call | `budget.calls` |
| Time | the smaller of `deadlineMs` and `budget.deadlineMs` |
| Time for one try of a read | half of what is left, or all of it for the last try |
| Bytes in one answer | `budget.responseBytes` |
| Requests under way for one credential | 4 |
| A continuation | 10 minutes, and the newest 1,000 of one tenant and subject |
| An audit record | 5 seconds |
| A pause that the provider asks for | kept for at most one hour, then tried again |

Before a retry it waits 125 to 250 ms, then 250 to 500 ms, or longer if the
provider asks for that in `Retry-After`. If the wait would pass the deadline, the
result comes at once with `retryAfterMs`. A `RateLimit` header with nothing left
also keeps the credential quiet, for every operation. That is stricter than
needed where limits hold for one endpoint: `budget.rateClass` and
`RateLimit-Policy` are not used yet.

## Pages

One call reads one provider page and returns a handle for the next. An empty page
that is not the last is skipped. `collect` follows the handles for callers inside
the broker, under one deadline, and says whether every page was whole.

- A handle is random. The provider's cursor stays in memory here, bound to the
  tenant, subject, environment, credential and its generation, policy revision,
  scope values, operation, target, filter, limit and catalogue. With any other of
  these the answer is `STALE`.
- Records are deduplicated by the catalogue's stable id over the whole job.
- A short page is not the end. Without a total from the provider, only an empty
  page is, which costs one more request.
- A list that ends early is `partial` and says why:
  `page-loop` (a cursor that comes back, or a page of only known records),
  `page-limit` (ten pages), `call-limit` (`budget.calls`), `more-not-shown` (the
  provider says that there is more, but not where, or its `total_count` at the end
  of the pages is not the number of different records that came) and `item-limit` (one page had
  more than the result has room for). **A `partial` list is not complete, and nothing may be concluded from
  what is missing in it.**
- Reading the same handle again is a safe read, and does not count for the ten pages.
- An empty page before the last of `total_pages` is a gap, so reading goes on.
- `single` operations get everything in one answer, of at most 10,000 records. Each next page reads it again.
- A filter is applied to the projected records, so a page can be empty and still
  have a next one. If records move to another page during the read,
  one can be missed. With a `total_count` from the provider that shows, and without one it cannot.

## What a host has to bring

| Port | Obligation |
| --- | --- |
| `wire.send` | Sends once, to the one reviewed origin. No redirect, no retry of its own. Stops reading at `maxBytes`. Ends the request when `signal` says so, otherwise more than four can be under way. Headers are a plain object with lower-case names |
| `credentials.lease` | Checks that the grant and its generation still hold. The secret goes to the wire and nowhere else |
| `limits` | One `CredentialLimits` for all transports that use the same credentials, so that the quiet time and the number of requests under way count for all of them |
| `refs.mint` | A random reference for a provider identifier. The transport refuses a result with a reference that holds its identifier. Null means outside the scope: that row is left out without a word. `{ refs, incomplete: true }` makes the result `partial` with the warning `outside-scope` |
| `supply` | The fields that the projection lists as `supplied` or `beside` |
| `audit` | Each record is durable before the call returns or its promise resolves. Neither record holds a provider body or an identifier |
| `writes.claim` | The single-use grant (#84), asked right before the write is sent. Only `true` counts. Without it every write is denied |

The transport remembers sent writes only in memory. **The ledger behind
`writes.claim` must be durable**, or a restart would forget them.

A database query that the catalogue calls a read is sent without a claim, and again
after a failure. So its reviewed text has to be one `SELECT` or `WITH` statement with
no word that changes anything. Anything else is refused with `TEMPLATE`.

A GraphQL document has a limit of its own, and an answer that fills it looks
complete. Ask for one record more than the result has room for: then it is
`partial` with `item-limit`.

An `alias` is a name from the provider that has a harmless form. Any other
name is shown as `hidden-` and part of its digest. A harmless form does not
make it harmless: for names that can hold data, such as KV keys, the catalogue
must project a `digest` or a `ref`.

## Not proven here

Paging, headers and errors follow the type files of `cloudflare` 5.2.0 and the
simulator. No real answer was seen, and a contract check (#103) has to confirm all of it.
In Cloudflare's public OpenAPI description 4.0.0 (SHA-256 `d19ec3ef…`) 18 routes
take a `page_token`, among them `containers/applications` with `per_page`. Others
take `page_size`, which the catalogue cannot name yet. Workers Builds uses page
numbers. The simulator has no route with a token, so only a scripted provider
tests that codec.

To undo this change, revert its commits. Nothing outside the owned paths uses it.
