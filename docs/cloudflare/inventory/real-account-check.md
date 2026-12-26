# Check the reading calls on a real account

No call of this connector has met a real Cloudflare account. This is what a person has to do before anybody may call one
`provider-verified`. An agent must not do it. Everything here reads, and nothing is changed.

## Before

1. The account owner approves the check in writing, with the account, the zone, the day and the person.
2. Use an account that holds no customer data. If there is none, stop here and ask.
3. Make an account token that ends the same day, with one reading group for each row below. Give it no write group.
4. Keep the token out of the repository, issues, chats and shell history. Delete it at the end.

## What to check

For each row, send the call by hand and compare the answer with the dashboard. Write down the status, whether the group was enough,
and whether the answer had the documented form. Never copy names, ids or contents.

| Issue | Calls | Question |
| --- | --- | --- |
| #85 | `GET /accounts/{account_id}`, `/zones?account.id=`, `A/workers/scripts` | Is `total_count` the number of items? Does the Worker list come whole without pages, also with more than 100? |
| #86 | `W/settings`, `/versions`, `/deployments`, `/schedules`, `/subdomain`, `A/workers/domains`, `Z/workers/routes` | Is `Workers Metadata Read-Only` enough, or is `Workers Scripts Read` needed? |
| #86 | `A/builds/workers/{tag}/builds`, `A/pages/projects/{name}` | Does a build name its version? Is `services` there when a project has none? |
| #87 | `A/d1/database`, `A/r2/buckets`, `A/storage/kv/namespaces`, `A/queues`, `…/consumers`, `A/workers/durable_objects/namespaces` | Is the metadata group enough? Is `dead_letter_queue` empty when there is none? |
| #87 | `A/r2/buckets/{name}/domains/managed`, `…/custom` | Is `Workers R2 Storage Read` enough? The API description names no group |
| #88 | The six calls of `capability.inspect` | Which status comes without the paid service? |
| #90 | `Z/dns_records`, `Z/settings/ssl`, `Z/settings/min_tls_version`, `Z/rulesets`, `A/access/apps`, `Z/api_gateway/operations`, `A/gateway/rules` | Is the order of rules in the answer the order in which they run? Which status comes without API Shield? |
| #91 | The 15 queries under `POST /graphql` | Do the datasets and dimensions exist? In which unit is CPU time? How late are the newest rows? |
| #91 | `A/queues/{queue_id}/metrics` | Are backlog, bytes and the oldest message there? |
| #92 | `A/workers/observability/telemetry/query` | Only if the security owner has approved it: is `Workers Observability Read` enough? `logs.query` stays disabled until then |
| #93 | `A/billing/history` and the usage calls | Only with the approval of the person who pays: which fields and which currency come back? |

`W` is `A/workers/scripts/{script_name}`, `A` is `/accounts/{account_id}` and `Z` is `/zones/{zone_id}`.

## After

- Record the date, the role of the person, the call, the status, the group and yes or no. Nothing else.
- For a call that answered as documented, add the operation to `VERIFIED` in
  `tests/cloudflare/inventory/capabilities/matrix.test.ts`, with a link to the record, and write the matrix again.
- For any difference, open an issue. Do not widen a permission to make a call pass.
- Another person reviews the record.
