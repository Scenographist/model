# Cloudflare operations

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

Everything here runs on made-up data. No operation can reach a real account, and permission names are candidates that nobody has confirmed with the provider.

There are 165 operations. Each has a section on one of the pages in `operations/`. The files ending in `.json` next to them hold the full fields and schemas, and `manifest.v1.json` lists the files in that folder. Catalogue `22bd951d8981d8fd0f7917f6b3c3724d48a671af3ef9a8c8effd45ba72ea6cf0`.

How to read it:

| Word | Meaning |
| --- | --- |
| Offline | Works with made-up data. There is no live operation |
| Risk `L`, `R`, `S` | Local, read, sensitive read |
| Risk `D`, `H`, `X` | Development write, needs a person, destructive |
| `local-digest` | The same input gives the same answer. Nothing is sent |
| `safe-read` | May be repeated |
| `single-use-ledger` | Runs once for one approval, and is never repeated blindly |
| Candidate permission | A name that is thought to be right. Nobody has confirmed it with the provider |
| reference | `ref_` and 16 to 64 letters, digits, `_` or `-`. Made by the broker. It is not a provider identifier |
| cursor | `cur_` and the same characters. Comes from `next` of the answer before |
| request id | A UUID in lower case, made by the caller |
| UTC time | For example `2026-01-01T00:00:00.000Z`, always with milliseconds |
| digest | SHA-256, 64 characters of lower-case hexadecimal |
| alias | A short name of letters, digits, spaces, `.`, `_` or `-`, at most 63 characters |
| short word | Lower-case letters, digits and `-`, at most 48 characters |
| revision | Letters, digits, `.`, `_`, `:` or `-`, at most 64 characters |

## Tools by family

### Discovery

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `identity.inspect` | offline | Show the project profile, the health of its credentials and what they may do. | [75](https://github.com/Scenographist/model/issues/75) |
| `inventory.list` | offline | List what this project may see. | [85](https://github.com/Scenographist/model/issues/85) |
| `inventory.get` | offline | Show one resource and its relations. | [85](https://github.com/Scenographist/model/issues/85) |
| `inventory.search` | offline | Find resources by exact fields. | [85](https://github.com/Scenographist/model/issues/85) |
| `capability.inspect` | offline | Say which optional services are in use. | [88](https://github.com/Scenographist/model/issues/88) |

### Workers and Pages

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `worker.inspect` | offline | Show versions, bindings, routes and builds. | [86](https://github.com/Scenographist/model/issues/86) |
| `worker.build` | offline | Build an approved plan in an isolated project. | [96](https://github.com/Scenographist/model/issues/96) |
| `worker.deploy` | offline | Deploy an approved version to development. | [96](https://github.com/Scenographist/model/issues/96) |
| `worker.rollback` | offline | Return to an earlier compatible version. | [99](https://github.com/Scenographist/model/issues/99) |
| `release.promote` | offline | Promote a paired release with human approval. | [99](https://github.com/Scenographist/model/issues/99) |

### Storage and queues

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `state.inspect` | offline | Show schemas, metadata and consumers, never the data. | [87](https://github.com/Scenographist/model/issues/87) |
| `state.create` | offline | Create a store from an approved plan. | [97](https://github.com/Scenographist/model/issues/97) |
| `state.configure` | offline | Change the settings of a store from an approved plan. | [97](https://github.com/Scenographist/model/issues/97) |

### Security

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `controls.inspect` | offline | Collect DNS, TLS, WAF and Access settings. | [90](https://github.com/Scenographist/model/issues/90) |
| `posture.assess` | offline | Compare a snapshot with a baseline. | [95](https://github.com/Scenographist/model/issues/95) |
| `posture.compare` | offline | Say what changed between two snapshots. | [95](https://github.com/Scenographist/model/issues/95) |
| `edge.configure` | offline | Change edge settings with human approval. | [98](https://github.com/Scenographist/model/issues/98) |

### Monitoring and cost

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `metrics.query` | offline | Read bounded aggregates. | [91](https://github.com/Scenographist/model/issues/91) |
| `logs.query` | **not available** | Read redacted log events. Its grant can also write, so it stays disabled. | [92](https://github.com/Scenographist/model/issues/92) |
| `health.inspect` | offline | Relate signals to a release. | [92](https://github.com/Scenographist/model/issues/92) |
| `usage.inspect` | offline | Show usage and estimated cost. | [93](https://github.com/Scenographist/model/issues/93) |
| `incident.investigate` | planned, not available | Build a timeline with evidence for and against. | [107](https://github.com/Scenographist/model/issues/107) |
| `shadow.decide` | planned, not available | Suggest a response to an incident without acting on it. | [108](https://github.com/Scenographist/model/issues/108) |

### Changes and jobs

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `change.plan` | offline | Turn an intent into a plan, without any call. | [89](https://github.com/Scenographist/model/issues/89) |
| `change.validate` | offline | Check that a plan still holds. | [89](https://github.com/Scenographist/model/issues/89) |
| `job.get` | offline | Show the state of a job. | [100](https://github.com/Scenographist/model/issues/100) |
| `job.cancel` | offline | Cancel a job that was not sent. | [100](https://github.com/Scenographist/model/issues/100) |
| `remediation.plan` | planned, not available | Propose a repair for a person to review. | [107](https://github.com/Scenographist/model/issues/107) |

### Internal

Other operations use these. A caller cannot: `capability.read-container`, `capability.read-gateways`, `capability.read-models`, `capability.read-vectorize`, `capability.read-workflow-versions`, `capability.read-workflows`, `controls.read-access-apps`, `controls.read-access-policies`, `controls.read-api-operations`, `controls.read-dns`, `controls.read-gateway-rules`, `controls.read-min-tls-version`, `controls.read-ruleset`, `controls.read-rulesets`, `controls.read-ssl`, `inventory.read-account`, `inventory.read-d1`, `inventory.read-durable-object`, `inventory.read-kv`, `inventory.read-pages-project`, `inventory.read-queue`, `inventory.read-r2`, `inventory.read-worker`, `inventory.read-zone`, `inventory.zone`, `metrics.read-http-status-hour`, `metrics.read-http-status-limits`, `metrics.read-http-status-minute`, `metrics.read-queue`, `metrics.read-security-actions-hour`, `metrics.read-security-actions-limits`, `metrics.read-security-actions-minute`, `metrics.read-worker-cpu-hour`, `metrics.read-worker-cpu-limits`, `metrics.read-worker-cpu-minute`, `metrics.read-worker-outcomes-hour`, `metrics.read-worker-outcomes-limits`, `metrics.read-worker-outcomes-minute`, `metrics.read-worker-requests-hour`, `metrics.read-worker-requests-limits`, `metrics.read-worker-requests-minute`, `state.query-d1-migration-table`, `state.query-d1-migrations`, `state.query-d1-schema`, `state.read-bucket-development-url`, `state.read-bucket-domains`, `state.read-consumers`, `state.read-keys`, `state.read-objects`, `worker.read-builds`, `worker.read-deployments`, `worker.read-domains`, `worker.read-pages-deployments`, `worker.read-pages-project`, `worker.read-queue-names`, `worker.read-routes`, `worker.read-schedules`, `worker.read-settings`, `worker.read-source`, `worker.read-subdomain`, `worker.read-version-builds`, `worker.read-versions`.

## All operations

| Operation | Status | Effect | Risk | Approval |
| --- | --- | --- | --- | --- |
| [`capability.inspect/aiGateway`](operations/capability.md#capabilityinspectaigateway) | offline | `read` | `R` `R` `R` | `none` |
| [`capability.inspect/containers`](operations/capability.md#capabilityinspectcontainers) | offline | `read` | `R` `R` `R` | `none` |
| [`capability.inspect/vectorize`](operations/capability.md#capabilityinspectvectorize) | offline | `read` | `R` `R` `R` | `none` |
| [`capability.inspect/workersAI`](operations/capability.md#capabilityinspectworkersai) | offline | `read` | `R` `R` `R` | `none` |
| [`capability.inspect/workflows`](operations/capability.md#capabilityinspectworkflows) | offline | `read` | `R` `R` `R` | `none` |
| [`capability.read-container/default`](operations/capability.md#capabilityread-containerdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`capability.read-gateways/default`](operations/capability.md#capabilityread-gatewaysdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`capability.read-models/default`](operations/capability.md#capabilityread-modelsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`capability.read-vectorize/default`](operations/capability.md#capabilityread-vectorizedefault) | internal | `read` | `R` `R` `R` | `none` |
| [`capability.read-workflow-versions/default`](operations/capability.md#capabilityread-workflow-versionsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`capability.read-workflows/default`](operations/capability.md#capabilityread-workflowsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`change.plan/configure`](operations/change.md#changeplanconfigure) | proposal only | `none` | `L` `L` `L` | `none` |
| [`change.plan/create`](operations/change.md#changeplancreate) | proposal only | `none` | `L` `L` `L` | `none` |
| [`change.plan/delete`](operations/change.md#changeplandelete) | proposal only | `none` | `L` `L` `L` | `none` |
| [`change.plan/deploy`](operations/change.md#changeplandeploy) | proposal only | `none` | `L` `L` `L` | `none` |
| [`change.plan/rollback`](operations/change.md#changeplanrollback) | proposal only | `none` | `L` `L` `L` | `none` |
| [`change.plan/update`](operations/change.md#changeplanupdate) | proposal only | `none` | `L` `L` `L` | `none` |
| [`change.validate/configure`](operations/change.md#changevalidateconfigure) | proposal only | `none` | `L` `L` `L` | `none` |
| [`change.validate/create`](operations/change.md#changevalidatecreate) | proposal only | `none` | `L` `L` `L` | `none` |
| [`change.validate/delete`](operations/change.md#changevalidatedelete) | proposal only | `none` | `L` `L` `L` | `none` |
| [`change.validate/deploy`](operations/change.md#changevalidatedeploy) | proposal only | `none` | `L` `L` `L` | `none` |
| [`change.validate/rollback`](operations/change.md#changevalidaterollback) | proposal only | `none` | `L` `L` `L` | `none` |
| [`change.validate/update`](operations/change.md#changevalidateupdate) | proposal only | `none` | `L` `L` `L` | `none` |
| [`controls.inspect/access`](operations/controls.md#controlsinspectaccess) | offline | `read` | `S` `S` `S` | `sensitive-grant` |
| [`controls.inspect/apiShield`](operations/controls.md#controlsinspectapishield) | offline | `read` | `R` `R` `R` | `none` |
| [`controls.inspect/dns`](operations/controls.md#controlsinspectdns) | offline | `read` | `R` `R` `R` | `none` |
| [`controls.inspect/gateway`](operations/controls.md#controlsinspectgateway) | offline | `read` | `S` `S` `S` | `sensitive-grant` |
| [`controls.inspect/tls`](operations/controls.md#controlsinspecttls) | offline | `read` | `R` `R` `R` | `none` |
| [`controls.inspect/waf`](operations/controls.md#controlsinspectwaf) | offline | `read` | `S` `S` `S` | `sensitive-grant` |
| [`controls.read-access-apps/default`](operations/controls.md#controlsread-access-appsdefault) | internal | `read` | `S` `S` `S` | `sensitive-grant` |
| [`controls.read-access-policies/default`](operations/controls.md#controlsread-access-policiesdefault) | internal | `read` | `S` `S` `S` | `sensitive-grant` |
| [`controls.read-api-operations/default`](operations/controls.md#controlsread-api-operationsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`controls.read-dns/default`](operations/controls.md#controlsread-dnsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`controls.read-gateway-rules/default`](operations/controls.md#controlsread-gateway-rulesdefault) | internal | `read` | `S` `S` `S` | `sensitive-grant` |
| [`controls.read-min-tls-version/default`](operations/controls.md#controlsread-min-tls-versiondefault) | internal | `read` | `R` `R` `R` | `none` |
| [`controls.read-ruleset/default`](operations/controls.md#controlsread-rulesetdefault) | internal | `read` | `S` `S` `S` | `sensitive-grant` |
| [`controls.read-rulesets/default`](operations/controls.md#controlsread-rulesetsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`controls.read-ssl/default`](operations/controls.md#controlsread-ssldefault) | internal | `read` | `R` `R` `R` | `none` |
| [`edge.configure/access-policy`](operations/edge.md#edgeconfigureaccess-policy) | offline | `write` | `H` `H` `H` | `human` |
| [`edge.configure/dns-create`](operations/edge.md#edgeconfiguredns-create) | offline | `write` | `H` `H` `H` | `human` |
| [`edge.configure/dns-edit`](operations/edge.md#edgeconfiguredns-edit) | offline | `write` | `H` `H` `H` | `human` |
| [`edge.configure/route-edit`](operations/edge.md#edgeconfigureroute-edit) | offline | `write` | `H` `H` `H` | `human` |
| [`edge.configure/tls-setting`](operations/edge.md#edgeconfiguretls-setting) | offline | `write` | `H` `H` `H` | `human` |
| [`edge.configure/waf-create`](operations/edge.md#edgeconfigurewaf-create) | offline | `write` | `H` `H` `H` | `human` |
| [`edge.configure/waf-edit`](operations/edge.md#edgeconfigurewaf-edit) | offline | `write` | `H` `H` `H` | `human` |
| [`edge.configure/worker-secret`](operations/edge.md#edgeconfigureworker-secret) | offline | `write` | `H` `H` `H` | `human` |
| [`edge.configure/worker-settings`](operations/edge.md#edgeconfigureworker-settings) | offline | `write` | `H` `H` `H` | `human` |
| [`health.inspect/default`](operations/health.md#healthinspectdefault) | offline | `none` | `R` `R` `R` | `none` |
| [`identity.inspect/permissions`](operations/identity.md#identityinspectpermissions) | offline | `none` | `S` `S` `S` | `sensitive-grant` |
| [`identity.inspect/profile`](operations/identity.md#identityinspectprofile) | offline | `none` | `R` `R` `R` | `none` |
| [`identity.inspect/tokenHealth`](operations/identity.md#identityinspecttokenhealth) | offline | `none` | `S` `S` `S` | `sensitive-grant` |
| [`inventory.get/default`](operations/inventory.md#inventorygetdefault) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.list/account`](operations/inventory.md#inventorylistaccount) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.list/d1`](operations/inventory.md#inventorylistd1) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.list/durable-object`](operations/inventory.md#inventorylistdurable-object) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.list/kv`](operations/inventory.md#inventorylistkv) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.list/pages-project`](operations/inventory.md#inventorylistpages-project) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.list/queue`](operations/inventory.md#inventorylistqueue) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.list/r2`](operations/inventory.md#inventorylistr2) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.list/worker`](operations/inventory.md#inventorylistworker) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.list/zone`](operations/inventory.md#inventorylistzone) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.read-account/default`](operations/inventory.md#inventoryread-accountdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`inventory.read-d1/default`](operations/inventory.md#inventoryread-d1default) | internal | `read` | `R` `R` `R` | `none` |
| [`inventory.read-durable-object/default`](operations/inventory.md#inventoryread-durable-objectdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`inventory.read-kv/default`](operations/inventory.md#inventoryread-kvdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`inventory.read-pages-project/default`](operations/inventory.md#inventoryread-pages-projectdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`inventory.read-queue/default`](operations/inventory.md#inventoryread-queuedefault) | internal | `read` | `R` `R` `R` | `none` |
| [`inventory.read-r2/default`](operations/inventory.md#inventoryread-r2default) | internal | `read` | `R` `R` `R` | `none` |
| [`inventory.read-worker/default`](operations/inventory.md#inventoryread-workerdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`inventory.read-zone/default`](operations/inventory.md#inventoryread-zonedefault) | internal | `read` | `R` `R` `R` | `none` |
| [`inventory.search/account`](operations/inventory.md#inventorysearchaccount) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.search/d1`](operations/inventory.md#inventorysearchd1) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.search/durable-object`](operations/inventory.md#inventorysearchdurable-object) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.search/kv`](operations/inventory.md#inventorysearchkv) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.search/pages-project`](operations/inventory.md#inventorysearchpages-project) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.search/queue`](operations/inventory.md#inventorysearchqueue) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.search/r2`](operations/inventory.md#inventorysearchr2) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.search/worker`](operations/inventory.md#inventorysearchworker) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.search/zone`](operations/inventory.md#inventorysearchzone) | offline | `read` | `R` `R` `R` | `none` |
| [`inventory.zone/default`](operations/inventory.md#inventoryzonedefault) | internal | `read` | `R` `R` `R` | `none` |
| [`job.cancel/default`](operations/job.md#jobcanceldefault) | offline | `write` | `D` `D` `D` | `development-grant` |
| [`job.get/default`](operations/job.md#jobgetdefault) | offline | `read` | `R` `R` `R` | `none` |
| [`logs.query/default`](operations/logs.md#logsquerydefault) | **not available** | `read` | `S` `S` `S` | `sensitive-grant` |
| [`metrics.query/cpu`](operations/metrics.md#metricsquerycpu) | offline | `read` | `R` `R` `R` | `none` |
| [`metrics.query/error-rate`](operations/metrics.md#metricsqueryerror-rate) | offline | `read` | `R` `R` `R` | `none` |
| [`metrics.query/errors`](operations/metrics.md#metricsqueryerrors) | offline | `read` | `R` `R` `R` | `none` |
| [`metrics.query/http-status`](operations/metrics.md#metricsqueryhttp-status) | offline | `read` | `R` `R` `R` | `none` |
| [`metrics.query/outcomes`](operations/metrics.md#metricsqueryoutcomes) | offline | `read` | `R` `R` `R` | `none` |
| [`metrics.query/queue-backlog`](operations/metrics.md#metricsqueryqueue-backlog) | offline | `read` | `R` `R` `R` | `none` |
| [`metrics.query/requests`](operations/metrics.md#metricsqueryrequests) | offline | `read` | `R` `R` `R` | `none` |
| [`metrics.query/security-events`](operations/metrics.md#metricsquerysecurity-events) | offline | `read` | `S` `S` `S` | `sensitive-grant` |
| [`metrics.read-http-status-hour/default`](operations/metrics.md#metricsread-http-status-hourdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`metrics.read-http-status-limits/default`](operations/metrics.md#metricsread-http-status-limitsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`metrics.read-http-status-minute/default`](operations/metrics.md#metricsread-http-status-minutedefault) | internal | `read` | `R` `R` `R` | `none` |
| [`metrics.read-queue/default`](operations/metrics.md#metricsread-queuedefault) | internal | `read` | `R` `R` `R` | `none` |
| [`metrics.read-security-actions-hour/default`](operations/metrics.md#metricsread-security-actions-hourdefault) | internal | `read` | `S` `S` `S` | `sensitive-grant` |
| [`metrics.read-security-actions-limits/default`](operations/metrics.md#metricsread-security-actions-limitsdefault) | internal | `read` | `S` `S` `S` | `sensitive-grant` |
| [`metrics.read-security-actions-minute/default`](operations/metrics.md#metricsread-security-actions-minutedefault) | internal | `read` | `S` `S` `S` | `sensitive-grant` |
| [`metrics.read-worker-cpu-hour/default`](operations/metrics.md#metricsread-worker-cpu-hourdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`metrics.read-worker-cpu-limits/default`](operations/metrics.md#metricsread-worker-cpu-limitsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`metrics.read-worker-cpu-minute/default`](operations/metrics.md#metricsread-worker-cpu-minutedefault) | internal | `read` | `R` `R` `R` | `none` |
| [`metrics.read-worker-outcomes-hour/default`](operations/metrics.md#metricsread-worker-outcomes-hourdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`metrics.read-worker-outcomes-limits/default`](operations/metrics.md#metricsread-worker-outcomes-limitsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`metrics.read-worker-outcomes-minute/default`](operations/metrics.md#metricsread-worker-outcomes-minutedefault) | internal | `read` | `R` `R` `R` | `none` |
| [`metrics.read-worker-requests-hour/default`](operations/metrics.md#metricsread-worker-requests-hourdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`metrics.read-worker-requests-limits/default`](operations/metrics.md#metricsread-worker-requests-limitsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`metrics.read-worker-requests-minute/default`](operations/metrics.md#metricsread-worker-requests-minutedefault) | internal | `read` | `R` `R` `R` | `none` |
| [`posture.assess/default`](operations/posture.md#postureassessdefault) | offline | `none` | `L` `L` `L` | `none` |
| [`posture.compare/default`](operations/posture.md#posturecomparedefault) | offline | `none` | `L` `L` `L` | `none` |
| [`release.promote/pages-rollback`](operations/release.md#releasepromotepages-rollback) | offline | `write` | `H` `H` `H` | `human` |
| [`release.promote/traffic`](operations/release.md#releasepromotetraffic) | offline | `write` | `H` `H` `H` | `human` |
| [`state.configure/d1`](operations/state.md#stateconfigured1) | offline | `write` | `H` `H` `H` | `human` |
| [`state.configure/queue`](operations/state.md#stateconfigurequeue) | offline | `write` | `D` `H` `H` | `development-grant`, `human` |
| [`state.configure/queue-consumer`](operations/state.md#stateconfigurequeue-consumer) | offline | `write` | `H` `H` `H` | `human` |
| [`state.create/d1`](operations/state.md#statecreated1) | offline | `write` | `D` `H` `H` | `development-grant`, `human` |
| [`state.create/kv`](operations/state.md#statecreatekv) | offline | `write` | `D` `H` `H` | `development-grant`, `human` |
| [`state.create/queue`](operations/state.md#statecreatequeue) | offline | `write` | `D` `H` `H` | `development-grant`, `human` |
| [`state.create/queue-consumer`](operations/state.md#statecreatequeue-consumer) | offline | `write` | `D` `H` `H` | `development-grant`, `human` |
| [`state.create/r2`](operations/state.md#statecreater2) | offline | `write` | `D` `H` `H` | `development-grant`, `human` |
| [`state.inspect/consumers`](operations/state.md#stateinspectconsumers) | offline | `read` | `R` `R` `R` | `none` |
| [`state.inspect/keyMetadata`](operations/state.md#stateinspectkeymetadata) | offline | `read` | `S` `S` `S` | `sensitive-grant` |
| [`state.inspect/metadata`](operations/state.md#stateinspectmetadata) | offline | `read` | `R` `R` `R` | `none` |
| [`state.inspect/migrations`](operations/state.md#stateinspectmigrations) | offline | `read` | `S` `S` `S` | `sensitive-grant` |
| [`state.inspect/namespace`](operations/state.md#stateinspectnamespace) | offline | `read` | `R` `R` `R` | `none` |
| [`state.inspect/objectHeaders`](operations/state.md#stateinspectobjectheaders) | offline | `read` | `S` `S` `S` | `sensitive-grant` |
| [`state.inspect/publicAccess`](operations/state.md#stateinspectpublicaccess) | offline | `read` | `R` `R` `R` | `none` |
| [`state.inspect/schema`](operations/state.md#stateinspectschema) | offline | `read` | `S` `S` `S` | `sensitive-grant` |
| [`state.query-d1-migration-table/default`](operations/state.md#statequery-d1-migration-tabledefault) | internal | `read` | `S` `S` `S` | `sensitive-grant` |
| [`state.query-d1-migrations/default`](operations/state.md#statequery-d1-migrationsdefault) | internal | `read` | `S` `S` `S` | `sensitive-grant` |
| [`state.query-d1-schema/default`](operations/state.md#statequery-d1-schemadefault) | internal | `read` | `S` `S` `S` | `sensitive-grant` |
| [`state.read-bucket-development-url/default`](operations/state.md#stateread-bucket-development-urldefault) | internal | `read` | `R` `R` `R` | `none` |
| [`state.read-bucket-domains/default`](operations/state.md#stateread-bucket-domainsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`state.read-consumers/default`](operations/state.md#stateread-consumersdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`state.read-keys/default`](operations/state.md#stateread-keysdefault) | internal | `read` | `S` `S` `S` | `sensitive-grant` |
| [`state.read-objects/default`](operations/state.md#stateread-objectsdefault) | internal | `read` | `S` `S` `S` | `sensitive-grant` |
| [`usage.inspect/anomaly`](operations/usage.md#usageinspectanomaly) | offline | `none` | `S` `S` `S` | `sensitive-grant` |
| [`usage.inspect/estimate`](operations/usage.md#usageinspectestimate) | offline | `none` | `S` `S` `S` | `sensitive-grant` |
| [`usage.inspect/history`](operations/usage.md#usageinspecthistory) | offline | `none` | `S` `S` `S` | `sensitive-grant` |
| [`usage.inspect/usage`](operations/usage.md#usageinspectusage) | offline | `none` | `S` `S` `S` | `sensitive-grant` |
| [`worker.build/trigger`](operations/worker.md#workerbuildtrigger) | offline | `write` | `D` `H` `H` | `development-grant`, `human` |
| [`worker.deploy/traffic`](operations/worker.md#workerdeploytraffic) | offline | `write` | `D` `H` `H` | `development-grant`, `human` |
| [`worker.deploy/version-upload`](operations/worker.md#workerdeployversion-upload) | offline | `write` | `D` `H` `H` | `development-grant`, `human` |
| [`worker.inspect/builds`](operations/worker.md#workerinspectbuilds) | offline | `read` | `R` `R` `R` | `none` |
| [`worker.inspect/deployments`](operations/worker.md#workerinspectdeployments) | offline | `read` | `R` `R` `R` | `none` |
| [`worker.inspect/exposure`](operations/worker.md#workerinspectexposure) | offline | `read` | `R` `R` `R` | `none` |
| [`worker.inspect/pages`](operations/worker.md#workerinspectpages) | offline | `read` | `R` `R` `R` | `none` |
| [`worker.inspect/release`](operations/worker.md#workerinspectrelease) | offline | `read` | `R` `R` `R` | `none` |
| [`worker.inspect/routes`](operations/worker.md#workerinspectroutes) | offline | `read` | `R` `R` `R` | `none` |
| [`worker.inspect/settings`](operations/worker.md#workerinspectsettings) | offline | `read` | `R` `R` `R` | `none` |
| [`worker.inspect/sourceDigest`](operations/worker.md#workerinspectsourcedigest) | offline | `read` | `S` `S` `S` | `sensitive-grant` |
| [`worker.inspect/versions`](operations/worker.md#workerinspectversions) | offline | `read` | `R` `R` `R` | `none` |
| [`worker.read-builds/default`](operations/worker.md#workerread-buildsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`worker.read-deployments/default`](operations/worker.md#workerread-deploymentsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`worker.read-domains/default`](operations/worker.md#workerread-domainsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`worker.read-pages-deployments/default`](operations/worker.md#workerread-pages-deploymentsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`worker.read-pages-project/default`](operations/worker.md#workerread-pages-projectdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`worker.read-queue-names/default`](operations/worker.md#workerread-queue-namesdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`worker.read-routes/default`](operations/worker.md#workerread-routesdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`worker.read-schedules/default`](operations/worker.md#workerread-schedulesdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`worker.read-settings/default`](operations/worker.md#workerread-settingsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`worker.read-source/default`](operations/worker.md#workerread-sourcedefault) | internal | `read` | `S` `S` `S` | `sensitive-grant` |
| [`worker.read-subdomain/default`](operations/worker.md#workerread-subdomaindefault) | internal | `read` | `R` `R` `R` | `none` |
| [`worker.read-version-builds/default`](operations/worker.md#workerread-version-buildsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`worker.read-versions/default`](operations/worker.md#workerread-versionsdefault) | internal | `read` | `R` `R` `R` | `none` |
| [`worker.rollback/default`](operations/worker.md#workerrollbackdefault) | offline | `write` | `H` `H` `H` | `human` |

Risk is for development, preview, production, in this order.

## Approvals

| Word | Needed before the call |
| --- | --- |
| `none` | Nothing more than a session of the project |
| `sensitive-grant` | A signed grant for sensitive reads |
| `development-grant` | A signed approval of the plan, for isolated development only |
| `human` | A signed approval of the exact plan by a person who did not ask for it |
| `human-and-independent` | The same by two different people, with proof that a restore works |

An approval is a signed record of a person or a policy, for one plan, target and session. Text in a request, a name or a provider answer is never one.

## Errors

| Code | Meaning | What to do |
| --- | --- | --- |
| `INVALID` | The request does not fit its schema | Correct the request |
| `DENIED` | Not allowed, or not there. It does not say which | Ask the owner of the project. Do not try other targets |
| `UNAVAILABLE` | Something that is needed cannot be used now | Wait, then ask again |
| `STALE` | The state, plan, cursor or approval is no longer current | Read again and start from there |
| `THROTTLED` | The provider limits the rate, also after the retries | Wait before the next call |
| `TIMEOUT` | No answer to a read in time | Ask again with a smaller question |
| `PROVIDER` | The provider refused or answered something unusable | Look up the audit record. Its details are not in the answer |
| `PARTIAL` | Only a part of the answer could be read | Use what is there, and say that it is not complete |
| `UNKNOWN` | A write was sent and nobody knows if it took effect | Never send it again. Read the target, or ask a person to settle it |

| Status | Codes that it can have |
| --- | --- |
| `ok` | no error |
| `pending` | no error |
| `partial` | `PARTIAL` |
| `denied` | `DENIED`, `STALE`, `INVALID` |
| `unavailable` | `UNAVAILABLE`, `THROTTLED`, `TIMEOUT` |
| `failed` | `PROVIDER` |
| `unknown` | `UNKNOWN` |

## Pages and retries

- A caller asks for at most 100 records with `limit` and goes on with the `next` of the answer as `cursor`. A cursor belongs to one session, operation, target and question, and it expires.
- The broker reads as many provider pages as the operation allows. If it had to stop earlier, the status is `partial`.
- Only a read is tried again, and only as often and after the statuses that its section names. The calls of all tries count against its limit.
- A write is sent once. If its answer is lost, the target is read, and until that is clear the status is `unknown`.
- A request id makes a repeated request the same request. It never makes a second write.

## Proposed only

The planner can describe these calls, and no fragment defines them. A plan that needs one is blocked, and nothing can carry it out.

| Operation | Call | Candidate permission |
| --- | --- | --- |
| `release.promote/pages` | `POST /accounts/{account_id}/pages/projects/{project_name}/deployments` | Pages Write |
| `state.configure/r2` | `PATCH /accounts/{account_id}/r2/buckets/{bucket_name}` | Workers R2 Storage Write |
| `state.delete/d1` | `DELETE /accounts/{account_id}/d1/database/{database_id}` | D1 Write |
| `state.delete/kv` | `DELETE /accounts/{account_id}/storage/kv/namespaces/{namespace_id}` | Workers KV Storage Write |
| `state.delete/queue` | `DELETE /accounts/{account_id}/queues/{queue_id}` | Queues Write |
| `state.delete/r2` | `DELETE /accounts/{account_id}/r2/buckets/{bucket_name}` | Workers R2 Storage Write |

## Words for them

These are not tools and cannot be called.

| You say | You mean | Available |
| --- | --- | --- |
| list zones | `inventory.list/zone` | yes |
| list Workers | `inventory.list/worker` | yes |
| Worker details | `worker.inspect` | yes |
| database schema | `state.inspect` | yes |
| bucket and namespace metadata | `state.inspect` | yes |
| DNS records | `controls.inspect` | yes |
| firewall rules | `controls.inspect` | yes |
| error rate | `metrics.query` | yes |
| tail logs | `logs.query` | no |
| dry run | `change.plan` | yes |
| publish | `release.promote` | yes |

## Not supported

No operation does any of this, and none may be added that does.

| Action | Instead |
| --- | --- |
| Call any API path, or run code against the API | Add one reviewed operation to a fragment. |
| Send SQL, GraphQL, a shell command or a Wrangler flag | Use an operation with a reviewed template. |
| Read rows, KV values, object contents, queue messages or Durable Object state | state.inspect shows schemas and metadata. |
| Show, copy or return a secret or a token | The credential broker holds them. Nothing returns them. |
| Name an account, a zone or a URL in a request | Use a reference that the broker issued. |
| Approve a plan or raise a risk limit | A person approves, outside the tools. |
| Repeat a write whose outcome is unknown | Look at the job, and let reconciliation decide. |
| List what exists outside this project | Each project has its own installation. |
| Buy a plan, a domain or more quota | The account owner does that in the dashboard. |
| Reach a real account from this repository | Nothing here can. Everything runs on made-up data. |
