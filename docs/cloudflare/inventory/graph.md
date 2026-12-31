# Resource graph (#85)

The graph joins what the product declares with what was read, for one project
in one environment. It answers `inventory.list`, `inventory.search` and
`inventory.get`.

Everything here is offline and synthetic. No part of it has talked to
Cloudflare. The scope, policy, audit and transport behind it are test doubles,
except in the tests on the real transport described below.

## Use it

Import from `src/cloudflare/inventory/graph/index.ts` only.

| Export | For |
| --- | --- |
| `createInventory(options)` | The three tools for one trusted session |
| `GraphSession` | What a session knows, and the frame around every call. Other tools share it |
| `Reader`, `ReadContext`, `READERS` | Reading one kind of resource. Other issues add their own |
| `collect(ports, reading)` | One read operation, page by page, with every check before the first call |
| `buildGraph({scope, declaration, observations})` | The graph itself. Pure |
| `traverse(graph, from, {direction, kinds, depth})` | A bounded walk |
| `listOperations(source)` | The catalogue entries for a new kind |
| `overTransport(options)` | This module's transport port on top of the bounded transport of #82 |
| `underIdentity(options)` | The scope, policy and audit ports on top of #75, #83 and #84, and the way in for a tool call |
| `ScopePort`, `PolicyPort`, `AuditPort`, `TransportPort` | What #75, #83, #84 and #82 must provide |

| Tool | Input | Reads the provider |
| --- | --- | --- |
| `inventory.list` | `kind`, `parentRef?`, `page` with filters `state`, `nameAlias` | When the last read is older than five minutes and there is no cursor |
| `inventory.search` | `kind`, `aliasPrefix`, `page` with filter `state` | Never. Warns when the last read was not whole |
| `inventory.get` | the ref as `target` | Never |

`target` for list and search is the project's own ref. This issue covers the
kinds `account`, `zone` and `worker`.

Every `call` takes an `AbortSignal` as its last argument. Once it aborts, no
further call is made, and the answer is `unavailable` with `cancelled`.

`retryable` is true only if a cause can pass by itself, such as a timeout, a limit
or a provider that is down. A refusal by the provider, a missing grant or an item
that cannot be read is not such a cause. This holds for partial answers as well.

## Resources

A resource is keyed by project, environment, account, zone, kind and provider
identity. Names are never compared to decide who owns something. A product
name is linked to an assigned resource when the assignment says so
(`declaredAs`), or when the provider uses the name as the identity, as it does
for Workers, Pages projects and R2 buckets.

| State | Meaning |
| --- | --- |
| `matched` | Read, and every declared fact was seen and agrees |
| `drifted` | Read, and a declared fact differs. `drift` names it |
| `undeclared` | Read and assigned, but not in the product's configuration |
| `absent` | A complete read did not contain it |
| `inaccessible` | Not permitted, or now held by another account |
| `unavailable` | The provider did not answer |
| `unknown` | Not enough was seen to say |
| `unassigned` | Declared by the product, with no assigned resource for it |

Only a complete read can show that something is absent. A listing that stopped
early, an item without a readable identity, a failure or a missing permission
never does.

A zone that a complete listing of its account lacks, and that gives no answer
when it is read by itself, is not known to be ours any more. All that was seen
of it is dropped, with its contents, and its reason is `ownership-unconfirmed`.

`freshness` is `current`, `stale` or `never`. A failed refresh keeps the last
answer, which then ages. `source` is `fixture` for anything read until a real
transport exists, and `declared` for what was never read.

## Edges

| Edge | From | To |
| --- | --- | --- |
| `owns` | account, zone or resource | what it holds. From the assignment only |
| `routesTo` | route or domain | Worker |
| `binds` | Worker | database, bucket, namespace |
| `produces`, `consumes` | Worker | queue |
| `deploys` | deployment | version |
| `dependsOn` | Pages project, queue | Worker, dead-letter queue |

A resource that is gone has no edges of its own left. An edge to something that
was seen to be gone later on stays, as `drifted` if it is declared, and with the
confidence `contradicted`: the binding is there and leads nowhere. An account or
a zone that is gone, or a zone that moved, takes along what is in it, also the
routes that hang on a Worker. One Worker has one binding of a name,
so a later read that shows it bound to something else replaces the edge.

Each has a state (`matched`, `drifted`, `undeclared`, `absent`, `unknown`,
`assigned`), a source and a confidence. `confirmed` needs both the declaration
and a read. An observed edge to something outside the scope is not reported. If
it replaces a declared edge, that edge shows as `drifted`, and what it points to
now is not named.

No tool of this module walks the graph yet: `traverse` is an export for other
modules. Edges that form a circle are allowed, since two Workers may bind each
other. A walk visits at most 200 nodes to a depth of at most 6. It enters a cycle once
and reports `CYCLE`, `DEPTH` or `NODES` when it left something out.

## Graphs that are not whole

Each case has a test under `tests/cloudflare/inventory/`:

| Case | What the graph says | Test |
| --- | --- | --- |
| A declared binding is not there | `absent`, if the whole list of bindings was read. Otherwise `unknown` | `worker-map/inspect.test.ts`, "drift in bindings" |
| A declared name has no assigned resource | `unassigned`, and the edge is `unknown` | `graph/graph.test.ts`, "a declaration alone proves nothing" |
| Two assigned resources share an alias or an identity | The scope is refused | `graph/graph.test.ts`, "could mean two things" |
| A zone or an item is in another account | `inaccessible`, without its contents, and the other owner is not named | `graph/graph.test.ts`, "moved to another account" |
| A resource, zone or account was deleted | `absent`, its contents go along, and an edge to it is contradicted | `graph/graph.test.ts`, "seen to be gone later on", "takes everything in it along" |
| A newer deployment is not live, or an old one is listed | `stale-frontend`. Only a deployment that can be proven is active | `worker-map/inspect.test.ts`, "split traffic", "a release pair" |
| A permission is missing | `inaccessible`, and nothing is called absent | `worker-map/inspect.test.ts`, "what was not seen is unknown" |
| The provider's pages do not fit together | `partial`, and what is missing is `unknown` | `graph/transport.test.ts`, "a list whose totals do not fit" |

## One replay of everything

`tests/cloudflare/inventory/replay.test.ts` reads one simulated project with the
graph, the Worker map and the state map together, as #64 asks:

| What is wrong | What comes out |
| --- | --- |
| The Worker has another database under the declared name `DB` | The declared edge is `drifted`, the other is `undeclared`. Neither is called matched |
| Every list gives its first item twice | The same graph, with the same digest |
| Pages lead back to the start | `partial`. What was not listed is `unknown`, and the release is not called compatible |
| The provider refuses the zone | The zone is `inaccessible`. No route is called absent, and the rest is read as before |
| Only one side of the release is attested | The release is `unknown` |

In each run the simulator's journal shows reads of this project only, no write
and no effect. Nothing here ran against a real account.

## What a caller cannot learn

- An unknown ref, a ref of another project and an operation that is not enabled
  give the same refusal. None causes a provider call.
- Items that are not assigned are dropped before their other fields are looked
  at. The answer is the same with 0 and with 500 of them.
- Refs are keyed digests. Provider ids, account names and domains are not in
  any answer. The audit record holds digests of the input.
  A fault and an answer that fails its own check are recorded too.
- A cursor is a random handle bound to the subject, authority, graph, query and
  page size. It ends after five minutes, and when anything in its list changes.
- Any change to the authority drops everything that was read. The graph is then
  built again from the declaration and the new assignment. Saved inspection pages
  expire when the assignment changes, even when its policy revision and credential
  generation stay the same. A call refused under withdrawn scope also expires its
  old pages. Restoring an earlier assignment requires a fresh read.

## Examples

`contracts/cloudflare/inventory/graph/examples.json` has three successes and a
refusal. A test compares them with what the tools answer. The refusal:

```json
{"v":1,"requestId":"00000000-0000-4000-8000-0000000000aa","status":"denied","evidenceRefs":[],"observedAt":"2026-01-01T00:00:00.000Z","warnings":[],"error":{"code":"DENIED","retryable":false}}
```

`contracts/cloudflare/inventory/graph/preview.json` is the preview environment
of Scenographist with made-up identities:

```text
frontend --dependsOn--> scenographist-production (unassigned)
api --binds-----> database, assets
api --produces--> generation --dependsOn--> generation-dlq
api --consumes--> generation
```

The first line is what the product configures at the pin:
`cloudflare-pages/wrangler.toml` has no section for preview, so a preview
frontend calls the production Worker.

## When a list counts as whole

Only a whole list can show that something is `absent`. A list with pages is whole
when its last page came and the number of different items is the provider's own
total, if it states one. Too few and too many are both `partial`, since then
something was missed or changed during the read. The list of Workers has no pages.
It comes in one answer of at most 1 MiB, and a larger one is `unavailable`.

## Provider calls

Each is an internal operation, such as `inventory.read-zone/default`. A profile
must allow it as well as the tool that uses it.

From Cloudflare's OpenAPI description 4.0.0, read on 2026-12-24. Its digest is
in `sources.ts`.

| Call | Why | Permission groups, any one |
| --- | --- | --- |
| `GET /accounts/{account_id}` | An assigned account answers under its own id | Account Settings Read |
| `GET /zones?account.id=` | Assigned zones in an account | Zone Read |
| `GET /zones/{zone_id}` | Whether a zone missing from the list moved | Zone Read, Zone Settings Read |
| `GET /accounts/{account_id}/workers/scripts` | Workers. The provider does not page this | Workers Metadata Read-Only, Workers Scripts Read |

`GET /accounts` is not used. Its description names no permission group, and it
would list accounts that are not assigned.

## On the bounded transport

The bounded transport (#82) gives projected data only. The readers here need
the provider's answer, because what may be kept depends on what is assigned.
`overTransport` puts a memory around the broker's own wire. It holds the last
answer of one request until the reader has it. Credentials, limits, retries and
audit stay in the bounded transport. Only reads pass, and no agent gets this
port. A 404 becomes "not there" here, since every path part is from an assigned
resource.

`support/integrated.ts` runs a tool on the real transport and the simulator of
#74, and the tests below use the real profile, policy and ledger. They run in every
`npm test`.

## Under the profile, the policy and the ledger

`underIdentity` builds the assigned scope from the signed profile of #75, with
the ids that its authority confirms. Then every tool call goes through its
`call`:

1. The target's ref becomes the authority's handle for the same resource.
2. `AuditedPolicy.run` decides and records. A refusal ends here.
3. The tool runs. Each read inside it is allowed only while this action runs,
   only if the action lists it under `uses`, and only if policy still says yes.
4. `lease(operation, zoneId)` gives the transport one credential for that read.
5. The ledger gets the outcome. Without a stored record there is no answer.

Called directly, without step 2, the tools read nothing.

- An operation of class S, such as source, schema or key names, needs the
  `sensitive-read` entitlement and a signed approval. The answer until then is
  `denied` with `approval-required`.
- A name whose owner the authority cannot confirm is left out of the scope.
  `withheld()` lists those names for the broker.
- `declaredAs` and `prefixes` are not in the profile. The operator gives them
  as `stated`.
- The ledger has one record for each tool call. The single requests are in the
  transport's audit.

This needs #83 at `da1a4f2` and #84 at `10c70e6` or later. Before those, the
ledger refused operation names with a digit, and an action on a Worker got no
credential for a zone.

A read that the broker refused itself has the reason `policy-denied`.
`provider-denied` means that the provider was asked and said no.

## Limits

- The permission groups are candidates from the description. Nobody has checked
  them against a real token.
- `reviewed.v1.json` holds the records that the catalogue asks for. They take
  effect when the pull request is reviewed and merged, and prove nothing before.
- One request starts at most 60 reads. Projects with more missing zones than
  that get a partial answer with `budget-spent`, and the next request starts with
  what was not read.

## Roll back

Remove `src`, `tests` and `contracts` under `cloudflare/inventory/graph/` and
this file. Nothing in `src/core` or the CLI uses them.
