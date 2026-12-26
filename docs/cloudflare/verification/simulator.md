# Cloudflare simulator (CF-V1)

A provider that exists only in memory. Every session can test access, failures and side effects with it.
It has no URL and opens no connection. A passing test here says nothing about a real account.

## Start here

```ts
import { Simulator, assertCalls, assertClean, assertEffects, assertNoViolations } from '../src/cloudflare/verification/simulator/index.ts';

const sim = new Simulator({ seed: 1 });
const credential = sim.credentials.resolve('aurora-production-read')!;
const reply = await sim.settle(sim.transport.send(
  { operationId: 'queue.list', method: 'GET', path: `/accounts/${accountId}/queues` },
  { credential, requestId: 'r1', timeoutMs: 5000 }));
assertCalls(sim, [`GET /accounts/${accountId}/queues`]);
assertEffects(sim, 0);
assertNoViolations(sim);
```

A lost answer to a write:

```ts
sim.fault({ match: { method: 'POST' }, fault: { kind: 'timeout-after-effect' } });
await assert.rejects(sim.settle(adapter.deploy(...))); // TransportFault, code TIMEOUT
assertEffects(sim, 1); // it did happen
// The adapter must report UNKNOWN and read before it sends again.
```

Check the *adapter's* output with `assertClean(sim, output, { scope: { tenant: 'aurora', environment: 'production' }, injection: true })`.
Raw provider replies contain canaries on purpose, so they fail that check.

| Part | What it is |
|---|---|
| `transport.send(request, context)` | The only seam. It returns status, headers and body text, or throws `TransportFault` |
| `credentials.resolve(ref)` | One named credential, or null. It never falls back to another |
| `clock`, `settle(promise)` | Fake time. `settle` jumps from timer to timer |
| `journal`, `attempts`, `effects` | Append-only and chained by digest. It stores input digests, never bodies |
| `fault`, `drift`, `rotate`, `retire`, `revoke`, `expire`, `reduce` | Controls for tests |

## The world

| | aurora | borealis |
|---|---|---|
| Accounts | One for production and preview together, one for development | One for each environment |
| Zones | One for each environment | One for each environment |
| Names | The same in both projects | The same in both projects |

Each environment has a Pages project, a Worker with two versions, a deployment, D1, R2, KV, a queue with a dead-letter queue, a Durable Object namespace, routes, a custom domain, DNS, security settings, Access, API Shield operations, Gateway rules, builds, audit events, telemetry and usage.
Pages calls the Worker. The Worker binds the stores. Environments are production, preview and development. Preview and development are set up weaker than production, so security checks have something to find.

- Credentials are `<project>-<environment>-<read|develop|write|destroy>`.
- An id reads as kind, project (1 or 2), environment (1 production, 2 preview, 3 development, 0 shared), zeros, number.
- aurora's preview token can reach production scripts, because they share an account. Only the broker can stop that. `violations` reports it as `cross-environment-request`.
- What is public differs in each profile, so that a mixed-up answer shows:

| | workers.dev | Preview URLs | r2.dev | Custom domains of the bucket |
|---|---|---|---|---|
| aurora production | off | on | off | One, in its own zone |
| aurora preview | on | off | on | One, in borealis's zone |
| aurora development | on | on | on | None |
| borealis production | off | off | off | Two in its own zone, one of them switched off |
| borealis preview | off | on | off | One, and the provider does not name its zone |
| borealis development | on | off | on | One in its own zone, and one in aurora's zone that is switched off |

- Traffic follows a formula in `telemetry.ts`: production has `100·p + h` requests in hour `h`, and a quarter of them fail in hour 14. Preview has `10·p`. Development has rows that say 0, which is not the same as no rows.

## Faults

`sim.fault({ match: { operationId?, method?, path?, after?, times? }, fault })`. A fault hits once unless `times` says more.

| Fault | What the caller sees | Effect |
|---|---|---|
| `status` 400 to 504, with `retryAfterSeconds` | That status | None |
| `refused-with-200` | 200 with `success: false` | None |
| `malformed` | Cut-off JSON, HTML, nothing, or a wrong shape | The request was still handled |
| `pagination-loop`, `duplicate-item` | A next page that leads back, or an item twice | |
| `graphql-partial` | 200 with data and errors; one dataset is null | |
| `expired-credential` | 401 | None |
| `timeout-before-effect`, `connection-reset` | `TransportFault` | None |
| `timeout-after-effect` | `TransportFault` | One |
| `late-effect` | `TransportFault` | One, `ms` after the call was sent |
| `duplicate-delivery` | One answer | Two, unless the second is refused, such as a name that is taken |
| `drift` | The changed resource | Not the caller's |
| `delayed-consistency` | Reads stay old for `ms` | One |
| `latency` | A slow answer, or a timeout | |
| `defect-cross-tenant`, `defect-leak-credential` | Another project's item, or the secret | For testing a harness. The journal says `defect-without-effect` when nothing changed |

`rateLimit` in the options adds a limit per credential with real 429 answers.

## What a harness rejects

`violations(sim)` reads the journal: an altered journal, an operation that is not registered (when `operations` is given), an unknown credential, a request across projects or environments, a write that took effect twice in a row, and a write sent again without a read of the same area (such as `/accounts/<id>/workers`) in between. Another write to the same path makes it a way back, not a repeat.
The environment of an analytics or log query comes from the names in its body.
`leaks` finds secrets and canaries, also in errors, maps, headers and bytes, and in base64, hex and percent form. `foreign` finds ids and hosts of another project or environment, and names that end in `-preview` or `-dev`. Production's own names and hosts say no environment, so a preview scope finds only its ids.

## Keep the reference independent

`contracts/cloudflare/verification/simulator/reference.json` holds the expected graph and daily totals. It was written from issue #74 and the id rule. When the world changes, work out the new facts by hand. Do not copy them from the simulator.

To add a resource: add its kind in `world.ts`, its endpoint in `routes.ts`, its facts in the reference, and a test. Never paste a real response.

## Limits

- An uploaded version keeps its bindings, runtime and annotations. The upload is given as `metadata` and `modules`, not as a real multipart form. Without `modules` only a plain version is kept. Its `etag` is a value that nobody can work out, because the rule for the real one is not published. `etagOf` sets another rule.
- At the provider, a change of Worker settings or of a secret makes a new version. Here it does not. A reusable Access policy belongs to one app.
- A Pages rollback makes a new deployment with the commit and trigger of the one it brings back. The description has no trigger type for a rollback and does not say how the project looks afterwards, so this is a guess. Whether the earlier one was a successful production deployment is not checked.
- `GET builds/builds?version_ids=` says which build made a version. That run n made version n, unless it failed, is made up.
- Paths, page formats, page sizes, list containers and permission names follow Cloudflare's public OpenAPI description 4.0.0 (`cloudflare/api-schemas` on GitHub, `openapi.json`, SHA-256 `d19ec3eff668fee73a1168042426d10bb878131d977c14200f3b51ea51b4cdf0`), read on 2026-12-24. It says nothing about how a real account behaves. The developer documentation could not be reached from this environment.
- Fields that the description requires and the world does not have, such as a zone's plan or a record's `created_on`, have fixed values that mean nothing. Token verify asks for `API Tokens Read`, which the description does not name.
- Marked `unverified` in `routes.ts`: usage-based billing. The path exists, but its rows have other fields than the simulated ones.
- The description has no `result_info` for Worker versions, although the path takes `page` and `per_page`. The simulator sends one. It also calls the zone permission `Zone Zone Read` on the list and `Zone Read` on one zone; the simulator uses `Zone Read` for both.
- The documentation says that the zone of a bucket's custom domain is in the same account as the bucket. Two domains here are in a zone of the other project's account, because the projects share none. A real custom domain also has a DNS record. The simulated ones have none.
- A bucket's r2.dev address is `pub-<id>.r2-dev.example` here. The header `cf-r2-jurisdiction` cannot be sent, so every bucket is in the default jurisdiction.
- The description calls `GET workers/scripts/{script_name}/subdomain` deprecated, and accepts eleven permission groups for it, such as `Workers Metadata Read-Only`. The simulator asks for `Workers Scripts Read`.
- The largest page is enforced. The smallest page (5 for zones, 10 for D1 databases, KV keys and Durable Objects) and the default size are not.
- Also not verified: error codes, rate-limit header text, GraphQL error codes and GraphQL dataset fields.
- GraphQL is not parsed. Dataset names and the split by status or action come from the query, and scope, window and resource from the variables. What a dataset allows is made up.
- SQL is not run. The catalogue (with a condition on one name), the migration table, counts and a `CREATE TABLE` are recognized. Any other query has no rows.
- Real consistency, limits and latency are not modelled.

## Roll back

Remove the simulator directories and this file. Nothing in `src/core` or the CLI uses them.
