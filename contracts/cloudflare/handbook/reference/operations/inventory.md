# Operations of `inventory`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

### `inventory.get/default`

Show one assigned resource and its edges. Reads nothing new.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.list/account`, `inventory.list/worker`, `inventory.list/zone` |
| Answers with | one object. added by the broker: `edges`, `moreEdges`, `resource` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `account`, `worker`, `zone` |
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

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "edges": [
      {
        "confidence": "confirmed",
        "direction": "out",
        "kind": "binds",
        "label": "DB",
        "ref": "ref_example-d10000000000",
        "source": "both",
        "state": "matched"
      }
    ],
    "moreEdges": false,
    "resource": {
      "drift": [],
      "environment": "preview",
      "freshness": "current",
      "kind": "worker",
      "nameAlias": "stage-worker",
      "observedAt": "2026-01-01T00:00:00.000Z",
      "reasons": [],
      "ref": "ref_example-worker000000",
      "relations": [
        "ref_example-d10000000000"
      ],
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

### `inventory.list/account`

List the accounts assigned to this project.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.read-account/default` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `kind` | yes | `"account"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`nameAlias` optional: alias; `state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `parentRef` | no | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "account",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "account",
        "nameAlias": "stage-account",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-account00000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.list/d1`

List the D1 databases assigned to this project.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.read-d1/default` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `kind` | yes | `"d1"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`nameAlias` optional: alias; `state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `parentRef` | no | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "d1",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "d1",
        "nameAlias": "stage-d1",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-d10000000000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.list/durable-object`

List the Durable Object namespaces assigned to this project.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.read-durable-object/default` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `kind` | yes | `"durable-object"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`nameAlias` optional: alias; `state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `parentRef` | no | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "durable-object",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "durable-object",
        "nameAlias": "stage-durable-object",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-durable-object",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.list/kv`

List the KV namespaces assigned to this project.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.read-kv/default` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `kind` | yes | `"kv"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`nameAlias` optional: alias; `state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `parentRef` | no | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "kv",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "kv",
        "nameAlias": "stage-kv",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-kv0000000000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.list/pages-project`

List the Pages projects assigned to this project.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.read-pages-project/default` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `kind` | yes | `"pages-project"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`nameAlias` optional: alias; `state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `parentRef` | no | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "pages-project",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "pages-project",
        "nameAlias": "stage-pages-project",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-pages-project",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.list/queue`

List the queues assigned to this project.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.read-queue/default` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `kind` | yes | `"queue"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`nameAlias` optional: alias; `state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `parentRef` | no | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "queue",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "queue",
        "nameAlias": "stage-queue",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-queue0000000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.list/r2`

List the R2 buckets assigned to this project.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.read-r2/default` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `kind` | yes | `"r2"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`nameAlias` optional: alias; `state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `parentRef` | no | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "r2",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "r2",
        "nameAlias": "stage-r2",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-r20000000000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.list/worker`

List the Workers assigned to this project.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.read-worker/default` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `kind` | yes | `"worker"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`nameAlias` optional: alias; `state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `parentRef` | no | reference |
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "worker",
        "nameAlias": "stage-worker",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-worker000000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

List the zones assigned to this project.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.read-zone/default`, `inventory.zone/default` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `kind` | yes | `"zone"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`nameAlias` optional: alias; `state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `parentRef` | no | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "zone",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "zone",
        "nameAlias": "stage-zone",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-zone00000000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.read-account/default`

Read the accounts of one assigned account.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | one object. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Account Settings Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `project` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `accounts-read` |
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

### `inventory.read-d1/default`

Read the D1 databases of one assigned account.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/d1/database` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/uuid`, ref) |
| Credential | `account-token` |
| Candidate permissions | D1 Metadata Read on the account, D1 Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `project` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 100 records at a time, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `d1-read` |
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

### `inventory.read-durable-object/default`

Read the Durable Object namespaces of one assigned account.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/workers/durable_objects/namespaces` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers Metadata Read-Only on the account, Workers Scripts Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `project` |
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

### `inventory.read-kv/default`

Read the KV namespaces of one assigned account.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/storage/kv/namespaces` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers KV Storage Metadata Read on the account, Workers KV Storage Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `project` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 100 records at a time, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `kv-read` |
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

### `inventory.read-pages-project/default`

Read the Pages projects of one assigned account.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/pages/projects` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/name`, ref) |
| Credential | `account-token` |
| Candidate permissions | Pages Metadata Read on the account, Pages Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `project` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 10 records at a time, also for a higher `limit`, and 10 pages are the most |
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

### `inventory.read-queue/default`

Read the queues of one assigned account.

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
| Scope | one account. Targets: `project` |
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

### `inventory.read-r2/default`

Read the R2 buckets of one assigned account.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/r2/buckets` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | a list, from `/buckets`. from the provider: `seen` (`/name`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers R2 Storage Metadata Read on the account, Workers R2 Storage Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `project` |
| Effect | `read` |
| Pages | by provider cursor, the provider gives at most 100 records at a time, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `r2-read` |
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

### `inventory.read-worker/default`

Read the Workers of one assigned account.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/workers/scripts` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers Metadata Read-Only on the account, Workers Scripts Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `project` |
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

### `inventory.read-zone/default`

Read the zones of one assigned account.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /zones` |
| Filled in from | query `account.id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Zone Read on the account, Zone Zone Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `project` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 50 records at a time, also for a higher `limit`, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `zones-read` |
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

### `inventory.search/account`

Find assigned accounts by the start of their alias. Reads nothing new.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.list/account` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `aliasPrefix` | yes | alias |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"account"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "aliasPrefix": "stage",
  "kind": "account",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "account",
        "nameAlias": "stage-account",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-account00000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.search/d1`

Find assigned D1 databases by the start of their alias. Reads nothing new.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.list/d1` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `aliasPrefix` | yes | alias |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"d1"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "aliasPrefix": "stage",
  "kind": "d1",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "d1",
        "nameAlias": "stage-d1",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-d10000000000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.search/durable-object`

Find assigned Durable Object namespaces by the start of their alias. Reads nothing new.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.list/durable-object` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `aliasPrefix` | yes | alias |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"durable-object"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "aliasPrefix": "stage",
  "kind": "durable-object",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "durable-object",
        "nameAlias": "stage-durable-object",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-durable-object",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.search/kv`

Find assigned KV namespaces by the start of their alias. Reads nothing new.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.list/kv` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `aliasPrefix` | yes | alias |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"kv"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "aliasPrefix": "stage",
  "kind": "kv",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "kv",
        "nameAlias": "stage-kv",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-kv0000000000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.search/pages-project`

Find assigned Pages projects by the start of their alias. Reads nothing new.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.list/pages-project` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `aliasPrefix` | yes | alias |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"pages-project"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "aliasPrefix": "stage",
  "kind": "pages-project",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "pages-project",
        "nameAlias": "stage-pages-project",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-pages-project",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.search/queue`

Find assigned queues by the start of their alias. Reads nothing new.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.list/queue` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `aliasPrefix` | yes | alias |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"queue"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "aliasPrefix": "stage",
  "kind": "queue",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "queue",
        "nameAlias": "stage-queue",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-queue0000000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.search/r2`

Find assigned R2 buckets by the start of their alias. Reads nothing new.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.list/r2` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `aliasPrefix` | yes | alias |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"r2"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "aliasPrefix": "stage",
  "kind": "r2",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "r2",
        "nameAlias": "stage-r2",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-r20000000000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.search/worker`

Find assigned Workers by the start of their alias. Reads nothing new.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.list/worker` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `aliasPrefix` | yes | alias |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"worker"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "aliasPrefix": "stage",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "worker",
        "nameAlias": "stage-worker",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-worker000000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.search/zone`

Find assigned zones by the start of their alias. Reads nothing new.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.list/zone` |
| Answers with | one object. added by the broker: `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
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
| `aliasPrefix` | yes | alias |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"zone"` |
| `page` | no | object (`cursor` optional: cursor; `filter` optional: object (`state` optional: `"matched"`, `"drifted"`, `"undeclared"`, `"absent"`, `"inaccessible"`, `"unavailable"`, `"unknown"`, `"unassigned"`); `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "aliasPrefix": "stage",
  "kind": "zone",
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
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "zone",
        "nameAlias": "stage-zone",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-zone00000000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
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

### `inventory.zone/default`

Check which account holds an assigned zone.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /zones/{zone_id}` |
| Filled in from | path `zone_id`: `zone.id` |
| Answers with | one object. from the provider: `belongs` (`/account/id`, code) |
| Credential | `account-token` |
| Candidate permissions | Zone Read on the zone, Zone Settings Read on the zone |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 10000 ms, 65536 bytes for one answer. Rate class `zones-read` |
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
