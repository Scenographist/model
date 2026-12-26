# DNS, routes, TLS, WAF, Access, Worker settings and secrets

Changes one thing at the network edge, from a plan that a person reviewed and
approved. Issue #98, on top of the [change planner](planner.md).

Everything here was run against a simulated Cloudflare. There is no live
transport, no secret value ever passes through, and nothing was ever sent to
Cloudflare.

## What can be done

Every change is class **H** in every environment: one person, one plan, one use.

| Operation | Call | Exact permission | What can go wrong |
| --- | --- | --- | --- |
| `edge.configure/dns-create` | `POST Z/dns_records` | DNS Write | Collides with another record, or moves traffic of a name |
| `edge.configure/dns-edit` | `PATCH Z/dns_records/{id}` | DNS Write | Exposes the origin, bypasses routes, old answers stay for a while |
| `edge.configure/route-edit` | `PUT Z/workers/routes/{id}` | Workers Routes Write | Takes requests from another route |
| `edge.configure/tls-setting` | `PATCH Z/settings/{id}` | Zone Settings Write | Weakens the whole zone, or shuts old clients out |
| `edge.configure/waf-create`, `waf-edit` | `POST`, `PATCH Z/rulesets/{id}/rules[/{id}]` | Zone WAF Write | Blocks real users, or opens a hole |
| `edge.configure/access-policy` | `PUT A/access/policies/{id}` | Access: Apps and Policies Write | Locks administrators out, or lets others in |
| `edge.configure/worker-settings` | `PATCH W/settings` | Workers Scripts Write | Makes a new version that serves at once |
| `edge.configure/worker-secret` | `PUT W/secrets` | Workers Scripts Write | The same |

`A` is the account, `Z` the zone and `W` the Worker. The exact bodies are in
[`recipes.json`](../../../contracts/cloudflare/changes/edge-changes/recipes.json).

**Only a packet for a person:** a new route. **No recipe at all:** deleting
anything, another name for a record, a route on another host, a new WAF
exception (`skip`), which apps use a policy, account-wide settings, and new
secret, setting or Durable Object bindings.

## How a change goes

1. `planEdge` makes the plan and a review. The review has both states, what the
   change does around it, the permission and its zone, how long old answers can
   last, and what taking it back would need. Anything that no approval may allow
   is refused here.
2. A person reads the review and stores a confirmation that names every effect
   code in it. The same person approves the plan.
3. `edgeConfigure` checks all of that without a call to Cloudflare. Then it
   reserves the plan, reads the target and everything around it again, and makes
   one write.
4. It reads the target back. For DNS it also asks what resolvers answer.

## Permission evidence

The credential must have exactly the permission in the table, for exactly this
zone or account (`SCOPE_ABSENT`). A second right to write anything is refused as
well (`SCOPE_TOO_WIDE`). Read permissions may be there. The review shows the
permission and the handle of its zone or account.

## Effects

A **stop** cannot be approved. A **review** effect has to be confirmed by name.

| Change | Stops | Effects to confirm |
| --- | --- | --- |
| DNS | `NAME_OUTSIDE_ZONE`, `DELEGATED`, `CNAME_CONFLICT`, `MIXED_PROXY`, `DUPLICATE_RECORD` | `TRAFFIC_MOVES`, `STOPS_ANSWERING`, `LOSES_PROXY`, `TTL_RAISED`, `SHARES_NAME`, `SHARED_DOMAIN`, `APEX_ALIAS`, `ORIGIN_EXPOSED`, `NOW_PROXIED`, `ROUTES_BYPASSED`, `HIDES_WILDCARD`, `WILDCARD`, `TYPE_CHANGED`, `DNS_ANSWER` |
| Route | `ROUTE_DUPLICATE`, `ROUTES_UNREADABLE`, `WORKER_UNKNOWN`, `WORKER_OF_OTHER_ENVIRONMENT`, `UNOWNED_ROUTE`, `NEW_DOMAIN` | `SERVES_AT_ONCE`, `TAKES_REQUESTS`, `TAKES_FROM_ORIGIN`, `PARTLY_SHADOWED`, `OTHER_WORKER`, `WORKER_SWITCHED_OFF`, `OLD_PATTERN_FALLS_TO` |
| TLS | `UNENCRYPTED_ORIGIN`, `NO_TLS_LEFT`, `SETTINGS_UNREADABLE` | `WHOLE_ZONE`, `PROTECTION_WEAKER`, `OLD_CLIENTS_REFUSED`, `ORIGIN_CERTIFICATE_REQUIRED`, `ORIGIN_HTTPS_REQUIRED` |
| WAF | `RULESET_UNREADABLE`, `SAMPLES_MISSING`, `POSITION_BEYOND_END`, `BLOCKS_NEEDED_TRAFFIC` | `PROTECTION_WEAKER`, `OTHER_REQUESTS`, `ORDER_CHANGED`, `RULE_SWITCHED_OFF`, `FILTERS_REQUESTS` |
| Access | `POLICIES_UNREADABLE`, `UNOWNED_APP`, `VISITORS_MISSING`, `SELECTOR_MISFIT`, `LAST_ADMIN`, `ADMIN_OPEN_TO_ALL` | `ACCESS_BROADENED`, `LOSES_ACCESS`, `SHARED_POLICY`, `SESSION_LONGER`, `ACCESS_RULE` |
| Worker | `SPLIT_TRAFFIC`, `STAGED_VERSION`, `BINDING_RENAMED`, `LOGGING_UNREADABLE`, `SECRET_UNAVAILABLE` | `SERVES_AT_ONCE`, `BINDING_REMOVED`, `DATA_LEFT_BEHIND`, `CALLS_ANOTHER_WORKER`, `OLDER_RUNTIME`, `NEWER_RUNTIME`, `RUNTIME_FLAGS_CHANGED`, `LOGS_SWITCHED_OFF`, `OTHER_SECRET`, `OLDER_SECRET` |

WAF and Access changes are tried out on made-up requests and visitors that the
inventory supplies: ones that must get through and ones that must not. They show
only what those examples cover, so a weaker action or a rule that could admit
someone new is named even when no example shows it.

If anything around the target changes between review and write, the change stops
with `IMPACT_CHANGED` or the new stop code. The review holds a digest of
everything that was looked at, so this includes changes that give the same codes. While one change in a zone, a Worker
or the Access policies has no known outcome, others there stop with
`NEIGHBOUR_OPEN`.

## Example: a change that succeeds

```ts
const { plan, review } = await planEdge({ action: 'update', kind: 'dns.record', targetRef, desiredRef, snapshotRef, ownerRef }, ctx);
// review.findings: [{ code: 'SHARED_DOMAIN', level: 'review', refs: [...] }], review.lagSeconds: 300
// a person confirms SHARED_DOMAIN and approves, which gives grantRef
const input = { v: 1, requestId, target: targetRef, change: 'dns-edit', planRef: plan.ref, grantRef };
await edgeConfigure(input, ctx); // status: pending, warnings: ['dns-propagating']. One PATCH was sent.
await edgeConfigure(input, ctx); // later: status ok. The same call only looks.
```

## Example: a refusal

```ts
// The only policy of the administrators' app would admit a service instead.
await planEdge({ action: 'update', kind: 'access.policy', targetRef, desiredRef, snapshotRef, ownerRef }, ctx);
// Refusal LAST_ADMIN: ref_app-lab-admin-00001. There is no plan, and nothing was sent.
```

## Secrets

A plan holds the handle of a stored secret and a version number. The value is not
read, shown or sent: the call carries the handle, and the credential broker of #90
would have to swap it for the value outside this process. That form is ours, not
Cloudflare's, so **this operation cannot run against Cloudflare before #90 exists**.
Cloudflare never says which value a secret has, so the result says
`ACCEPTED_NOT_VERIFIABLE` and the receipt has no observed state. If the answer to an update is
lost, the state stays unknown until a person settles it: set the secret
again in the dashboard, record the version, and close the entry.

Unchanged bindings are sent as `inherit`, so other secrets and settings are never
read or sent either.

## Review and rollback for each change

Nothing is taken back by itself. `compensation` gives the earlier state for a new
plan, with a new review and approval. It refuses while the outcome is open, and
when the same target was changed again after that plan (`NEWER_CHANGE`). When the
earlier state would itself be refused, such as an unencrypted origin, the review
says `person` from the start.

| Change | Look at before approving | To take it back |
| --- | --- | --- |
| DNS create | The name is free and belongs to this zone | A person removes the record |
| DNS edit | The old target keeps serving for `lagSeconds` | New plan. Keep the old target running until the new TTL has run out |
| Route | Whose requests move, and where the old path goes now | New plan |
| TLS | Which clients still use old versions | New plan. It affects the whole zone at once |
| WAF create | Position and the tried-out requests | A person removes or disables the rule |
| WAF edit | The same, and `ORDER_CHANGED` | New plan |
| Access | Who loses and who gains access. Keep a second way in | New plan, if someone can still enter |
| Worker settings | The version that will serve | New plan. The old resources must still exist. A person, when a secret, setting or Durable Object binding went away |
| Secret | The old version is kept, and its value is still valid at its service | New plan with the old version |

## Outcomes of a DNS change

The same call can be repeated for as long as needed, also after the plan expired.
It never sends anything again.

| Result | Meaning | Next |
| --- | --- | --- |
| `pending`, `dns-propagating` | Cloudflare has it. Old answers are still normal | Call again |
| `ok` | Every probe gives the new answer | Nothing |
| `unknown`, `dns-overdue` | Old answers after `lagSeconds` plus a minute, counted from when the change was first found, or no probe answers | A person looks at the zone |
| `unknown`, `dns-conflict` | Some probe gives a third answer | A person looks. Do not change it again |

## What stops each variant

[`refusals.test.ts`](../../../tests/cloudflare/changes/hosted/refusals.test.ts) runs the
variants under the real policy engine, approval and ledger, against a simulated
Cloudflare. In every case no write leaves.

| Case | When it is planned | After the approval |
| --- | --- | --- |
| Another zone, ruleset or Worker | `WRONG_PARENT` for a creation, `REPLACEMENT_REFUSED` for an edit | `STATE_CHANGED` or `STATE_UNAVAILABLE` |
| A dependency of somebody else | `DELEGATED`, `WORKER_OF_OTHER_ENVIRONMENT`, `OWNER_CONFLICT`, `DEPENDENCY_ENVIRONMENT`, `SECRET_UNAVAILABLE` | The same, or `DEPENDENCY_MISSING` |
| A stale plan | - | `STATE_CHANGED` and others, `NOT_CONFIRMED` when its time is over |
| An absent or wider scope | `SCOPE_ABSENT` | `SCOPE_ABSENT`, `SCOPE_TOO_WIDE`, `NOT_SENT` without a verified grant |
| A used approval | - | `DUPLICATE`, or refused for another plan |

`access-policy` has these cases only with the planner alone. The policy engine lends
no credential for its reads, which are of class S, so under the real engine there
is not even a plan (`NO_CREDENTIAL`).

## Limits

- Plain settings are shown as salted handles. `settingSalt` has to stay private,
  because a short setting could be guessed by anyone who has it.
- Prerequisites #86 and #90 are interfaces here. The names of the read operations
  are proposals, and all stores are in memory.
- Route patterns, WAF expressions and Access rules cover the forms that the
  planner knows. Any other form makes the resource unreadable, so it is not changed.
- **Custom Domains are not read.** They bind a Worker to a whole host outside the
  list of routes. Look at them by hand before a DNS or route change.
- A neighbouring route with `http://` or `https://` in its pattern stops a route
  change. Cloudflare does not say which of the two would win.
- `PATCH W/settings` is a multipart request at Cloudflare. The body here is its
  JSON part.
- The lock on neighbours covers changes that go through this package. Releases of
  #96 and people in the dashboard are not covered, and Cloudflare has no
  conditional write. The time between the last look and the write stays open.
- Resolvers can keep an old answer longer than its TTL.

## Check it

```bash
npm test -- tests/cloudflare/changes/edge-changes/*.test.ts tests/cloudflare/changes/hosted/refusals.test.ts
```

After changing a contract, run
`node bin/run.mjs src/cloudflare/changes/edge-changes/emit-contracts.ts`.
