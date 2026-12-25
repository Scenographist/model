# Cloudflare operations

Generated from the stand-in fragments of the catalogue only, so an operation of another issue may exist and still be called planned here. Do not edit it: change the fragment and generate it again.

Everything here runs on made-up data. No operation can reach a real account, and permission names are candidates that nobody has confirmed with the provider.

The full schemas and fields are in `index.v1.json` next to this file. Catalogue `0bfbd9fbbd3407e05d73382282618082dce6a95a262ff5567ab6e4d14d26f221`.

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

## Discovery

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `identity.inspect` | planned, not available | Show the project profile, the health of its credentials and what they may do. | [75](https://github.com/Scenographist/model/issues/75) |
| `inventory.list` | offline | List what this project may see. | [85](https://github.com/Scenographist/model/issues/85) |
| `inventory.get` | planned, not available | Show one resource and its relations. | [85](https://github.com/Scenographist/model/issues/85) |
| `inventory.search` | planned, not available | Find resources by exact fields. | [85](https://github.com/Scenographist/model/issues/85) |
| `capability.inspect` | planned, not available | Say which optional services are in use. | [88](https://github.com/Scenographist/model/issues/88) |

### `inventory.list/worker`

List the Workers that this project may see.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `GET /accounts/{account_id}/workers/scripts` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `ref` (`/id`, ref), `revision` (`/etag`, digest). added by the broker: `environment`, `kind`, `nameAlias`, `observedAt`, `relations`, `source` |
| Credential | `account-token` |
| Candidate permissions | Workers Scripts Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `account`, `project` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `workers-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | npm cloudflare&#64;5.2.0 src/resources/workers/scripts/scripts.ts, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"worker"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`environment` optional: `"development"`, `"preview"`, `"production"`; `nameAlias` optional: alias); `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "worker",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-project00000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "environment": "development",
        "kind": "worker",
        "nameAlias": "stage-api",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "ref": "ref_example-worker000000",
        "relations": [],
        "source": "fixture"
      }
    ]
  },
  "evidenceRefs": [
    "ref_example-evidence0000"
  ],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "status": "ok",
  "v": 1,
  "warnings": []
}
```

The same request without the grant. It does not say whether the target exists:

```json
{
  "auditId": "ref_example-audit0000000",
  "error": {
    "code": "DENIED",
    "retryable": false
  },
  "evidenceRefs": [],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "status": "denied",
  "v": 1,
  "warnings": []
}
```

### `inventory.list/zone`

List the zones that this project may see.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `GET /zones` |
| Filled in from | query `account.id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `nameAlias` (`/name`, alias), `ref` (`/id`, ref), `revision` (`/modified_on`, digest). added by the broker: `environment`, `kind`, `observedAt`, `relations`, `source` |
| Credential | `account-token` |
| Candidate permissions | Zone Read on the zone |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `account`, `project` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 50 records at a time, also for a higher `limit`, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `zones-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | npm cloudflare&#64;5.2.0 src/resources/zones/zones.ts, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"zone"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`environment` optional: `"development"`, `"preview"`, `"production"`; `nameAlias` optional: alias); `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "zone",
  "page": {
    "limit": 50
  },
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-project00000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "environment": "development",
        "kind": "zone",
        "nameAlias": "stage.example",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "ref": "ref_example-zone00000000",
        "relations": [],
        "source": "fixture"
      }
    ]
  },
  "evidenceRefs": [
    "ref_example-evidence0000"
  ],
  "next": "cur_example-zones0000000",
  "observedAt": "2026-01-01T00:00:00.000Z",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "status": "ok",
  "v": 1,
  "warnings": []
}
```

The same request without the grant. It does not say whether the target exists:

```json
{
  "auditId": "ref_example-audit0000000",
  "error": {
    "code": "DENIED",
    "retryable": false
  },
  "evidenceRefs": [],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "status": "denied",
  "v": 1,
  "warnings": []
}
```

## Workers and Pages

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `worker.inspect` | offline | Show versions, bindings, routes and builds. | [86](https://github.com/Scenographist/model/issues/86) |
| `worker.build` | planned, not available | Build an approved plan in an isolated project. | [96](https://github.com/Scenographist/model/issues/96) |
| `worker.deploy` | planned, not available | Deploy an approved version to development. | [96](https://github.com/Scenographist/model/issues/96) |
| `worker.rollback` | planned, not available | Return to an earlier compatible version. | [99](https://github.com/Scenographist/model/issues/99) |
| `release.promote` | planned, not available | Promote a paired release with human approval. | [99](https://github.com/Scenographist/model/issues/99) |

### `worker.inspect/settings`

Show the settings of one Worker, with its bindings as references.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `GET /accounts/{account_id}/workers/scripts/{script_name}/settings` |
| Filled in from | path `account_id`: `account.id`, path `script_name`: `target.name` |
| Answers with | one object. from the provider: `compatibilityDate` (`/compatibility_date`, copy), `relations` (`/bindings`, ref). added by the broker: `environment`, `kind`, `nameAlias`, `observedAt`, `ref`, `source` |
| Credential | `account-token` |
| Candidate permissions | Workers Scripts Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 10000 ms, 262144 bytes for one answer. Rate class `workers-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | npm cloudflare&#64;5.2.0 src/resources/workers/scripts/script-and-version-settings.ts, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `view` | yes | `"settings"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "v": 1,
  "view": "settings"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "compatibilityDate": "2026-01-01",
    "environment": "development",
    "kind": "worker",
    "nameAlias": "stage-api",
    "observedAt": "2026-01-01T00:00:00.000Z",
    "ref": "ref_example-worker000000",
    "relations": [
      "ref_example-d10000000000",
      "ref_example-queue0000000"
    ],
    "source": "fixture"
  },
  "evidenceRefs": [
    "ref_example-evidence0000"
  ],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "status": "ok",
  "v": 1,
  "warnings": []
}
```

The same request without the grant. It does not say whether the target exists:

```json
{
  "auditId": "ref_example-audit0000000",
  "error": {
    "code": "DENIED",
    "retryable": false
  },
  "evidenceRefs": [],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "status": "denied",
  "v": 1,
  "warnings": []
}
```

### `worker.inspect/versions`

List the uploaded versions of one Worker.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `GET /accounts/{account_id}/workers/scripts/{script_name}/versions` |
| Filled in from | path `account_id`: `account.id`, path `script_name`: `target.name` |
| Answers with | a list, from `/items`. from the provider: `ref` (`/id`, ref), `revision` (`/number`, digest). added by the broker: `environment`, `kind`, `nameAlias`, `observedAt`, `relations`, `source` |
| Credential | `account-token` |
| Candidate permissions | Workers Scripts Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 100 records at a time, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `workers-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | npm cloudflare&#64;5.2.0 src/resources/workers/scripts/versions.ts, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `view` | yes | `"versions"` |

A request:

```json
{
  "page": {
    "limit": 10
  },
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "v": 1,
  "view": "versions"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "environment": "development",
        "kind": "worker-version",
        "nameAlias": "stage-api",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "ref": "ref_example-version00000",
        "relations": [
          "ref_example-worker000000"
        ],
        "source": "fixture"
      }
    ]
  },
  "evidenceRefs": [
    "ref_example-evidence0000"
  ],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "status": "ok",
  "v": 1,
  "warnings": []
}
```

The same request without the grant. It does not say whether the target exists:

```json
{
  "auditId": "ref_example-audit0000000",
  "error": {
    "code": "DENIED",
    "retryable": false
  },
  "evidenceRefs": [],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "status": "denied",
  "v": 1,
  "warnings": []
}
```

## Storage and queues

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `state.inspect` | planned, not available | Show schemas, metadata and consumers, never the data. | [87](https://github.com/Scenographist/model/issues/87) |
| `state.create` | planned, not available | Create a store from an approved plan. | [97](https://github.com/Scenographist/model/issues/97) |
| `state.configure` | planned, not available | Change the settings of a store from an approved plan. | [97](https://github.com/Scenographist/model/issues/97) |

## Security

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `controls.inspect` | planned, not available | Collect DNS, TLS, WAF and Access settings. | [90](https://github.com/Scenographist/model/issues/90) |
| `posture.assess` | planned, not available | Compare a snapshot with a baseline. | [95](https://github.com/Scenographist/model/issues/95) |
| `posture.compare` | planned, not available | Say what changed between two snapshots. | [95](https://github.com/Scenographist/model/issues/95) |
| `edge.configure` | planned, not available | Change edge settings with human approval. | [98](https://github.com/Scenographist/model/issues/98) |

## Monitoring and cost

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `metrics.query` | planned, not available | Read bounded aggregates. | [91](https://github.com/Scenographist/model/issues/91) |
| `logs.query` | planned, not available | Read redacted log events. Its grant can also write, so it stays disabled. | [92](https://github.com/Scenographist/model/issues/92) |
| `health.inspect` | planned, not available | Relate signals to a release. | [92](https://github.com/Scenographist/model/issues/92) |
| `usage.inspect` | planned, not available | Show usage and estimated cost. | [93](https://github.com/Scenographist/model/issues/93) |
| `incident.investigate` | planned, not available | Build a timeline with evidence for and against. | [107](https://github.com/Scenographist/model/issues/107) |
| `shadow.decide` | planned, not available | Suggest a response to an incident without acting on it. | [108](https://github.com/Scenographist/model/issues/108) |

## Changes and jobs

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `change.plan` | offline | Turn an intent into a plan, without any call. | [89](https://github.com/Scenographist/model/issues/89) |
| `change.validate` | planned, not available | Check that a plan still holds. | [89](https://github.com/Scenographist/model/issues/89) |
| `job.get` | planned, not available | Show the state of a job. | [100](https://github.com/Scenographist/model/issues/100) |
| `job.cancel` | planned, not available | Cancel a job that was not sent. | [100](https://github.com/Scenographist/model/issues/100) |
| `remediation.plan` | planned, not available | Propose a repair for a person to review. | [107](https://github.com/Scenographist/model/issues/107) |

### `change.plan/deploy`

Plan a deployment of one Worker. It changes nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `action`, `afterDigest`, `artifactDigest`, `beforeDigest`, `estimatedCost`, `expiry`, `policyRevision`, `preconditions`, `ref`, `risk`, `rollbackRef`, `scopeRef` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `worker` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-plan` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 62, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `action` | yes | `"deploy"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `desiredRef` | yes | reference |
| `kind` | yes | `"worker"` |
| `ownerRef` | yes | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "action": "deploy",
  "desiredRef": "ref_example-desired00000",
  "kind": "worker",
  "ownerRef": "ref_example-owner0000000",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_example-snapshot0000",
  "target": "ref_example-worker000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "action": "deploy",
    "afterDigest": "1947c6ab71fd6d407df7bb512a69f819b0702b7fc69315298cb21fc2e93d9b20",
    "beforeDigest": "6db7d803e74f1ffa7d8f5adc0bf95b3e15bf4c8373fffadf546227cc6c6742cb",
    "expiry": "2026-01-01T01:00:00.000Z",
    "policyRevision": "policy-1",
    "preconditions": [
      "state-unchanged"
    ],
    "ref": "ref_example-plan00000000",
    "risk": "D",
    "rollbackRef": "ref_example-rollback0000",
    "scopeRef": "ref_example-worker000000"
  },
  "evidenceRefs": [
    "ref_example-evidence0000"
  ],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "status": "ok",
  "v": 1,
  "warnings": []
}
```

The same request without the grant. It does not say whether the target exists:

```json
{
  "auditId": "ref_example-audit0000000",
  "error": {
    "code": "DENIED",
    "retryable": false
  },
  "evidenceRefs": [],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "status": "denied",
  "v": 1,
  "warnings": []
}
```

### `change.plan/rollback`

Plan the return of one Worker to an earlier version. It changes nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `action`, `afterDigest`, `artifactDigest`, `beforeDigest`, `estimatedCost`, `expiry`, `policyRevision`, `preconditions`, `ref`, `risk`, `rollbackRef`, `scopeRef` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `worker` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-plan` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 62, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `action` | yes | `"rollback"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `desiredRef` | yes | reference |
| `kind` | yes | `"worker"` |
| `ownerRef` | yes | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "action": "rollback",
  "desiredRef": "ref_example-desired00000",
  "kind": "worker",
  "ownerRef": "ref_example-owner0000000",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_example-snapshot0000",
  "target": "ref_example-worker000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "action": "rollback",
    "afterDigest": "2fd2e5f74084bfb9769e9c7d09250289400e5adcbf90a29d4eb8877770a5fe2c",
    "beforeDigest": "6db7d803e74f1ffa7d8f5adc0bf95b3e15bf4c8373fffadf546227cc6c6742cb",
    "expiry": "2026-01-01T01:00:00.000Z",
    "policyRevision": "policy-1",
    "preconditions": [
      "state-unchanged"
    ],
    "ref": "ref_example-plan00000000",
    "risk": "D",
    "rollbackRef": "ref_example-rollback0000",
    "scopeRef": "ref_example-worker000000"
  },
  "evidenceRefs": [
    "ref_example-evidence0000"
  ],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "status": "ok",
  "v": 1,
  "warnings": []
}
```

The same request without the grant. It does not say whether the target exists:

```json
{
  "auditId": "ref_example-audit0000000",
  "error": {
    "code": "DENIED",
    "retryable": false
  },
  "evidenceRefs": [],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "status": "denied",
  "v": 1,
  "warnings": []
}
```

## Words for them

These are not tools and cannot be called.

| You say | You mean | Available |
| --- | --- | --- |
| list zones | `inventory.list/zone` | yes |
| list Workers | `inventory.list/worker` | yes |
| Worker details | `worker.inspect` | yes |
| database schema | `state.inspect` | no |
| bucket and namespace metadata | `state.inspect` | no |
| DNS records | `controls.inspect` | no |
| firewall rules | `controls.inspect` | no |
| error rate | `metrics.query` | no |
| tail logs | `logs.query` | no |
| dry run | `change.plan` | yes |
| publish | `release.promote` | no |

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
