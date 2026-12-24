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
| `hypothesis` | Clearly before the errors, nothing against it, and a link: only the new version fails while the old one gets traffic too, or the contracts of frontend and API differ |
| `verified` | A person's review names this cause, and the evidence does not contradict it |

The code never gives `verified` by itself.

**Time order.** A change that is clearly later than the first errors is ruled
out. "Clearly" includes how far each clock may be off. If nobody knows that,
the order is `uncertain`.

**Before and after.** Errors count as risen when they are at least 1 in 100 and
at least twice as frequent as before, with 100 requests or more on both sides.
If they did not rise after a change, that is evidence against it.

## Missing data

`missingEvidence` lists what is absent, late, cut or contradictory. A part with
a gap in its metrics is `unknown`, never `healthy`. The same is true with little
traffic. Database errors are visible only in logs, so without them the database
is `unknown` and the answer `partial`.

## Logs

The provider lists Observability **Write** for this read. So `logs.query` is
registered only when a person has granted a separate credential for it. The
grant names the project, the environment and an end, and is checked on every
call. No other credential is tried.

A caller chooses one of four templates and cannot write a filter. A page has at
most 100 rows and a query 10 pages. The rows are checked again here, because it
is not verified how the provider applies the filters.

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
| Release pairs of #86 | Same reasons and states, not yet connected |

## Check and roll back

```bash
npm test -- tests/cloudflare/signals/incident-evidence/*.test.ts
```

```bash
node src/cloudflare/signals/incident-evidence/publish.ts
```

Nothing is registered or deployed. To roll back, revert the pull request.
