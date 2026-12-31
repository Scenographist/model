# Optional services (#88)

`capability.inspect` says whether one project can use Vectorize, Workers AI, AI
Gateway, Workflows or Containers, and describes what it has. All five are off
until a project's own profile turns them on.

Everything here is offline and synthetic. No part of it has talked to
Cloudflare.

## Use it

Import from `src/cloudflare/inventory/optional-services/index.ts` only.

```ts
const profile = capabilityProfile({
  v: 1, project: 'stage', environment: 'preview', enabled: ['vectorize'],
  entitlements: [{ capability: 'vectorize', entitled: true, validUntil: '2027-01-01T00:00:00.000Z' }], declared: ['vectorize'],
});
const map = createCapabilities({ session: inventory.session, profile });
await map.call('capability.inspect', { v: 1, requestId, target: inventory.projectRef(), kind: 'vectorize' });
```

A profile of another project or environment counts as none. `createCapabilities`
checks the profile again, whatever its type says. Unknown fields and dates that
do not exist are refused. When an entitlement ends, subsequent pages report it as
unknown. They retain the time of the original provider observation and make no
additional provider request.

## Five questions, five answers

| Field | Question | Comes from |
| --- | --- | --- |
| `documented` | Does the provider describe it? | The OpenAPI description. Always true for these five |
| `configured` | Does this project bind or hold it? | The assignment, and `declared` in the profile |
| `entitled` | Does the plan include it? | A dated statement in the profile |
| `permission` | May this session read it? | The grants, and then the provider's answer |
| `observed` | Did a read answer? | The read itself, at `verifiedAt` |

None is worked out from another. A model in the list of Workers AI does not mean
that the project uses it, and a refusal by the provider does not mean that the
plan lacks it: it gives no reason.

## Availability

| Value | Provider calls |
| --- | --- |
| `disabled`, `not-entitled`, `not-configured` | none |
| `no-permission` | none. This session has no grant, no approval, or may not make this read |
| `available` | Every read was complete |
| `partial` | Something is missing. Nothing is called absent |
| `unavailable` | The provider refused or did not answer |

## What each service shows

A = `/accounts/{account_id}`. Everything is a GET with an account token. The
candidates come from Cloudflare's OpenAPI description 4.0.0, read on 2026-12-24.

| Flag | Calls | Permission groups, any one | Shown |
| --- | --- | --- | --- |
| `vectorize` | `A/vectorize/v2/indexes`, not paged | Vectorize Read | Dimensions, metric, date |
| `workersAI` | `A/ai/models/search`, by number | Workers AI Metadata Read, Workers AI Read | Name and task of each model |
| `aiGateway` | `A/ai-gateway/gateways`, by number | AI Gateway Metadata Read, AI Gateway Read | Authentication, logging, cache, rate limit, DLP and spending flags |
| `workflows` | `A/workflows` and `/{workflow_name}/versions`, by number | Workers Metadata Read-Only, Workers Scripts Read | Class, Worker, number of versions |
| `containers` | `A/containers/applications/{application_id}`, one by one | Workers Containers Read | Health, instance counts, scheduling, Durable Object |

Only assigned resources are described. Names of others, descriptions, images,
commands, variables, keys, headers and addresses are never copied.

`boundBy` lists up to 20 Workers that bind a resource. More gives `truncated`.
`bindingsKnown` is true only if the last look at every assigned Worker was whole
and is at most five minutes old. Otherwise an empty list proves nothing.

After a failed read, the facts of an earlier one are still shown, with its time.

The list of models is the same for every account. The first account that this
session may ask is asked, and no other.

## Containers

The description names no permission group for the listing of applications. So the
listing is not in the catalogue, and `collect` refuses it. `containerListing`
opens it as soon as there is evidence, with its page token. Until then each
assigned application is read by its id, for which a group is named. A missing
grant for Containers does not affect the other four.

The permissions page calls the group "Containers Read", and the description
"Workers Containers Read". Only the second is a candidate here.

## Cost

Reads of descriptions only. Nothing here runs a model, fetches a vector, reads a
prompt or a log, starts a workflow or a container, or creates anything. No price
was looked up, so whether these reads count against a quota is not known.

At most 10 pages are read for each listing. The versions of all workflows share
another 10 pages in one request, and at most 20 container applications are read.
More gives `truncated`, and a workflow whose versions were not read shows no
count.

## Grant verification

An operator checks the token's groups and writes them into the assignment (#75).
A name in the table above is a candidate, not a grant. After a read the provider
answers, `permission` is `verified`; after a refusal it is `refused`.

## On the bounded transport

One test runs all five services on the transport of #82, and expects the same
facts as from the test double.
The simulator has none of these services, so fixed answers stand in for them.

## Limits

- No permission group was checked against a real token.
- The description leaves the shape of a model open. The fields `name` and
  `task.name` are an assumption. An entry without them is dropped, and the result
  says `malformed-item`.
- A version that names another workflow is dropped too, also when the id of this one
  is not readable. Then no number of versions is shown. Versions that name none are believed.
- `reviewed.v1.json` holds the records that the catalogue asks for. They take
  effect when the pull request is reviewed and merged, and prove nothing before.

## Examples

`contracts/cloudflare/inventory/optional-services/examples.json` has a success, a
service that is off, and a refusal. A test compares them with what the tool
answers.

## Roll back

Remove `src`, `tests` and `contracts` under
`cloudflare/inventory/optional-services/` and this file. Nothing in `src/core` or
the CLI uses them.
