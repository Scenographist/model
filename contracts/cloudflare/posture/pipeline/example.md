# Posture of aurora, preview

Settings differ from the baseline. Read from 2026-01-02T06:00:00.000Z to 2026-01-02T06:00:00.000Z.

Open: rule-without-evidence-dependency-advisory, worker-address-not-in-baseline.

## Findings

| Rule | Resource | Class | Severity | Confidence | What | Seen | Source |
| --- | --- | --- | --- | --- | --- | --- | --- |
| access-coverage v3 | admin | deviation | critical | high | bypass-for-everyone, policies-89eb1a0cda25 | 2026-01-02T06:00:00.000Z | controls.inspect/access |
| storage-exposure v2 | assets (r2.dev) | deviation | critical | high | public-address-not-approved | 2026-01-02T06:00:00.000Z | state.inspect/publicAccess |
| tls-mode v1 | site | deviation | critical | high | mode-flexible | 2026-01-02T06:00:00.000Z | controls.inspect/tls |
| storage-exposure v2 | assets (custom-domains) | deviation | high | high | domain-outside-scope, domains-62b8349c9323, outside-1 | 2026-01-02T06:00:00.000Z | state.inspect/publicAccess |
| tls-minimum v1 | site | deviation | high | high | minimum-1-0 | 2026-01-02T06:00:00.000Z | controls.inspect/tls |
| waf-phase v3 | site (http_ratelimit) | deviation | high | medium | no-active-rule | 2026-01-02T06:00:00.000Z | controls.inspect/waf |
| worker-exposure v1 | api (workers.dev) | deviation | high | medium | public-address-not-approved | 2026-01-02T06:00:00.000Z | worker.inspect/exposure |
| binding-drift v3 | api (type plain_text) | deviation | medium | high | binding-undeclared, count-1 | 2026-01-02T06:00:00.000Z | worker.inspect/settings |
| binding-drift v3 | api (type secret_text) | deviation | medium | high | binding-undeclared, count-1 | 2026-01-02T06:00:00.000Z | worker.inspect/settings |

## What to do

- **access-coverage**: Plan the approved policy. If the application is missing, a person has to create it in the dashboard. Then check: Run controls.inspect with the view access again, capture, assess with the same baseline, and compare. Not shown: Policies show kinds of condition, not values. A group or login method that admits anyone passes. Whether the origin can be reached without Access is not checked.
- **storage-exposure**: Ask the owner whether the bucket is meant to be public. If not, a person switches off the address in the dashboard. If so, have the baseline reviewed. Then check: Run state.inspect with the view publicAccess again, capture, assess with the same baseline, and compare. Not shown: No object was requested, and what the bucket holds was not looked at. A Worker can give out objects of a closed bucket. That is not checked. Access or firewall rules on a custom domain are not read here. A custom domain can be enabled while its certificate is still pending, and then it does not answer yet. Whether an assigned zone still belongs to the account is known only after inventory.list has read the zones.
- **tls-mode**: Plan the approved mode. First check that the origin has a certificate that this mode accepts. Then check: Run controls.inspect with the view tls again, capture, assess with the same baseline, and compare. Not shown: The setting was read. No connection was tried, and the certificate of the origin was not looked at. Rules that change the mode for some requests are not read.
- **tls-minimum**: Plan the approved lowest version. First check which clients still use an older one. Then check: Run controls.inspect with the view tls again, capture, assess with the same baseline, and compare. Not shown: The setting was read. No connection was tried. A setting for a single hostname can differ and is not read.
- **waf-phase**: Plan the missing rule, or a change of the rule that skips it. If the phase has no ruleset, a person has to create it in the dashboard. Then check: Run controls.inspect with the view waf again, capture, assess with the same baseline, and compare. Not shown: Firewall rules of the account are not read. Whether a rule stops a given request was not tried.
- **worker-exposure**: Set workers_dev and preview_urls to false in the Wrangler file, review it and deploy. A change in the dashboard alone is undone by the next deployment. Then check: Run worker.inspect with the view exposure again, capture, assess with the same baseline, and compare. Not shown: An Access policy can protect such an address, and it is not read here. The address was not called. A custom domain of the Worker in a zone that is not assigned is not reported.
- **binding-drift**: Deploy the reviewed configuration again, or review the change. Plan it as settings of the Worker. Then check: Run worker.inspect with the view settings again, capture, assess with the same baseline, and compare. Not shown: Names of undeclared secrets and variables are hidden, and they are counted only. The settings are those of the latest version. Older versions with traffic are not compared.

## Rules

| Rule | Passed | Deviations | Missing | Accepted |
| --- | --- | --- | --- | --- |
| tls-mode | 0 | 1 | 0 | 0 |
| tls-minimum | 0 | 1 | 0 | 0 |
| dns-exposure | 1 | 0 | 0 | 0 |
| waf-phase | 0 | 1 | 0 | 0 |
| access-coverage | 0 | 1 | 0 | 0 |
| api-inventory | 1 | 0 | 0 | 0 |
| grant-excess | 92 | 0 | 0 | 0 |
| binding-drift | 5 | 2 | 0 | 0 |
| dependency-advisory | 0 | 0 | 0 | 0 |
| worker-exposure | 1 | 1 | 0 | 0 |
| storage-exposure | 0 | 2 | 0 | 0 |

## Exceptions

None were given.

## Readings that are not whole

None.

## Reported by the readings

No rule judges these. A public address can be an approved one.

| Tool | Variant | Resource | What |
| --- | --- | --- | --- |
| worker.inspect | exposure | api | public-address |
| state.inspect | consumers | jobs-dlq | no-consumer, no-producer |
| state.inspect | publicAccess | assets | public-address |

## Capabilities

| Tool | Variant | About | State | Why |
| --- | --- | --- | --- | --- |
| inventory.list | account | project | answered |  |
| inventory.list | d1 | project | answered |  |
| inventory.list | durable-object | project | answered |  |
| inventory.list | kv | project | answered |  |
| inventory.list | pages-project | project | answered |  |
| inventory.list | queue | project | answered |  |
| inventory.list | r2 | project | answered |  |
| inventory.list | worker | project | answered |  |
| inventory.list | zone | project | answered |  |
| worker.inspect | settings | worker | answered |  |
| worker.inspect | exposure | worker | answered |  |
| worker.inspect | routes | worker | answered |  |
| worker.inspect | versions | worker | answered |  |
| worker.inspect | deployments | worker | answered |  |
| worker.inspect | pages | pages-project | answered |  |
| state.inspect | metadata | d1 | answered |  |
| state.inspect | metadata | r2 | answered |  |
| state.inspect | metadata | kv | answered |  |
| state.inspect | metadata | queue | answered |  |
| state.inspect | metadata | durable-object | answered |  |
| state.inspect | consumers | queue | answered |  |
| state.inspect | migrations | d1 | answered |  |
| state.inspect | publicAccess | r2 | answered |  |
| controls.inspect | dns | zone | answered |  |
| controls.inspect | tls | zone | answered |  |
| controls.inspect | waf | zone | answered |  |
| controls.inspect | apiShield | zone | answered |  |
| controls.inspect | access | account | answered |  |
| metrics.query | requests | worker | answered |  |
| metrics.query | errors | worker | answered |  |
| metrics.query | error-rate | worker | answered |  |
| metrics.query | http-status | zone | answered |  |
| metrics.query | security-events | zone | answered |  |
| metrics.query | queue-backlog | queue | answered |  |
| logs.query | default | project | disabled | disabled |
| health.inspect | default | project | not-asked | needs-its-own-request |
| usage.inspect | default | project | not-offered | not-in-catalogue |

## Relationships

| Kind | State | Count |
| --- | --- | --- |
| routesTo | undeclared | 2 |
| binds | matched | 4 |
| produces | matched | 1 |
| consumes | matched | 1 |
| deploys | undeclared | 1 |
| dependsOn | matched | 2 |

None.

## Measurements

| Series | Resource | State | Value | Unit | Whole |
| --- | --- | --- | --- | --- | --- |
| requests | api | measured | 240 | requests | yes |
| errors | api | measured | 0 | errors | yes |
| error-rate | api | measured | 0 | errors-per-request | yes |
| http-status | site | measured | 240 | requests | yes |
| security-events | site | no-rows |  | events | yes |
| queue-backlog | jobs | measured | 0 | messages | yes |
| queue-backlog | jobs-dlq | measured | 0 | messages | yes |

## Limits

- A finding shows that a setting differs from the baseline. It does not show that anyone can use the gap.
- Resources that are not assigned to this project are not looked for and not counted.
- Nothing was probed. No address, page, object or row was requested.
- A proposal is not a plan and not an approval. It names no value.
