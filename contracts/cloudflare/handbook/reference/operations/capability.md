# Operations of `capability`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

### `capability.inspect/aiGateway`

Say whether AI Gateway is usable in this project, and show the policy flags of its assigned gateways. Reads no logs or prompts.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `capability.read-gateways/default` |
| Answers with | one object. added by the broker: `boundBy`, `details`, `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state`. next to the list: `availability`, `bindingsKnown`, `configured`, `documented`, `enabled`, `entitled`, `observed`, `permission`, `reasons`, `verifiedAt` |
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
| `kind` | yes | `"aiGateway"` |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "aiGateway",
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
    "availability": "available",
    "bindingsKnown": true,
    "configured": "yes",
    "documented": true,
    "enabled": true,
    "entitled": "unknown",
    "items": [
      {
        "boundBy": [],
        "details": {
          "authentication": true,
          "collectLogs": false
        },
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "ai-gateway",
        "nameAlias": "stage-ai-gateway",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-ai-gateway00",
        "relations": [],
        "source": "fixture",
        "state": "matched"
      }
    ],
    "observed": "yes",
    "permission": "verified",
    "reasons": [],
    "verifiedAt": "2026-01-01T00:00:00.000Z"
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

### `capability.inspect/containers`

Say whether Containers is usable in this project, and summarise its assigned applications. Starts none.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `capability.read-container/default` |
| Answers with | one object. added by the broker: `boundBy`, `details`, `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state`. next to the list: `availability`, `bindingsKnown`, `configured`, `documented`, `enabled`, `entitled`, `observed`, `permission`, `reasons`, `verifiedAt` |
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
| `kind` | yes | `"containers"` |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "containers",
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
    "availability": "available",
    "bindingsKnown": true,
    "configured": "yes",
    "documented": true,
    "enabled": true,
    "entitled": "unknown",
    "items": [
      {
        "boundBy": [],
        "details": {
          "health": "healthy",
          "instances": 1,
          "objectState": "none"
        },
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "container",
        "nameAlias": "stage-container",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-container000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
      }
    ],
    "observed": "yes",
    "permission": "verified",
    "reasons": [],
    "verifiedAt": "2026-01-01T00:00:00.000Z"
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

### `capability.inspect/vectorize`

Say whether Vectorize is usable in this project, and describe its assigned indexes. Reads no vectors.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `capability.read-vectorize/default` |
| Answers with | one object. added by the broker: `boundBy`, `details`, `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state`. next to the list: `availability`, `bindingsKnown`, `configured`, `documented`, `enabled`, `entitled`, `observed`, `permission`, `reasons`, `verifiedAt` |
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
| `kind` | yes | `"vectorize"` |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "vectorize",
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
    "availability": "available",
    "bindingsKnown": true,
    "configured": "yes",
    "documented": true,
    "enabled": true,
    "entitled": "unknown",
    "items": [
      {
        "boundBy": [],
        "details": {
          "dimensions": 768,
          "metric": "cosine"
        },
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "vectorize",
        "nameAlias": "stage-vectorize",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-vectorize000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
      }
    ],
    "observed": "yes",
    "permission": "verified",
    "reasons": [],
    "verifiedAt": "2026-01-01T00:00:00.000Z"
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

### `capability.inspect/workersAI`

Say whether Workers AI is usable in this project, and list the models the provider offers. Runs none.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `capability.read-models/default` |
| Answers with | one object. added by the broker: `model`, `ref`, `task`. next to the list: `availability`, `bindingsKnown`, `configured`, `documented`, `enabled`, `entitled`, `observed`, `permission`, `reasons`, `verifiedAt` |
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
| `kind` | yes | `"workersAI"` |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "workersAI",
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
    "availability": "available",
    "bindingsKnown": true,
    "configured": "yes",
    "documented": true,
    "enabled": true,
    "entitled": "unknown",
    "items": [
      {
        "model": "@cf/example/small-model",
        "ref": "ref_example-ai-model0000",
        "task": "text-generation"
      }
    ],
    "observed": "yes",
    "permission": "verified",
    "reasons": [],
    "verifiedAt": "2026-01-01T00:00:00.000Z"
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

### `capability.inspect/workflows`

Say whether Workflows is usable in this project, and describe its assigned workflows. Starts none.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `capability.read-workflow-versions/default`, `capability.read-workflows/default` |
| Answers with | one object. added by the broker: `boundBy`, `details`, `drift`, `environment`, `freshness`, `kind`, `nameAlias`, `observedAt`, `reasons`, `ref`, `relations`, `revision`, `source`, `state`. next to the list: `availability`, `bindingsKnown`, `configured`, `documented`, `enabled`, `entitled`, `observed`, `permission`, `reasons`, `verifiedAt` |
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
| `kind` | yes | `"workflows"` |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "kind": "workflows",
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
    "availability": "available",
    "bindingsKnown": true,
    "configured": "yes",
    "documented": true,
    "enabled": true,
    "entitled": "unknown",
    "items": [
      {
        "boundBy": [],
        "details": {
          "className": "Build",
          "versions": 2,
          "workerState": "assigned"
        },
        "drift": [],
        "environment": "preview",
        "freshness": "current",
        "kind": "workflow",
        "nameAlias": "stage-workflow",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-workflow0000",
        "relations": [],
        "source": "fixture",
        "state": "matched"
      }
    ],
    "observed": "yes",
    "permission": "verified",
    "reasons": [],
    "verifiedAt": "2026-01-01T00:00:00.000Z"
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

### `capability.read-container/default`

Read the summary of one assigned container application.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/containers/applications/{application_id}` |
| Filled in from | path `account_id`: `account.id`, path `application_id`: `target.id` |
| Answers with | one object. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers Containers Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `container` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `containers-read` |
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

### `capability.read-gateways/default`

Read the policy of the AI gateways of one account.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/ai-gateway/gateways` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | AI Gateway Metadata Read on the account, AI Gateway Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `project` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 100 records at a time, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `ai-read` |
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

### `capability.read-models/default`

Read the public list of Workers AI models.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/ai/models/search` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/name`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers AI Metadata Read on the account, Workers AI Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `project` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 100 records at a time, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `ai-read` |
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

### `capability.read-vectorize/default`

Read the Vectorize indexes of one account.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/vectorize/v2/indexes` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/name`, ref) |
| Credential | `account-token` |
| Candidate permissions | Vectorize Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `project` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `vectorize-read` |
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

### `capability.read-workflow-versions/default`

Read the versions of one workflow.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/workflows/{workflow_name}/versions` |
| Filled in from | path `account_id`: `account.id`, path `workflow_name`: `target.name` |
| Answers with | a list, from `/`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers Metadata Read-Only on the account, Workers Scripts Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `workflow` |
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

### `capability.read-workflows/default`

Read the workflows of one account.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/workflows` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/name`, ref) |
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
