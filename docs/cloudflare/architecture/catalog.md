# Connector operation catalogue (#73)

One `OperationSpec` describes one variant of one connector tool: its input and
output, the fixed provider call behind it, the permissions, the risk and the
budget. `compileCatalog` turns fragments from several sessions into one sorted,
frozen catalogue, or refuses with every problem it found.

Nothing here contacts Cloudflare or grants anything. Version 1 has only the
feature states `offline` (runs against fakes) and `disabled`.

## Use it

Import from `src/cloudflare/architecture/catalog/index.ts` only. Code that is
packaged with the broker (#106) imports `runtime.ts` next to it, which is the same
without the functions that load files and make examples.

```ts
import { checkResult, compileCatalog, loadFragments, loadReviewed, resolveCall } from './src/cloudflare/architecture/catalog/index.ts';

const catalog = compileCatalog(await loadFragments(), { reviewed: loadReviewed() });
const call = resolveCall(catalog, 'inventory.list', request); // throws UNKNOWN_OPERATION or INVALID
const result = checkResult(call, answer);                     // throws INVALID_RESULT
```

In a test or a draft, `compileCatalog(fragments, { ungated: true })` skips the
review records. Such a catalogue has `reviewedDigest: null`, and a host must
not run it.

| Export | For |
| --- | --- |
| `Fragment`, `operation(draft)`, `object`, `list`, `REF`, `RESOURCE`, … | Writing a fragment |
| `compileCatalog(fragments, options)` | One catalogue. Checks everything |
| `catalog.tools` | What MCP discovery shows. Disabled, internal and unreviewed variants are absent |
| `resolveCall`, `checkResult` | The checks at the start and end of every call |
| `diffOperations` | What changed between two lists of operations |
| `Result`, `Resource`, `Plan`, `Job`, `Window`, `Page` | The shared shapes from #62 |

Generated files of the stand-in operations, for consumers that do not run
TypeScript, are in
`contracts/cloudflare/architecture/catalog/`: `catalog.v1.json` (everything but
the schemas, which it names by digest), and for each tool a
`tools/<tool>.schema.json` and a `tools/<tool>.examples.json`.

```bash
node --disable-warning=ExperimentalWarning src/cloudflare/architecture/catalog/generate.ts --check
```

## Example

Request and successful result:

```json
{"v":1,"requestId":"00000000-0000-4000-8000-000000000001","target":"ref_example-project00000","kind":"worker"}
```

```json
{"v":1,"requestId":"00000000-0000-4000-8000-000000000001","status":"ok","data":{"items":[{"ref":"ref_example-worker000000","kind":"worker","nameAlias":"stage-api","environment":"development","observedAt":"2026-01-01T00:00:00.000Z","source":"fixture","relations":[]}]},"evidenceRefs":["ref_example-evidence0000"],"observedAt":"2026-01-01T00:00:00.000Z","warnings":[],"auditId":"ref_example-audit0000000"}
```

The same request without a grant. It does not say whether the target exists:

```json
{"v":1,"requestId":"00000000-0000-4000-8000-000000000001","status":"denied","evidenceRefs":[],"observedAt":"2026-01-01T00:00:00.000Z","warnings":[],"auditId":"ref_example-audit0000000","error":{"code":"DENIED","retryable":false}}
```

## Add your operations

Export a `Fragment` as the default of `src/cloudflare/<area>/<name>/fragment.ts`.
`loadFragments` finds it by name, so no shared file changes.

- `operation()` derives the shared request and result, the risk, the approval,
  the retries, the errors, the idempotency and the audit fields. The compiler
  checks the outcome again, so writing a spec by hand does not avoid a rule.
- A tool has one owner. To add a variant to a tool that another fragment owns,
  list the tool in `extends`.
- The three fragments in `catalog/fragments/` have `seed: true`. As soon as an
  owner publishes a tool, the seed's version of that whole tool disappears.
- Record your operations as reviewed in
  `contracts/cloudflare/<area>/<name>/reviewed.v1.json`, in the same pull
  request. Until then they are listed as `needs-review` and nobody can call them.

```bash
node --disable-warning=ExperimentalWarning src/cloudflare/architecture/catalog/generate.ts --records <area>/<name> <pull request URL>
```

| You have | Write |
| --- | --- |
| One provider call | `provider: { kind: 'rest', … }`. A POST, PUT or PATCH needs a `body`: the id and digest of a reviewed template, and where its blanks come from |
| A GraphQL query | `kind: 'graphql'` with the id and digest of a stored document, and `accountTag` or `zoneTag` from the scope |
| Several calls in one tool | `kind: 'local'` with the operations in `uses`. Helpers that agents must not see are `exposure: 'internal'`. The risk, effect and errors must reach those of every part: raise the risk with `atLeast` |
| The state of a job | `kind: 'journal'`: the broker's own records, nothing sent. `job.cancel` is a journal write. Its floor is R, and `riskFrom: 'job'` obliges the policy engine to ask for what the job itself needs |
| A choice by the caller, such as a resolution | A required input with an `enum`, passed on as `request.enum.<field>` |
| A computation | `kind: 'local'` without `uses`, effect `none` |
| A list with a unit or its coverage | `items`, and the other fields in `projection.beside` |

## What is refused

| Code | Reason |
| --- | --- |
| `SPEC`, `SCHEMA`, `UNBOUNDED`, `SCHEMA_REFERENCE` | Unknown or missing field, open object, text without a pattern, list or number without a sensible limit |
| `PATTERN` | A pattern that repeats a group, looks around, has more than two open repeats, three groups or three optional parts, does not cover the whole text, or says which characters are not allowed |
| `WINDOW` | A provider call covers more than 24 hours. Only a local operation may cover a billing period, 31 days, and what it `uses` stays within 24 hours |
| `BASE_FIELDS`, `VARIANT` | The shared request, page, window or result was changed |
| `FORBIDDEN_FIELD` | An input such as a URL, path, account ID, query or approval, or an output such as a token. Also a provider field with such a name in `from`, whatever it is called here, and a route that answers with a secret. A name that ends in `Ref` is fine if its schema is `REF` |
| `UNSCOPED_ROUTE`, `FIXED_IDENTIFIER`, `PATH_PARAMETERS`, `QUERY_PARAMETERS`, `BODY` | A route that does not start at the account or zone of the scope, an identifier or the name of one resource in the spec, or a body that is not a template |
| `PERMISSIONS`, `PERMISSION_EVIDENCE_MISSING`, `EVIDENCE` | No known permission group, no source for it, a group for everything, one for another scope, one that only reads for a write, or one that writes for a database query that reads |
| `RISK_DOWNGRADE`, `APPROVAL`, `EFFECT` | A risk below the floor, below an operation it uses or below the reviewed one, an effect that the route does not have, an impact of something it uses that it does not name, or a write that another fragment adds to a tool that only reads. A route such as `bulk/delete` or `purge_cache` is always `X` |
| `RETRIES`, `PAGING`, `IDEMPOTENCY`, `BUDGET`, `ERRORS`, `AUDIT` | Does not fit the effect. Only a read that sends something is retried, and its budget has room for the retries |
| `DUPLICATE_TOOL`, `DUPLICATE_OPERATION`, `ORPHAN_FRAGMENT`, `ORPHAN_OPERATION`, `USES` | Two owners, or something that belongs nowhere |
| `EXAMPLES`, `PROJECTION`, `LOOKS_REAL` | Not exactly one valid success and refusal, output fields without a source or of another form than their transform makes, or text that looks like a real identifier |

The risk floor:

| Operation | Floor |
| --- | --- |
| Local computation | L |
| Read, or the broker's own job records | R |
| Read with a POST body, or whose permission group could also write | S |
| Write in development, to a route on the short list in `spec.ts` | D |
| Any other write, also in development | H |
| Deletion | X |

A route that is not on the list is not assumed to be harmless. So DNS, routes,
TLS, WAF, Access, secrets, billing and SQL changes are H without anyone having
to say so. `impacts` records them, and raises a listed route to H as well.

## Permissions are leads

`permissions.candidates` are group names that an issue proposes. The official
SDK does not name groups, and the provider's documentation could not be reached
from the build environment, so their evidence has the kind `synthetic`. No spec
says that a token has a grant: that is proved in the project profile (#75).

Routes and paging were read from the official SDK `cloudflare@5.2.0`, the
version in the product's lockfile. `source` holds the file, the day and the
digest of the package. It is not a dependency.

## Change an operation

A review record holds the digest of the whole operation without its examples. It
fits only that operation, so any other change makes it `needs-review` and takes
it out of discovery. That includes its description, which agents read, and
changes made while it was disabled. An operation that was recorded and is gone is
listed as `removed` until its record is deleted.

1. Edit the fragment and regenerate.
2. Show the reviewer `diffOperations(before, after)`. It names each changed place,
   lower risks, removals, and an operation that was disabled before.
3. Replace the record in the same pull request.

A lower risk is refused as long as any record with the higher one exists, so
lowering it means deleting that record in plain sight. A record is not a signature: what protects it
is that the file changes only in a reviewed pull request.

A removed field, a new required field or another meaning needs a new variant.
An incompatible change to the shared shapes needs a new `v`.

To refresh a source, read the new version of the SDK, compare the route, paging
and response, and update `source`. That is a change that needs a review.

## Where the proposed capabilities go

This was the plan. What exists now is in the [handbook](../../../contracts/cloudflare/handbook/reference/handbook.md).

| Tool and variants | Issue |
| --- | --- |
| `identity.inspect` profile, tokenHealth, permissions | #75 |
| `inventory.list`, `inventory.search`, `inventory.get` by kind | #85 (seed here) |
| `worker.inspect` settings, versions, deployments, builds, routes, pages, sourceDigest | #86 (seed here) |
| `state.inspect` metadata, consumers, namespace, schema, migrations, objectHeaders, keyMetadata | #87 |
| `capability.inspect` vectorize, workersAI, aiGateway, workflows, containers | #88 |
| `change.validate`, `change.plan` create, configure, update, deploy, rollback, delete | #89 (seed here) |
| `controls.inspect` dns, tls, waf, access, apiShield, gateway | #90 |
| `metrics.query` by series | #91 |
| `logs.query` (disabled: it needs a write permission), `health.inspect` | #92 |
| `usage.inspect` | #93 |
| `posture.assess`, `posture.compare` | #95 |
| `worker.build`, `worker.deploy` | #96 |
| `state.create`, `state.configure` | #97 |
| `edge.configure` | #98 |
| `release.promote`, `worker.rollback` | #99 |
| `job.get`, `job.cancel` | #100 |
| `incident.investigate`, `remediation.plan` | #107 |
| `shadow.decide` | #108 |

## Limits

- `canonicalJson` on `main` sorts names that look like integers by number until
  https://github.com/Scenographist/model/pull/59 lands. No name here looks like one.
- `checkResult` cannot tell a random handle from a provider identifier with
  `ref_` in front of it. Whoever makes handles must use random text.
- A pattern check finds names and values that look sensitive. It is a net, not
  proof. The adapter's projection is what keeps provider fields out.
- The evidence of a permission or a route says where it was read. The compiler
  checks its form, not whether it is true.

## Roll back

Revert the pull request. Nothing outside the owned directories imports it.
Consumers pin a commit, so they keep the version they have.
