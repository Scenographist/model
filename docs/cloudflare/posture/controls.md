# Security controls (#90)

`controls.inspect` shows the security controls of one assigned zone or account:
DNS records, TLS settings, firewall phases, Access policies, API Shield
operations and Gateway rules. It only reads configuration. It never probes a
site, looks for other resources or changes anything.

Everything here is offline and synthetic. No part of it has talked to
Cloudflare. The tests use a test double, and the transport (#82) on the simulator
(#74), also behind the real profile, policy and ledger (#75, #83, #84).

## Use it

```ts
import { createInventory, READERS } from '../../inventory/graph/index.ts';
import { createControls } from './index.ts'; // src/cloudflare/posture/controls

const inventory = createInventory({ ...ports, catalog, readers: READERS, declaration, refKey, random });
const controls = createControls({ session: inventory.session });
const result = await controls.call('controls.inspect', { v: 1, requestId, target, view: 'waf' });
const snapshot = controls.snapshots.get(scope, result.data.snapshotRef); // for posture.assess (#95)
```

`target` is the ref of the zone, or of the account for `access` and `gateway`.
A long answer has pages. All pages come from one reading and name one snapshot.

## What each view reads and shows

| View | Risk | Provider calls (all GET) | Shows | Drops |
| --- | --- | --- | --- | --- |
| `dns` | R | `/zones/{zone}/dns_records` | Type, proxied or not, time of change | Names, values, comments, tags |
| `tls` | R | `/zones/{zone}/settings/ssl` and `/min_tls_version` | Both values | Everything else |
| `waf` | S | `/zones/{zone}/rulesets`, then `/rulesets/{id}` for assigned entry points | Phase, order, action, on or off, whether a rule matches everything or nothing, parent policy, what a skip leaves out, whether overrides switch the parent off | Expressions, names, descriptions, single overrides |
| `access` | S | `/accounts/{account}/access/apps`, then `/apps/{id}/policies` for assigned applications | Type, order, decision, kinds of condition | Domains, names, people, groups, countries |
| `apiShield` | R | `/zones/{zone}/api_gateway/operations` | Which assigned operations exist, HTTP method | Hosts and endpoints |
| `gateway` | S | `/accounts/{account}/gateway/rules` | Order, action, on or off, whether it has ended or a schedule, filters, kinds of condition | Expressions and names |

S means that the call needs a sensitive-read grant. The answers of these calls
hold expressions or identities, so reading them is sensitive although none of
that is shown. Without the grant the whole view is refused before its first read,
and so is a later page of a view that was allowed before. In production a person
has to approve such a view, and only a session with the `sensitive-read`
entitlement can ask for that.

One request makes at most 10 calls per list and stops at its deadline (15
seconds unless the request says less) or after the session's read budget. The
rest is then `unknown`. A caller can cancel with the third argument of `call`.
Then nothing more is sent.

### Permission groups

| Group | For |
| --- | --- |
| DNS Read | `dns` |
| Zone Settings Read | `tls` |
| Zone WAF Read | `waf` |
| Access: Apps and Policies Read | `access` |
| Domain API Gateway Read | `apiShield` |
| Zero Trust Read | `gateway` |

These are among the groups that Cloudflare's API description 4.0.0 lists for these
operations. The description does not say whether one group alone is enough, and
no token has been tried.

## Observed, absent, unknown

| State | Meaning |
| --- | --- |
| `observed` | Read, and every fact that matters was readable |
| `absent` | A complete list did not contain it |
| `unknown` | Anything else. `reasons` says why |

Nothing follows from `unknown`: neither that a control protects, nor that it is
missing. `parts` lists every source with `complete`, `partial`, `denied`,
`unavailable` or `not-read`.

| Reason | What it means | How an operator can confirm |
| --- | --- | --- |
| `not-read` on `certificate` | No call shows certificate coverage | Look at Edge Certificates in the dashboard |
| `not-read` on `account-rulesets` | The account can apply rulesets to all its zones, and a zone's list does not show them | Look at the account's WAF page |
| `not-read` on `api-enforcement` | A listed operation is known to API Shield. That says nothing about schema validation or limits | Look at the operation's settings in API Shield |
| `not-read` on `other-gateway-rules` | Rules outside the assignment may run in between | Ask the account's owner for the full order |
| `not-read` on `other-dns-records`, `other-access-apps`, `other-api-operations` | Only assigned things are shown. This stands in every answer, whether or not there are others | Ask the owner of the zone or account |
| `rules-incomplete` | A Gateway rule of this project could not be read, so it may run before the ones shown | Compare with the dashboard |
| `ruleset-not-assigned` | The phase has a ruleset, and it is not assigned to this project | Ask the owner of the shared zone, or have it assigned |
| `parent-policy-not-visible` | A rule runs a ruleset that the list does not show | Open the rule in the dashboard |
| `order-ambiguous` | Two rules have the same precedence, or one has none | Read the order in the dashboard and correct it |
| `precedence-missing` | An Access policy has no precedence, so its place among all others is not known | The same |
| `rule-not-readable`, `policy-not-readable` | A field was missing or had an unexpected form. The item keeps its place | Compare with the dashboard and extend the reader |
| `contradictory-tls-settings` | TLS is off, and a lowest TLS version is set | Decide which of the two is meant |
| `not-found` on `api-operation` | The plan may not include API Shield | Check the plan |
| `policy-denied` | The broker refused the read itself. The provider was not asked | Check the session and the policy (#83) |
| `provider-denied`, `grant-required`, `grant-missing` | The token, or the session, may not look | Check the grants in the project profile (#75) |
| `listing-incomplete`, `throttled`, `timeout` | The list ended early | Ask again |

A firewall rule matches `all` or `none` when its expression is just `true` or
`false`, in brackets or not. An expression with fields is `some`, even if it can
never match. `shared` is `unknown` when the provider does not say `reusable`. A
`require` or `exclude` that is `null` makes a policy `policy-not-readable`; one
that is not sent at all counts as empty. `overrides: changed` means that single rules or categories of the
parent were changed. Which ones is not shown.

`position` counts the assigned Gateway rules, and the Access policies that were
read. For firewall rules it is the real place in the ruleset. When a list of
policies is incomplete, each policy says `policies-incomplete`, since an
earlier one may be missing. Access decides Bypass and Service Auth policies first,
so these come before allow and deny, whatever their precedence says.

## Shared zones

Records, applications, operations and Gateway rules of others are skipped before
their fields are looked at, and leave no trace. There is one exception. A
firewall phase whose ruleset is not assigned is `unknown` with
`ruleset-not-assigned`. "Absent" would be false, and the project is assigned the
zone itself.

## Snapshots

A snapshot is the whole answer, kept in the broker for one hour. It ends when
the assignment, policy revision or credential generation changes.
`contentDigest` stays the same as long as nothing shown has changed, so two
snapshots can be compared without their times.

## Examples

`contracts/cloudflare/posture/controls/examples.json` holds one success for each
view, an API Shield that is not there, a refusal without a sensitive grant and
a refusal for the target of somebody else. `control.v1.schema.json` has the
exact form of every control. A test keeps both equal to the code:

```bash
UPDATE_EXAMPLES=1 npm test -- tests/cloudflare/posture/controls/examples.test.ts
```

## Limits

- No live provider has been used. Field names come from the published SDK 5.2.0.
- The simulator is written from the published description. It shows that these
  views follow it, and not that Cloudflare does.
- The resource graph (#85) does not learn from these reads. `inventory.get`
  still shows a DNS record as never read after `controls.inspect` has seen it.
