# From an authorized project to a report (#85 to #95)

One run lists the assigned resources, inspects their configuration, measures them, captures the
readings, compares them with a reviewed baseline and writes a report. Every step goes through the
tools, so the policy, the budgets and the audit stay where they are. The pipeline sends nothing
itself, and it refuses an operation that is not a read.

It is a function for the host and not a tool, and everything here is offline and synthetic.

## Use it

```ts
import { createPipeline, markdown } from './index.ts'; // src/cloudflare/posture/pipeline

const pipeline = createPipeline({ session: inventory.session, catalog, call, posture, newRequestId });
const report = await pipeline.run({ baselineRef, window: { from, to }, identity, dependencies });
const page = markdown(report);
```

`call(tool, input)` is the guarded way to the tools: `underIdentity(…).call` of the inventory module, with
the approval of a person where one is needed. `posture` is what `createPosture` gives.

| Stage | Asks |
| --- | --- |
| Discovery | `inventory.list` for every kind in the catalogue |
| Configuration | `worker.inspect`: settings, exposure, routes, versions, deployments, pages. `state.inspect`: metadata, consumers, migrations, publicAccess. `controls.inspect`: dns, tls, waf, apiShield, access |
| Telemetry | `metrics.query`: requests, errors, error-rate, http-status, security-events, queue-backlog. Only with a `window` of at most 24 hours |
| Assessment | `posture.assess`, on readings of this run only |

The steps are in `plan.ts`. Four of them are class S and need an approval in the usual way: `controls.inspect`
for `waf` and `access`, `state.inspect` for `migrations`, and `metrics.query` for `security-events`.
Without one, the report has the reading with its reason, and goes on.

## Read the outcome

| `outcome` | Meaning |
| --- | --- |
| `deviations-found` | At least one rule found a deviation that nobody accepted. `open` lists what else is missing |
| `no-deviation-seen` | Every rule had evidence, every reading of discovery and configuration was whole, no reading or relation pointed out something else, and nothing differed |
| `not-enough-evidence` | No deviation was seen, but something is missing. **This is not a pass** |

A rule that had nothing to compare is `rule-without-evidence-…` in `open`. So a baseline without reviewed
advisories never gives `no-deviation-seen`. Neither does a public Worker or bucket that the baseline does not name
(`public-worker-not-in-baseline`, `public-bucket-not-in-baseline`). The same holds for whatever else was read and is not named:
`access-app-`, `tls-zone-`, `waf-zone-`, `dns-record-`, `api-operation-` and `worker-bindings-not-in-baseline`. `worker-address-not-in-baseline` is
for a route or a custom domain that `workers[].addresses` does not have. The refs and revisions come from `worker.inspect` with the view
`routes`. A route that keeps its id and gets another address has another revision, and is not approved any more.
`worker-addresses-not-known` says that the routes were not read whole or not lately, and `worker-domain-outside-scope` that a Worker has a
custom domain in a zone that is not assigned. If the key for refs changes, every
address has to be approved again. After a read of the routes that failed, an earlier good one still counts until it is too old. An app that is open to everyone and that nobody
named is not a finding, because no rule knows what was approved. It is not a clean report either. Measurements do not count here: traffic says nothing about a setting.
So the outcome can be `no-deviation-seen` although every measurement was refused.

`reported` in a reading has what the view itself points out and no rule judges, such as `declared-consumer-absent`.
It keeps the report open (`reported-by-a-reading`). Three words only describe and do not: `no-consumer`, `no-producer` and
`public-address`. The last one names every Worker and bucket with a public address, also an approved one.
A relation that is absent, drifted or unknown gives `relations-unresolved`.

An exception (`exceptionsRef`) can only accept the deviation that it names. One that is not valid accepts nothing: the deviation stays,
`assessment.exceptions.rejected` says which entry it was and why, and `open` has `exception-rejected`. A document of another project is refused, and
the report then has `not-assessed`.

## What a gap looks like

`readings` has one row for every question, with its status, reasons, time and audit id. `capabilities`
sums them up for each operation:

| `state` | Meaning |
| --- | --- |
| `answered`, `partly`, `not-answered` | All, some or none of the readings gave an answer |
| `disabled` | Switched off in the catalogue. `logs.query` is, because its permission can also write. It is never called |
| `not-offered` | Not in this catalogue, or without a review |
| `not-asked` | No window was given, or it needs a request of its own, such as `health.inspect` |
| `none-assigned` | The project has no resource of this kind |

`measurements` keeps four things apart: `measured` (the value can be 0), `no-rows` (the provider had
nothing and did not say zero), `unknown` (such as an error rate without requests) and `not-read`.

`relationships` counts the edges of the graph by kind and state, and lists each one that is `unknown`,
`drifted` or `absent`. An edge needs an equal provider identity. Similar names never make one.

## When there is no report

If the session ends, or its scope, grants or policy change on the way, the run throws `DENIED` and gives
nothing. One report has one authority. A list ends after 20 pages (`more-not-read`), a run after 500
readings (`step-limit`), and nothing new is asked after 5 minutes (`time-limit`). Each call also has the calls and
the deadline of its own operation. All of this is then in the report. A report that does not fit
`contracts/cloudflare/posture/pipeline/report.v1.schema.json` is not given out.

## How it is tested

`tests/cloudflare/posture/pipeline/` runs everything on the real transport, profile, policy engine
and ledger. The provider is the simulator, and stand-ins answer where it has nothing. The tests cover a
missing permission, a provider that is overloaded for a moment or for good, a server fault, an answer that is not
JSON, a value of the wrong type, a weak record on the second page, one record twice and in two versions, a
foreign record, a zone that moved to another account, and a session that ends on the way.

`example.json` and `example.md` in the contracts folder are such a run.

## Limits

- No real Cloudflare account was used. A real run needs a person who approves it, a reviewed baseline and a
  token whose grants were verified.
- Resources that are not assigned are not looked for, so the report cannot say that there are none.
- A run is not one moment. Every reading has its own time, and `maxAgeMinutes` of the baseline ends old ones.
- The CPU series is left out, since the provider does not state its unit.

## Roll back

Revert the pull request. Nothing is stored, and no other module imports this one.
