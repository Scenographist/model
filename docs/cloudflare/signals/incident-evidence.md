# Logs and incident evidence (#92)

Two tools. `health.inspect` shows how the parts of one release are doing and
what might explain errors. `logs.query` lists typed error events, and is off.
Both run on invented data. No log, metric or account was read.

## Example

A release at 12:58, a queue delay from 13:00 and errors from 13:10:

| Seen or suggested | Level |
| --- | --- |
| Errors of the Worker from 13:10 | `observed` |
| Backlog of the queue from 13:00 | `observed` |
| The release, 12 minutes before | `correlation`, rank 1 |
| The queue delay, 10 minutes before | `correlation`, rank 1 |
| Something else | `unknown`, last |

`effectRef` names the errors that a cause might explain. Each rise has its own
list, at most three.

Both candidates have rank 1 and name each other in `alongside`. The note
`causes-not-separable` says that the evidence does not decide. The full answer
is in `contracts/cloudflare/signals/incident-evidence/examples.json`.

`logs.query` without a grant. Nothing was sent:

```json
{"v":1,"requestId":"00000000-0000-4000-8000-000000000002","evidenceRefs":[],"observedAt":"2026-01-01T15:00:00.000Z","auditId":"ref_example-audit0000000","status":"unavailable","warnings":["telemetry-not-granted"],"error":{"code":"UNAVAILABLE","retryable":false}}
```

## The four levels

| Level | Means |
| --- | --- |
| `observed` | A count from a named source |
| `correlation` | Not after the first errors. Nothing more is known |
| `hypothesis` | Clearly before the errors, nothing against it, and a link: in the same periods the new version fails at least twice as often as the old one, or the errors are in the frontend or API whose contracts differ |
| `verified` | A person's review names this cause of these errors, and the evidence does not contradict it. A review of another incident does not count |

The code never gives `verified` by itself.

**When errors start.** Errors count from five on and from 1 in 100. Periods
with little traffic are joined until there are 100 requests, and until few
errors either add up to five or stay below 1 in 100. It is a rise when
errors are at least twice as frequent as before. A rise after a gap may have
started in the gap. Without a rise, the start is unknown (`start-not-seen`).

**Time order.** A change that is clearly later than the start is ruled out.
"Clearly" includes how far each clock may be off. If nobody knows that, the
order is `uncertain`.

**Evidence against a change.** The same errors came before it, they ended while
the change stayed, or the old version failed alike. Only a later change to the
same part or to the failing part can have undone it. Versions are compared
within each period, because traffic moves from one to the other over time.

**The release pair** is shown but explains nothing when its reading is too old.
If there may be a second answer, it is `unknown`.

## Missing data

`missingEvidence` lists what is absent, late, cut, unreadable or contradictory. A part
with a gap in its metrics is `unknown` or `degraded`, never `healthy`. The same
is true with little traffic, and when the logs show clearly more failed requests
than the metrics (`metrics-and-logs-disagree`). Failing parts come first when the list is cut.

Database errors are visible only in logs. A log row names the Worker, so
`uses` says which database it has. With several databases it is not known
which one failed. The absence of such errors does not prove a healthy database.

Of two contradictory records, neither is used.

**A queue** is `degraded` from 1,000 messages on (`backlog`), or when one has
waited an hour (`messages-stuck`). It is healthy only if every period has an
age for its messages. Otherwise it is `message-age-unknown`.

**`errors`** are the requests that the platform counts as failed: an exception,
a limit, an internal fault. A Worker that ends normally and answers 500 is not
among them. So `errors-low` does not show that visitors saw no errors.

## Facts from the other tools

`factsFromTools()` fills `FactsPort` from `metrics.query` (#91) and
`worker.inspect` (#86). The host says which resources belong to a release, since
no tool does. It never calls `logs.query`.

| Fact | From | What it cannot say |
| --- | --- | --- |
| Requests and errors of a Worker | `error-rate`, by minute up to five hours, else by hour | Steps with `no-rows`, `open`, `unknown` or `not-retained` are not measured, so the Worker is not healthy. There are no counts for each version |
| Backlog of a queue | `queue-backlog` | A look is one moment. It can show trouble, and never that the queue was fine in between |
| Deployments | the views `deployments` and `pages` | Nobody states how exact their times are, so the order is `uncertain` unless the host knows it. Split traffic identifies a new version only when the listing is complete and the current and preceding deployments each have a distinct timestamp |
| Release pair | the view `release` | It is the present pair |
| Frontend, database | nothing | They stay `unknown` |

`metrics-may-be-sampled` or `metrics-are-sampled` says that the counts are not
known to be exact, and `queue-values-are-approximate` that the provider calls
those best effort.

## Logs

The provider's API description lists read groups for this call, among them
`Workers Observability Read`, beside groups that can also write. Whether a read
group is enough has to be checked by a person with a real token, and nobody has.
So `logs.query` stays disabled, and is registered only when a person has granted
a separate credential for it. The
grant names the project, the environment and an end, and is checked on every
call. An end that is not a time is no grant. No other credential is tried.

A caller chooses one of four templates and cannot write a filter. A page has at
most 100 rows and a query 10 pages. The rows are checked again here, because it
is not verified how the provider applies the filters.

Logs of the last five minutes may still be missing (`logs-may-be-late`). If the
provider counts more rows than it gave over all pages, the answer says `rows-missing`. That
reading of `count` is an assumption.

| From a row | Comes out |
| --- | --- |
| Outcome, status code, time | A class and the time |
| Error text | One of six database classes, marked `text`. The text is dropped |
| Trace, version and event identifiers | Handles that differ between projects |
| URL, headers, body, SQL, user, message | Nothing |

Whoever can make the program write a log line can fake a database class.
Therefore a cause that rests on `text` stays a `correlation`. An instruction
in a log line has no way into the output.

To combine log events with health, pass them to `investigate()` as `events`.
`health.inspect` does not do it, because it is a plain read (`R`) and logs are
sensitive (`S`).

## Status

| What | Status |
| --- | --- |
| Correlation, redaction, paging and grants | Tested with invented data |
| Field names of the log rows | From the types of `cloudflare` 5.2.0, not from a real answer |
| Queries against the provider, real logs, real metrics (#91) | Not tested |
| Facts from `metrics.query` and `worker.inspect` | Tested with invented answers, and with the real tools on the simulator (#74) |

## Check and roll back

```bash
npm test -- tests/cloudflare/signals/incident-evidence/*.test.ts
```

```bash
node src/cloudflare/signals/incident-evidence/publish.ts
```

Nothing is registered or deployed. To roll back, revert the pull request.
