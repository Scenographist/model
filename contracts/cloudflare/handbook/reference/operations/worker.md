# Operations of `worker`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

### `worker.build/trigger`

Start one approved build of one commit. The trigger may stage a version and nothing else.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `POST /accounts/{account_id}/builds/triggers/{trigger_uuid}/builds`, with the reviewed body `dev-release-build` |
| Filled in from | path `account_id`: `account.id`, path `trigger_uuid`: `target.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `phase`, `receiptRef`, `releaseRef`, `state` |
| Credential | `account-token` |
| Candidate permissions | Workers CI Write on the account |
| Risk | development `D`, preview `H`, production `H` |
| Approval | development `development-grant`, preview `human`, production `human` |
| Scope | one account. Targets: `worker-build` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `workers-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 96, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `releaseRef` | yes | reference |
| `requestId` | yes | request id |
| `step` | yes | `"trigger"` |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "releaseRef": "ref_release-8f15fab7cae143a34263777f5cf5c8764865d892",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "step": "trigger",
  "target": "ref_example-worker-build",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "phase": "build-initiated",
    "releaseRef": "ref_release-8f15fab7cae143a34263777f5cf5c8764865d892",
    "state": "ready"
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

### `worker.deploy/traffic`

Send all traffic of one development Worker to one verified version.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `POST /accounts/{account_id}/workers/scripts/{script_name}/deployments`, with the reviewed body `dev-release-traffic` |
| Filled in from | path `account_id`: `account.id`, path `script_name`: `target.name`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `phase`, `receiptRef`, `releaseRef`, `state` |
| Credential | `account-token` |
| Candidate permissions | Workers Scripts Write on the account |
| Risk | development `D`, preview `H`, production `H` |
| Approval | development `development-grant`, preview `human`, production `human` |
| Scope | one account. Targets: `worker-deployment` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `workers-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 96, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `releaseRef` | yes | reference |
| `requestId` | yes | request id |
| `step` | yes | `"traffic"` |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "releaseRef": "ref_release-8f15fab7cae143a34263777f5cf5c8764865d892",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "step": "traffic",
  "target": "ref_example-worker-deployment",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "phase": "traffic-deployed",
    "releaseRef": "ref_release-8f15fab7cae143a34263777f5cf5c8764865d892",
    "state": "ready"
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

### `worker.deploy/version-upload`

Upload one approved artifact as a staged version. It serves no traffic.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `POST /accounts/{account_id}/workers/scripts/{script_name}/versions`, with the reviewed body `dev-release-upload` |
| Filled in from | path `account_id`: `account.id`, path `script_name`: `target.name`, body `artifact`: `plan.artifact`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `phase`, `receiptRef`, `releaseRef`, `state` |
| Credential | `account-token` |
| Candidate permissions | Workers Scripts Write on the account |
| Risk | development `D`, preview `H`, production `H` |
| Approval | development `development-grant`, preview `human`, production `human` |
| Scope | one account. Targets: `worker-version` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `workers-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 96, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `releaseRef` | yes | reference |
| `requestId` | yes | request id |
| `step` | yes | `"version-upload"` |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "releaseRef": "ref_release-8f15fab7cae143a34263777f5cf5c8764865d892",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "step": "version-upload",
  "target": "ref_example-worker-version",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "phase": "version-uploaded",
    "releaseRef": "ref_release-8f15fab7cae143a34263777f5cf5c8764865d892",
    "state": "ready"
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

### `worker.inspect/builds`

List the Workers Builds runs of one Worker. A build does not show that anything was deployed.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.read-worker/default`, `worker.read-builds/default` |
| Answers with | one object. added by the broker: `commit`, `createdAt`, `environment`, `kind`, `nameAlias`, `observedAt`, `outcome`, `ref`, `relations`, `revision`, `source`, `status` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-graph` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `view` | yes | `"builds"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "v": 1,
  "view": "builds"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "createdAt": "2026-01-01T00:00:00.000Z",
        "environment": "preview",
        "kind": "worker-build",
        "nameAlias": "stage-api.worker-build",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "outcome": "success",
        "ref": "ref_example-worker-build",
        "relations": [],
        "source": "fixture",
        "status": "stopped"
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

### `worker.inspect/deployments`

List the deployments of one Worker, with the traffic share of every version.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `worker.read-deployments/default` |
| Answers with | one object. added by the broker: `active`, `createdAt`, `environment`, `kind`, `nameAlias`, `observedAt`, `ref`, `relations`, `revision`, `source`, `traffic` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-graph` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `view` | yes | `"deployments"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "v": 1,
  "view": "deployments"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "active": "yes",
        "createdAt": "2026-01-01T00:00:00.000Z",
        "environment": "preview",
        "kind": "worker-deployment",
        "nameAlias": "stage-api.worker-deployment",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "ref": "ref_example-worker-deployment",
        "relations": [],
        "source": "fixture",
        "traffic": [
          {
            "percentage": 90,
            "version": "ref_example-version-a000"
          },
          {
            "percentage": 10,
            "version": "ref_example-version-b000"
          }
        ]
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

### `worker.inspect/exposure`

Say whether one Worker is public on workers.dev and on addresses of single versions, and whether the configuration says so. Does not call them.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `worker.read-subdomain/default` |
| Answers with | one object. added by the broker: `previewUrls`, `target`, `workersDev` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-graph` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `view` | yes | `"exposure"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "v": 1,
  "view": "exposure"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "previewUrls": {
      "declared": "off",
      "live": "off",
      "state": "matched"
    },
    "target": "ref_example-worker000000",
    "workersDev": {
      "declared": "off",
      "live": "on",
      "state": "drifted"
    }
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

### `worker.inspect/pages`

List the deployments of one Pages project for this environment.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `worker.read-pages-deployments/default` |
| Answers with | one object. added by the broker: `commit`, `createdAt`, `environment`, `kind`, `nameAlias`, `observedAt`, `ref`, `relations`, `revision`, `skipped`, `source`, `stage`, `status` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `pages-project` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-graph` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `view` | yes | `"pages"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "v": 1,
  "view": "pages"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "createdAt": "2026-01-01T00:00:00.000Z",
        "environment": "preview",
        "kind": "pages-deployment",
        "nameAlias": "stage-api.pages-deployment",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "ref": "ref_example-pages-deployment",
        "relations": [],
        "skipped": false,
        "source": "fixture",
        "stage": "deploy",
        "status": "success"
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

### `worker.inspect/release`

Say whether the live frontend and every live API version of one Worker belong together.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.read-worker/default`, `worker.read-builds/default`, `worker.read-deployments/default`, `worker.read-pages-deployments/default`, `worker.read-pages-project/default`, `worker.read-version-builds/default` |
| Answers with | one object. added by the broker: `frontend`, `frontendCommit`, `pairs`, `reasons`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-graph` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `view` | yes | `"release"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "v": 1,
  "view": "release"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "frontend": "ref_example-frontend0000",
    "pairs": [
      {
        "build": "ref_example-build0000000",
        "buildCommit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "percentage": 90,
        "reason": "contracts-match",
        "state": "compatible",
        "version": "ref_example-version-a000"
      },
      {
        "percentage": 10,
        "reason": "attribution-unknown",
        "state": "unknown",
        "version": "ref_example-version-b000"
      }
    ],
    "reasons": [
      "attribution-unknown",
      "mixed-traffic"
    ],
    "state": "unknown"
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

### `worker.inspect/routes`

List the custom domains and the routes of one Worker in assigned zones.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `worker.read-domains/default`, `worker.read-routes/default` |
| Answers with | one object. added by the broker: `enabled`, `environment`, `kind`, `nameAlias`, `observedAt`, `path`, `ref`, `relations`, `revision`, `source`, `wildcardHost`, `zoneRef` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-graph` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `view` | yes | `"routes"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "v": 1,
  "view": "routes"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "environment": "preview",
        "kind": "route",
        "nameAlias": "stage-api.route",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "path": "/api/*",
        "ref": "ref_example-route0000000",
        "relations": [],
        "source": "fixture",
        "wildcardHost": false,
        "zoneRef": "ref_example-zone00000000"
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

### `worker.inspect/settings`

Compare the bindings, compatibility date and cron triggers of one Worker with the product configuration.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `worker.read-queue-names/default`, `worker.read-schedules/default`, `worker.read-settings/default` |
| Answers with | one object. added by the broker: `bindings`, `cronState`, `crons`, `findings`, `others`, `resource` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-graph` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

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
    "bindings": [
      {
        "name": "DB",
        "state": "matched",
        "target": "ref_example-d10000000000",
        "targetState": "assigned",
        "type": "d1"
      }
    ],
    "cronState": "matched",
    "crons": [
      "17 * * * *"
    ],
    "findings": [
      {
        "binding": "AI",
        "code": "not-inherited"
      }
    ],
    "others": [
      {
        "count": 2,
        "type": "secret_text"
      }
    ],
    "resource": {
      "drift": [],
      "environment": "preview",
      "freshness": "current",
      "kind": "worker",
      "nameAlias": "stage-api.worker",
      "observedAt": "2026-01-01T00:00:00.000Z",
      "reasons": [],
      "ref": "ref_example-worker000000",
      "relations": [],
      "source": "fixture",
      "state": "matched"
    }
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

### `worker.inspect/sourceDigest`

Give a digest of the deployed source of one Worker, and compare it with a trusted artifact. Never shows the source.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `worker.read-source/default` |
| Answers with | one object. added by the broker: `bytes`, `commit`, `comparison`, `digest`, `modules` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-graph` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `view` | yes | `"sourceDigest"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "v": 1,
  "view": "sourceDigest"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "bytes": 2048,
    "comparison": "no-reference",
    "digest": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    "modules": [
      {
        "bytes": 2048,
        "count": 1,
        "kind": "esm"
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

### `worker.inspect/versions`

List the uploaded versions of one Worker.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `worker.read-versions/default` |
| Answers with | one object. added by the broker: `createdAt`, `environment`, `kind`, `nameAlias`, `number`, `observedAt`, `origin`, `ref`, `relations`, `revision`, `source` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-graph` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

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
        "createdAt": "2026-01-01T00:00:00.000Z",
        "environment": "preview",
        "kind": "worker-version",
        "nameAlias": "stage-api.worker-version",
        "number": 7,
        "observedAt": "2026-01-01T00:00:00.000Z",
        "origin": "wrangler",
        "ref": "ref_example-worker-version",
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

### `worker.read-builds/default`

Read the Workers Builds runs of one Worker.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/builds/workers/{external_script_id}/builds` |
| Filled in from | path `account_id`: `account.id`, path `external_script_id`: `target.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/build_uuid`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers CI Read on the account, Workers Metadata Read-Only on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 100 records at a time, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `builds-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `worker.read-deployments/default`

Read the deployments of one Worker.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/workers/scripts/{script_name}/deployments` |
| Filled in from | path `account_id`: `account.id`, path `script_name`: `target.name` |
| Answers with | a list, from `/deployments`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers Metadata Read-Only on the account, Workers Scripts Read on the account |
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
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `worker.read-domains/default`

Read the custom domains of one Worker.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/workers/domains` |
| Filled in from | path `account_id`: `account.id`, query `service`: `target.name` |
| Answers with | a list, from `/`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers Metadata Read-Only on the account, Workers Scripts Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `workers-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `worker.read-pages-deployments/default`

Read the deployments of one Pages project.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/pages/projects/{project_name}/deployments` |
| Filled in from | path `account_id`: `account.id`, path `project_name`: `target.name` |
| Answers with | a list, from `/`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Pages Metadata Read on the account, Pages Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `pages-project` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 25 records at a time, also for a higher `limit`, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `pages-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `worker.read-pages-project/default`

Read the service bindings and the live deployment of one Pages project.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/pages/projects/{project_name}` |
| Filled in from | path `account_id`: `account.id`, path `project_name`: `target.name` |
| Answers with | one object. from the provider: `seen` (`/name`, ref) |
| Credential | `account-token` |
| Candidate permissions | Pages Metadata Read on the account, Pages Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `pages-project` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `pages-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `worker.read-queue-names/default`

Match queue names with the ids of assigned queues.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/queues` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/queue_id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Queues Metadata Read on the account, Queues Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 100 records at a time, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `queues-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `worker.read-routes/default`

Read the routes of one assigned zone.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /zones/{zone_id}/workers/routes` |
| Filled in from | path `zone_id`: `zone.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers Routes Read on the zone |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one zone. Targets: `worker`, `zone` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `zones-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `worker.read-schedules/default`

Read the cron triggers of one Worker.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/workers/scripts/{script_name}/schedules` |
| Filled in from | path `account_id`: `account.id`, path `script_name`: `target.name` |
| Answers with | a list, from `/schedules`. from the provider: `seen` (`/cron`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers Metadata Read-Only on the account, Workers Scripts Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `workers-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `worker.read-settings/default`

Read the bindings and the compatibility date of one Worker.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/workers/scripts/{script_name}/settings` |
| Filled in from | path `account_id`: `account.id`, path `script_name`: `target.name` |
| Answers with | a list, from `/bindings`. from the provider: `seen` (`/name`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers Metadata Read-Only on the account, Workers Scripts Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `workers-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `worker.read-source/default`

Read the deployed source of one Worker, to digest it.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/workers/scripts/{script_name}/content/v2` |
| Filled in from | path `account_id`: `account.id`, path `script_name`: `target.name` |
| Answers with | one object. from the provider: `seen` (`/contentType`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers Content Read-Only on the account, Workers Scripts Read on the account |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `workers-content` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `worker.read-subdomain/default`

Read whether one Worker has public workers.dev and version addresses.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/workers/scripts/{script_name}/subdomain` |
| Filled in from | path `account_id`: `account.id`, path `script_name`: `target.name` |
| Answers with | one object. from the provider: `seen` (`/enabled`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers Metadata Read-Only on the account, Workers Scripts Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `workers-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `worker.read-version-builds/default`

Read which Workers Builds run made one version.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/builds/builds` |
| Filled in from | path `account_id`: `account.id`, query `version_ids`: `target.id` |
| Answers with | one object. from the provider: `seen` (`/builds`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers CI Read on the account, Workers Metadata Read-Only on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `builds-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `worker.read-versions/default`

Read the uploaded versions of one Worker.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/workers/scripts/{script_name}/versions` |
| Filled in from | path `account_id`: `account.id`, path `script_name`: `target.name` |
| Answers with | a list, from `/items`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers Metadata Read-Only on the account, Workers Scripts Read on the account |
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
| Source | github.com/cloudflare/api-schemas openapi.json 4.0.0, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `worker.rollback/default`

Send all traffic to a verified earlier version. It restores no database and no frontend.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `POST /accounts/{account_id}/workers/scripts/{script_name}/deployments`, with the reviewed body `worker-rollback-default` |
| Filled in from | path `account_id`: `account.id`, path `script_name`: `target.name`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Workers Scripts Write on the account |
| Risk | development `H`, preview `H`, production `H` |
| Approval | development `human`, preview `human`, production `human` |
| Scope | one account. Targets: `worker-deployment` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `worker-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 99, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `change` | yes | `"default"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `knownGoodRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "change": "default",
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "knownGoodRef": "ref_knownGood-e3ad526aab867ed44f9aabb34a2a81e492c89472",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker-deployment",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "entryRef": "ref_entry-615d529ae623a975469bbf329227e8fcd6cebb6f",
    "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
    "targetRef": "ref_target-8ea792d738f499981ea35d5dc61461ceb6e684f2"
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
