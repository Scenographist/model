# Metrics (#91)

`metrics.query` answers one series for one assigned Worker, zone or queue. It
sends stored documents only, and says of every step whether it was measured.

Everything here is offline and synthetic. No part of it has talked to
Cloudflare.

## Use it

Import from `src/cloudflare/signals/analytics/index.ts` only.

```ts
const metrics = createMetrics({ session: inventory.session });
await metrics.call('metrics.query', {
  v: 1, requestId, target: workerRef, series: 'error-rate', resolution: 'hour',
  window: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' },
});
```

The points are in `items`, which is the catalogue's name for a list. The request
names its target `target`, as every tool does.

## Series

| Series | Target | Unit | Dataset | Risk |
| --- | --- | --- | --- | --- |
| `requests`, `errors` | Worker | requests, errors | `workersInvocationsAdaptive` | R |
| `error-rate` | Worker | errors per request, with both counts | the same | R |
| `cpu` | Worker | not confirmed, p50 and p99 | the same | R |
| `outcomes` | Worker | requests by invocation status | the same | R |
| `http-status` | zone | visitor requests by class | `httpRequestsAdaptiveGroups` | R |
| `security-events` | zone | events by action | `firewallEventsAdaptiveGroups` | S |
| `queue-backlog` | queue | messages, bytes, age of the oldest in seconds | REST, `/accounts/{account_id}/queues/{queue_id}/metrics` | R |

An invocation status is not an HTTP status. A Worker can succeed and still
answer 500.

## What a step can be

| State | Meaning |
| --- | --- |
| `measured` | There were rows. The value may be zero |
| `no-rows` | The answer was whole and had no row. Cloudflare does not say whether that means zero |
| `unknown` | Rows were lost, malformed, repeated or cut off, a rate has no denominator, or a queue did not say its depth |
| `open` | The step has not ended, or ended less than an hour ago. A value can still grow |
| `not-retained` | Older than what the plan keeps. It was not asked for |

`states` counts them for the whole window, also when the points come in pages.
`completeness` is `partial` as soon as something was lost, also in the question
about the plan's limits, or a step is `open` (`steps-still-open`). Then the
result has `status: "partial"` and a warning.

If a row cannot be placed in a step, or errors come with the data, every step of
`outcomes`, `http-status` and `security-events` is `unknown`: their values are
sums, and any of them could be too low. The other series have one row for each
step, so a row that is there is the whole value.

`total` covers the steps that are not `open`, and is left out if anything was lost.
`totalOf` says `every-step`, or `some-steps` when a step was `no-rows` or `open`.
A count is then a lower limit, and says nothing about the other steps. It is
worked out from counts. Rates are never averaged, and percentiles of several
steps are never put together.

`lagSeconds` is the time from the end of the newest step with rows until now. A
quiet Worker therefore has a large lag too. How long Cloudflare takes to show new
data was not found in its documentation. So a step stays `open`
for one hour after its end. That hour is an assumption on the careful side. If the
delay is longer, a `measured` value can still grow.

## Windows

- Half open, `from` included and `to` not, and on whole steps in UTC. So two
  windows that touch share no step.
- At most 24 hours and 300 steps. By minute, that is 5 hours.
- A row for another time is dropped and reported.

## Documents

An agent cannot write, change or add to a query. The text and digest of each
document are in `contracts/cloudflare/signals/analytics/documents.v1.json`, and a
test compares them with what is sent.

| Query ids | Grant, on |
| --- | --- |
| `worker-requests-*`, `worker-cpu-*`, `worker-outcomes-*` | Account Analytics Read, account |
| `http-status-*`, `security-actions-*` | Analytics Read, zone |
| `queue-now` (REST) | Queues Metadata Read or Queues Read, account |

Each family has `-limits`, `-by-minute` and `-by-hour`. No document asks for an
address, a path, a country, a user agent or a single event. New statuses and
actions count as `other`.

## Before each query

The `-limits` document asks what the plan allows: whether the dataset is on, how
far back, how long, how many rows and fields. If the answer is missing, nothing
more is sent. Older steps are marked and left out of the query. This is asked
every time, because it can change.

Cloudflare documents `firewallEventsAdaptiveGroups` as not available to Free
zones. Such a zone gives `dataset-not-enabled`, not zero events.

## Sampling

| `sampling.state` | Meaning |
| --- | --- |
| `exact` | The requested window has complete coverage and every returned row had a sample interval of 1 |
| `estimated` | At least one row in the requested window had a higher interval. `interval` is the highest observed there, even if coverage is partial |
| `unknown` | The dataset did not say, which is always so for the Worker series, or a row was lost. An interval above 1,000,000 is not believed |
| `approximate` | Queue values. Cloudflare calls them best effort |

## Queue backlog

The provider gives the present only, so there is no window. The points are the
looks that this session took in the last 24 hours, kept in memory, newest first. Nothing is
known about the time between two looks. A change of the assignment forgets them.

A field that is missing is left out. `earlier-look-incomplete` says that this was
so for a look before the present one. An oldest time of 0 means unknown, so there
is no age. A time in the future gives `clock-disagrees`. Messages without an age
give `oldest-unknown`, because they may be stuck, and an old message in an empty
queue gives `queue-contradictory`. Each of them makes the answer partial.

## Cost

One history query is two GraphQL calls, and one look at a queue is one REST call.
Cloudflare allows a user 300 GraphQL queries in five minutes. A session stops at
100 calls in five minutes, `maxCalls`, and then answers `THROTTLED`. A query sets
its calls aside before it starts, so queries at the same time share the limit. Several
sessions of one user are not added together here. No price for these reads was
looked up.

## Not confirmed

- **Unit of CPU time.** Cloudflare's examples show numbers without a unit.
- **`datetimeHour` and `datetimeMinute` on the Worker dataset.** They are
  documented for other datasets. For this one the examples show `datetime` only.
- **History of a queue's backlog.** The queue page calls the dataset
  `queuesBacklogAdaptiveGroups` in one place and `queueBacklogAdaptiveGroups` in
  another. So it is not used.
- **Grants.** The names come from the permissions page. No token was checked.

A wrong field gives an error, not a wrong number. Check the first three against
the provider's schema before any live use.

## On the bounded transport

`integrated.test.ts` runs on the transport of #82 and the simulator of #74. The totals of one day are the reference's:
2676 requests and 28 errors in production. The simulator has no limits of a
dataset and no figures of a queue, so fixed answers stand in for those two. The
rows are its own.

## Limits

- The ports for scope, policy, transport and audit have only test doubles.
- `reviewed.v1.json` holds the records that the catalogue asks for. They take
  effect when the pull request is reviewed and merged, and prove nothing before.

## Examples

`contracts/cloudflare/signals/analytics/examples.json` has two successes and two
refusals. A test compares them with what the tool answers.

## Roll back

Remove `src`, `tests` and `contracts` under `cloudflare/signals/analytics/` and
this file. Nothing in `src/core` or the CLI uses them.
