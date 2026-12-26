# Worker and Pages map (#86)

`worker.inspect` compares one Worker with the product's configuration, and
says whether the live frontend and API belong together.

Everything here is offline and synthetic. No part of it has talked to
Cloudflare.

## Use it

Import from `src/cloudflare/inventory/worker-map/index.ts` only.

```ts
const worker = workerConfig(wranglerToml, 'production');
const pages = pagesConfig(pagesToml, 'production');
const inventory = createInventory({ ...ports, declaration: declarationOf(productSha, worker, pages), readers: { ...READERS, 'pages-project': readPagesProjects } });
const map = createWorkerMap({ session: inventory.session, worker, pages, evidence, artifacts });
await map.call('worker.inspect', { v: 1, requestId, target, view: 'settings' });
```

| View | Target | Shows |
| --- | --- | --- |
| `settings` | Worker | Bindings with their state, cron triggers, compatibility date, findings |
| `exposure` | Worker | Whether it is public on `workers.dev` and on addresses of single versions, next to `workers_dev` and `preview_urls` of the configuration. Shows and calls no address |
| `versions` | Worker | Uploaded versions |
| `deployments` | Worker | Deployments, the traffic share of every version, and which one is active |
| `builds` | Worker | Workers Builds runs with status, outcome and commit |
| `routes` | Worker | Custom domains, and routes in assigned zones |
| `pages` | Pages project | Deployments for this environment |
| `release` | Worker | Whether the frontend and every live API version belong together |
| `sourceDigest` | Worker | A digest and sizes of the source. Sensitive, with its own approval |

## Configuration

`workerConfig` reads one section of `wrangler.toml`. A named environment has
only its own bindings. `triggers`, `compatibility_date` and `assets` are
inherited; bindings, `ai`, `unsafe`, `version_metadata` and `vars` are not.
This follows Wrangler's own validation in `cloudflare/workers-sdk`,
`packages/workers-utils/src/config/validation.ts` (sha256
`cfbb2b527872f02da024a56bef9fe8697bfc9c28f0fb7e4950261363a28c57cf`, read on
2026-12-24).

A Pages file is different: without a section for an environment, it applies to
production and to preview.

What this finds in the product at `0c3769060f444938eb1e9a7a3e7d8a85b444665f`:

| Finding | Where | Meaning |
| --- | --- | --- |
| `not-inherited` `AI` | preview, production | AI is only configured at the root. The deployed Workers do not have it |
| `placeholder-id` `DB` | all | The file has no real database id |
| `other-environment` `SCENOGRAPHIST_API` | preview | `cloudflare-pages/wrangler.toml` names `scenographist-production` and has no preview section, so a preview frontend calls the production API |

## Binding states

| State | Meaning |
| --- | --- |
| `matched` | Declared, observed, and it points to the assigned resource |
| `drifted` | Another type, or another target |
| `undeclared` | Observed, but not in the configuration |
| `absent` | Declared, and a complete answer did not have it |
| `unknown` | Part of the answer was missing, or nothing links the target with the name in the file |

`targetState` is `assigned`, `not-assigned`, `none` or `unknown`. A binding to
something outside the scope is reported without naming it, as
`binds-outside-scope`. Variables and secrets that the configuration does not
name are counted by type. Their names and values are not shown.

If the file states a provider id that is not a placeholder, that id decides.
Otherwise the assignment must state the link with `declaredAs`. A name that
occurs twice in the provider's answer counts as unreadable.

A binding names a queue by name, while the assignment holds its id. The queue
list of the provider joins the two.

## Public addresses

The view `exposure` compares two switches of the provider with the file:

| `state` | Meaning |
| --- | --- |
| `matched`, `drifted` | The file says it, and the provider has the same or the opposite |
| `undeclared` | The file does not decide it. `live` still says what is there |
| `unknown` | The answer did not say it. This is never shown as off |

If the file has a route, Wrangler switches `workers.dev` off by default, so that counts as
declared. Without a route Wrangler's default is on. Nobody decided that, so the view says
`not-stated`. The next deployment then switches the address on again, also after somebody
switched it off in the dashboard.

Cloudflare's API description lists this call among its legacy ones, in a note for its SDKs. It
does not mark the call as deprecated. The newer `GET A/workers/workers/{worker_id}` has the same
two switches, but takes an id that no other view needs yet.

An Access policy can protect such an address, and this view does not look for one.

## Whether the source can be seen

| What happened | Answer of `sourceDigest` |
| --- | --- |
| The provider has nothing there | `failed`, `not-found` |
| The provider refuses the token | `unavailable`, `provider-denied` |
| The project has no approval or grant for it | `denied`, `grant-required` or `grant-missing`, without a call |
| No answer in time | `unavailable`, `timeout` |
| An answer that is not source | `failed`, `malformed-item` |
| It was read | `ok`, with a digest, and `no-reference` if there is nothing to compare it with |

## Release pair

The rule is that of `shared/release.ts` in the product: both sides need an
artifact, a revision, a build time and both contracts, and the contracts must
agree. The facts must come from trusted evidence about the exact Pages
deployment and Worker version, such as a runtime probe or a deployment receipt.

| State | When |
| --- | --- |
| `compatible` | The service binding points here, and every version with traffic is proven to match |
| `incompatible` | A contract differs, or the service binding is absent or points elsewhere |
| `unknown` | Anything else |

A successful build with the right commit does not change the state. It gives
the reason `build-does-not-prove-deployment`. Other reasons are
`mixed-traffic`, `stale-frontend` (a newer deployment succeeded and is not
live), `revisions-differ`, `build-history-unknown` and
`frontend-evidence-contradicted` (it names another commit than the provider, so
it is not used). `api-evidence-contradicted` is the same for a version and the
build that made it. If the provider's answer has no readable list of services, the
reason is `service-binding-unknown`, not `service-binding-absent`. A frontend may bind other services. Only the bindings that the
Pages file gives to this Worker decide.

Each version with traffic is joined with the build that made it, as `build` and
`buildCommit`. A version that Workers Builds did not make has neither. Preview has no single
live frontend, so its state is never `compatible`.

## Graph edges

| Edge | From a read of |
| --- | --- |
| Worker `binds`, `produces`, `dependsOn` its targets | settings |
| deployment `deploys` version | deployments |
| route or domain `routesTo` Worker | routes, domains |
| Pages project `dependsOn` Worker | Pages projects |

Routes and domains are shown for zones that are still ours. If the zones were read and
one moved, is missing or was refused, its routes are left out with the warning
`zone-not-confirmed`.

## Provider calls

From Cloudflare's OpenAPI description 4.0.0, read on 2026-12-24. A = `/accounts/{account_id}`.

| Call | Permission groups, any one | Pages of |
| --- | --- | --- |
| `GET A/workers/scripts/{script_name}/settings`, `/schedules` | Workers Metadata Read-Only, Workers Scripts Read | not paged |
| `GET …/subdomain` | the same | not paged |
| `GET …/versions`, `…/deployments` | the same | 100 |
| `GET …/content/v2` | Workers Content Read-Only, Workers Scripts Read | not paged |
| `GET A/builds/workers/{external_script_id}/builds` | Workers CI Read, Workers Metadata Read-Only | 100 |
| `GET A/builds/builds?version_ids=` | Workers CI Read, Workers Metadata Read-Only | not paged, one version per call |
| `GET A/workers/domains` | Workers Metadata Read-Only, Workers Scripts Read | not paged |
| `GET /zones/{zone_id}/workers/routes` | Workers Routes Read | not paged |
| `GET A/pages/projects` | Pages Metadata Read, Pages Read | 10 |
| `GET A/pages/projects/{project_name}` | the same | not paged |
| `GET …/deployments` | the same | 25 |
| `GET A/queues` | Queues Metadata Read, Queues Read | 100 |

Builds hang on the Worker's immutable tag, not on its name, so the list of
Workers is read first. 100 versions take one call, 1,000 take ten.

## Source

The transport hands over the content type and the bytes. They are separated
into modules, measured and dropped before anything else sees them. The digest
covers the kind, name and content of each module, and does not depend on their
order or on the multipart boundary. Nothing is run. Names, comments and content
are not shown or stored. More than 1 MiB is refused.

The wire of #82 carries text. If a byte did not survive that, as in a Wasm
module, the answer is refused: a digest without it would say `differs`.

## Examples

`contracts/cloudflare/inventory/worker-map/examples.json` has two successes and
a refusal. A test compares them with what the tool answers.

## On the bounded transport

`integrated.test.ts` runs every view on the transport of #82 and the simulator
of #74, in production and in preview, and compares the edges and the active
version with the simulator's reference. Nobody attests
anything there, so `release` is `unknown`. The simulator cannot say which build
made a version. The test answers that one call itself.

## Limits

- The permission groups are candidates. Nobody has checked them against a real
  token.
- The service binding is read from the Pages project. Cloudflare applies it to
  the next deployment, so the live one can still have an older binding. Only a
  runtime probe can tell.
- Whether the first deployment is the active one follows the provider's
  description. If the dates disagree, `active` is `unknown`.
- A domain or binding outside the assigned scope is not named. If the Worker has a
  custom domain in a zone that is not assigned, the warning is
  `domain-outside-scope`.
- The `revision` of a route or a domain stands for its address, and says nothing
  else about it. The key for refs is part of it, so a new key gives every address a
  new revision. It also changes when the address does, or when a domain is switched
  on or off.
- The path of a route is shown when it is plain. `path-not-shown` says that one
  was left out.
- Bindings of types that `config.ts` does not know, such as mTLS certificates and
  dispatch namespaces, are not expected. If present, they are counted by type.
- The parser reads the part of TOML that Wrangler files use. It refuses dates,
  multi-line strings and other forms instead of guessing.
- `reviewed.v1.json` holds the records that the catalogue asks for. They take
  effect when the pull request is reviewed and merged, and prove nothing before.

## Roll back

Remove `src`, `tests` and `contracts` under `cloudflare/inventory/worker-map/`
and this file. Nothing in `src/core` or the CLI uses them.
