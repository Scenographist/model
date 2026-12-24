# Cloudflare operations

Generated from the stand-in fragments of the catalogue. Do not edit it: change the fragment and generate it again.

Everything here runs on made-up data. No operation can reach a real account, and permission names are candidates that nobody has confirmed with the provider.

The full schemas and fields are in `index.v1.json` next to this file. Catalogue `0bfbd9fbbd3407e05d73382282618082dce6a95a262ff5567ab6e4d14d26f221`.

## Discovery

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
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
| Credential | `account-token` |
| Candidate permissions | Workers Scripts Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `account`, `project` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, at most 100 records on a page and 10 pages |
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
| `page` | no | object with `cursor`, `filter`, `limit` |
| `requestId` | yes | text, at most 36 characters |
| `target` | yes | text, at most 68 characters |
| `v` | yes | `1` |

A request:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-project00000",
  "kind": "worker"
}
```

Its answer:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "evidenceRefs": [
    "ref_example-evidence0000"
  ],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "warnings": [],
  "auditId": "ref_example-audit0000000",
  "status": "ok",
  "data": {
    "items": [
      {
        "ref": "ref_example-worker000000",
        "kind": "worker",
        "nameAlias": "stage-api",
        "environment": "development",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "source": "fixture",
        "relations": []
      }
    ]
  }
}
```

The same request without the grant. It does not say whether the target exists:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "evidenceRefs": [],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "warnings": [],
  "auditId": "ref_example-audit0000000",
  "status": "denied",
  "error": {
    "code": "DENIED",
    "retryable": false
  }
}
```

### `inventory.list/zone`

List the zones that this project may see.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `GET /zones` |
| Credential | `account-token` |
| Candidate permissions | Zone Read on the zone |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `account`, `project` |
| Effect | `read` |
| Pages | by page number, at most 50 records on a page and 10 pages |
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
| `page` | no | object with `cursor`, `filter`, `limit` |
| `requestId` | yes | text, at most 36 characters |
| `target` | yes | text, at most 68 characters |
| `v` | yes | `1` |

A request:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-project00000",
  "kind": "zone",
  "page": {
    "limit": 50
  }
}
```

Its answer:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "evidenceRefs": [
    "ref_example-evidence0000"
  ],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "warnings": [],
  "auditId": "ref_example-audit0000000",
  "status": "ok",
  "data": {
    "items": [
      {
        "ref": "ref_example-zone00000000",
        "kind": "zone",
        "nameAlias": "stage.example",
        "environment": "development",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "source": "fixture",
        "relations": []
      }
    ]
  },
  "next": "cur_example-zones0000000"
}
```

The same request without the grant. It does not say whether the target exists:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "evidenceRefs": [],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "warnings": [],
  "auditId": "ref_example-audit0000000",
  "status": "denied",
  "error": {
    "code": "DENIED",
    "retryable": false
  }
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
| `requestId` | yes | text, at most 36 characters |
| `target` | yes | text, at most 68 characters |
| `v` | yes | `1` |
| `view` | yes | `"settings"` |

A request:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "view": "settings"
}
```

Its answer:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "evidenceRefs": [
    "ref_example-evidence0000"
  ],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "warnings": [],
  "auditId": "ref_example-audit0000000",
  "status": "ok",
  "data": {
    "ref": "ref_example-worker000000",
    "kind": "worker",
    "nameAlias": "stage-api",
    "environment": "development",
    "observedAt": "2026-01-01T00:00:00.000Z",
    "source": "fixture",
    "relations": [
      "ref_example-d10000000000",
      "ref_example-queue0000000"
    ],
    "compatibilityDate": "2026-01-01"
  }
}
```

The same request without the grant. It does not say whether the target exists:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "evidenceRefs": [],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "warnings": [],
  "auditId": "ref_example-audit0000000",
  "status": "denied",
  "error": {
    "code": "DENIED",
    "retryable": false
  }
}
```

### `worker.inspect/versions`

List the uploaded versions of one Worker.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `GET /accounts/{account_id}/workers/scripts/{script_name}/versions` |
| Credential | `account-token` |
| Candidate permissions | Workers Scripts Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | by page number, at most 100 records on a page and 10 pages |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `workers-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | npm cloudflare&#64;5.2.0 src/resources/workers/scripts/versions.ts, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object with `cursor`, `limit` |
| `requestId` | yes | text, at most 36 characters |
| `target` | yes | text, at most 68 characters |
| `v` | yes | `1` |
| `view` | yes | `"versions"` |

A request:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "view": "versions",
  "page": {
    "limit": 10
  }
}
```

Its answer:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "evidenceRefs": [
    "ref_example-evidence0000"
  ],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "warnings": [],
  "auditId": "ref_example-audit0000000",
  "status": "ok",
  "data": {
    "items": [
      {
        "ref": "ref_example-version00000",
        "kind": "worker-version",
        "nameAlias": "stage-api",
        "environment": "development",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "source": "fixture",
        "relations": [
          "ref_example-worker000000"
        ]
      }
    ]
  }
}
```

The same request without the grant. It does not say whether the target exists:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "evidenceRefs": [],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "warnings": [],
  "auditId": "ref_example-audit0000000",
  "status": "denied",
  "error": {
    "code": "DENIED",
    "retryable": false
  }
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
| `desiredRef` | yes | text, at most 68 characters |
| `kind` | yes | `"worker"` |
| `ownerRef` | yes | text, at most 68 characters |
| `requestId` | yes | text, at most 36 characters |
| `snapshotRef` | yes | text, at most 68 characters |
| `target` | yes | text, at most 68 characters |
| `v` | yes | `1` |

A request:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "action": "deploy",
  "kind": "worker",
  "desiredRef": "ref_example-desired00000",
  "snapshotRef": "ref_example-snapshot0000",
  "ownerRef": "ref_example-owner0000000"
}
```

Its answer:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "evidenceRefs": [
    "ref_example-evidence0000"
  ],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "warnings": [],
  "auditId": "ref_example-audit0000000",
  "status": "ok",
  "data": {
    "ref": "ref_example-plan00000000",
    "action": "deploy",
    "scopeRef": "ref_example-worker000000",
    "beforeDigest": "6db7d803e74f1ffa7d8f5adc0bf95b3e15bf4c8373fffadf546227cc6c6742cb",
    "afterDigest": "1947c6ab71fd6d407df7bb512a69f819b0702b7fc69315298cb21fc2e93d9b20",
    "preconditions": [
      "state-unchanged"
    ],
    "risk": "D",
    "expiry": "2026-01-01T01:00:00.000Z",
    "rollbackRef": "ref_example-rollback0000",
    "policyRevision": "policy-1"
  }
}
```

The same request without the grant. It does not say whether the target exists:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "evidenceRefs": [],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "warnings": [],
  "auditId": "ref_example-audit0000000",
  "status": "denied",
  "error": {
    "code": "DENIED",
    "retryable": false
  }
}
```

### `change.plan/rollback`

Plan the return of one Worker to an earlier version. It changes nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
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
| `desiredRef` | yes | text, at most 68 characters |
| `kind` | yes | `"worker"` |
| `ownerRef` | yes | text, at most 68 characters |
| `requestId` | yes | text, at most 36 characters |
| `snapshotRef` | yes | text, at most 68 characters |
| `target` | yes | text, at most 68 characters |
| `v` | yes | `1` |

A request:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "action": "rollback",
  "kind": "worker",
  "desiredRef": "ref_example-desired00000",
  "snapshotRef": "ref_example-snapshot0000",
  "ownerRef": "ref_example-owner0000000"
}
```

Its answer:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "evidenceRefs": [
    "ref_example-evidence0000"
  ],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "warnings": [],
  "auditId": "ref_example-audit0000000",
  "status": "ok",
  "data": {
    "ref": "ref_example-plan00000000",
    "action": "rollback",
    "scopeRef": "ref_example-worker000000",
    "beforeDigest": "6db7d803e74f1ffa7d8f5adc0bf95b3e15bf4c8373fffadf546227cc6c6742cb",
    "afterDigest": "2fd2e5f74084bfb9769e9c7d09250289400e5adcbf90a29d4eb8877770a5fe2c",
    "preconditions": [
      "state-unchanged"
    ],
    "risk": "D",
    "expiry": "2026-01-01T01:00:00.000Z",
    "rollbackRef": "ref_example-rollback0000",
    "policyRevision": "policy-1"
  }
}
```

The same request without the grant. It does not say whether the target exists:

```json
{
  "v": 1,
  "requestId": "00000000-0000-4000-8000-000000000001",
  "evidenceRefs": [],
  "observedAt": "2026-01-01T00:00:00.000Z",
  "warnings": [],
  "auditId": "ref_example-audit0000000",
  "status": "denied",
  "error": {
    "code": "DENIED",
    "retryable": false
  }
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
