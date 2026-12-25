# Cloudflare operations

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

Everything here runs on made-up data. No operation can reach a real account, and permission names are candidates that nobody has confirmed with the provider.

The full schemas and fields are in `index.v1.json` next to this file. Catalogue `8bfa60de124d6f312e9f9eb9467f5cc25ab1d36801159c387c001d8af933d423`.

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
| `inventory.get` | offline | Show one resource and its relations. | [85](https://github.com/Scenographist/model/issues/85) |
| `inventory.search` | offline | Find resources by exact fields. | [85](https://github.com/Scenographist/model/issues/85) |
| `capability.inspect` | offline | Say which optional services are in use. | [88](https://github.com/Scenographist/model/issues/88) |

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

## Workers and Pages

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `worker.inspect` | offline | Show versions, bindings, routes and builds. | [86](https://github.com/Scenographist/model/issues/86) |
| `worker.build` | offline | Build an approved plan in an isolated project. | [96](https://github.com/Scenographist/model/issues/96) |
| `worker.deploy` | offline | Deploy an approved version to development. | [96](https://github.com/Scenographist/model/issues/96) |
| `worker.rollback` | offline | Return to an earlier compatible version. | [99](https://github.com/Scenographist/model/issues/99) |
| `release.promote` | offline | Promote a paired release with human approval. | [99](https://github.com/Scenographist/model/issues/99) |

### `release.promote/pages-rollback`

Bring back a verified earlier frontend. It does not touch the Worker.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `POST /accounts/{account_id}/pages/projects/{project_name}/deployments/{deployment_id}/rollback`, with the reviewed body `release-promote-pages-rollback` |
| Filled in from | path `account_id`: `account.id`, path `deployment_id`: `target.id`, path `project_name`: `target.name`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Pages Write on the account |
| Risk | development `H`, preview `H`, production `H` |
| Approval | development `human`, preview `human`, production `human` |
| Scope | one account. Targets: `pages-deployment` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `release-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 99, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `change` | yes | `"pages-rollback"` |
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
  "change": "pages-rollback",
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "knownGoodRef": "ref_knownGood-e3ad526aab867ed44f9aabb34a2a81e492c89472",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-pages-deployment",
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

### `release.promote/traffic`

Send the approved share of traffic to one Worker version. Pending until health is proven.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `POST /accounts/{account_id}/workers/scripts/{script_name}/deployments`, with the reviewed body `release-promote-traffic` |
| Filled in from | path `account_id`: `account.id`, path `script_name`: `target.name`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Workers Scripts Write on the account |
| Risk | development `H`, preview `H`, production `H` |
| Approval | development `human`, preview `human`, production `human` |
| Scope | one account. Targets: `worker-deployment` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `release-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 99, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `change` | yes | `"traffic"` |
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
  "change": "traffic",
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

## Storage and queues

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `state.inspect` | offline | Show schemas, metadata and consumers, never the data. | [87](https://github.com/Scenographist/model/issues/87) |
| `state.create` | offline | Create a store from an approved plan. | [97](https://github.com/Scenographist/model/issues/97) |
| `state.configure` | offline | Change the settings of a store from an approved plan. | [97](https://github.com/Scenographist/model/issues/97) |

### `state.configure/d1`

Change the read replication of one database.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `PATCH /accounts/{account_id}/d1/database/{database_id}`, with the reviewed body `state-configure-d1` |
| Filled in from | path `account_id`: `account.id`, path `database_id`: `target.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | D1 Write on the account |
| Risk | development `H`, preview `H`, production `H` |
| Approval | development `human`, preview `human`, production `human` |
| Scope | one account. Targets: `d1` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `state-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 97, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `resource` | yes | `"d1"` |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resource": "d1",
  "target": "ref_example-d10000000000",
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

### `state.configure/queue`

Change the delay and retention of one queue. Its consumer and messages stay.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `PATCH /accounts/{account_id}/queues/{queue_id}`, with the reviewed body `state-configure-queue` |
| Filled in from | path `account_id`: `account.id`, path `queue_id`: `target.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Queues Write on the account |
| Risk | development `D`, preview `H`, production `H` |
| Approval | development `development-grant`, preview `human`, production `human` |
| Scope | one account. Targets: `queue` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `state-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 97, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `resource` | yes | `"queue"` |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resource": "queue",
  "target": "ref_example-queue0000000",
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

### `state.configure/queue-consumer`

Change retries, batches or the dead letter queue of one consumer.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `PUT /accounts/{account_id}/queues/{queue_id}/consumers/{consumer_id}`, with the reviewed body `state-configure-queue-consumer` |
| Filled in from | path `account_id`: `account.id`, path `consumer_id`: `target.id`, path `queue_id`: `parent.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Queues Write on the account |
| Risk | development `H`, preview `H`, production `H` |
| Approval | development `human`, preview `human`, production `human` |
| Scope | one account. Targets: `queue-consumer` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `state-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 97, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `resource` | yes | `"queue-consumer"` |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resource": "queue-consumer",
  "target": "ref_example-queue-consumer",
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

### `state.create/d1`

Create one empty database. A name that is taken is never adopted.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `POST /accounts/{account_id}/d1/database`, with the reviewed body `state-create-d1` |
| Filled in from | path `account_id`: `account.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | D1 Write on the account |
| Risk | development `D`, preview `H`, production `H` |
| Approval | development `development-grant`, preview `human`, production `human` |
| Scope | one account. Targets: `d1` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `state-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 97, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `resource` | yes | `"d1"` |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resource": "d1",
  "target": "ref_example-d10000000000",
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

### `state.create/kv`

Create one empty namespace. A title that is taken is never adopted.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `POST /accounts/{account_id}/storage/kv/namespaces`, with the reviewed body `state-create-kv` |
| Filled in from | path `account_id`: `account.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Workers KV Storage Write on the account |
| Risk | development `D`, preview `H`, production `H` |
| Approval | development `development-grant`, preview `human`, production `human` |
| Scope | one account. Targets: `kv` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `state-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 97, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `resource` | yes | `"kv"` |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resource": "kv",
  "target": "ref_example-kv0000000000",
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

### `state.create/queue`

Create one queue. It has no consumer yet.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `POST /accounts/{account_id}/queues`, with the reviewed body `state-create-queue` |
| Filled in from | path `account_id`: `account.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Queues Write on the account |
| Risk | development `D`, preview `H`, production `H` |
| Approval | development `development-grant`, preview `human`, production `human` |
| Scope | one account. Targets: `queue` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `state-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 97, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `resource` | yes | `"queue"` |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resource": "queue",
  "target": "ref_example-queue0000000",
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

### `state.create/queue-consumer`

Connect one Worker to a queue, with a dead letter queue that exists.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `POST /accounts/{account_id}/queues/{queue_id}/consumers`, with the reviewed body `state-create-queue-consumer` |
| Filled in from | path `account_id`: `account.id`, path `queue_id`: `parent.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Queues Write on the account |
| Risk | development `D`, preview `H`, production `H` |
| Approval | development `development-grant`, preview `human`, production `human` |
| Scope | one account. Targets: `queue-consumer` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `state-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 97, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `resource` | yes | `"queue-consumer"` |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resource": "queue-consumer",
  "target": "ref_example-queue-consumer",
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

### `state.create/r2`

Create one private bucket. A name that is taken is never adopted.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `POST /accounts/{account_id}/r2/buckets`, with the reviewed body `state-create-r2` |
| Filled in from | path `account_id`: `account.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Workers R2 Storage Write on the account |
| Risk | development `D`, preview `H`, production `H` |
| Approval | development `development-grant`, preview `human`, production `human` |
| Scope | one account. Targets: `r2` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `state-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 97, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `resource` | yes | `"r2"` |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resource": "r2",
  "target": "ref_example-r20000000000",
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

### `state.inspect/consumers`

List who reads one queue, with retries and dead letters, and who writes to it.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.read-queue/default`, `state.read-consumers/default` |
| Answers with | one object. added by the broker: `batchSize`, `consumerType`, `deadLetterRef`, `deadLetterState`, `drift`, `environment`, `kind`, `maxConcurrency`, `maxRetries`, `maxWaitMs`, `nameAlias`, `observedAt`, `ref`, `relations`, `retryDelaySeconds`, `revision`, `source`, `state`, `visibilityTimeoutMs`, `workerRef`, `workerState`. next to the list: `findings`, `producers`, `producersKnown` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `queue` |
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
| `view` | yes | `"consumers"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-queue0000000",
  "v": 1,
  "view": "consumers"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "findings": [
      {
        "code": "no-dead-letter"
      }
    ],
    "items": [
      {
        "consumerType": "worker",
        "deadLetterState": "none",
        "drift": [],
        "environment": "preview",
        "kind": "queue-consumer",
        "maxRetries": 3,
        "nameAlias": "stage-queue-consumer",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "ref": "ref_example-queue-consumer",
        "relations": [],
        "source": "fixture",
        "state": "matched",
        "workerRef": "ref_example-worker000000",
        "workerState": "assigned"
      }
    ],
    "producers": [
      {
        "producerType": "worker",
        "ref": "ref_example-worker000000",
        "state": "assigned"
      }
    ],
    "producersKnown": true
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

### `state.inspect/keyMetadata`

List which keys under approved prefixes expire or carry metadata. Shows no keys, metadata or values.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `state.read-keys/default` |
| Answers with | one object. added by the broker: `expiresAt`, `hasMetadata`, `prefix`, `ref` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `kv` |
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
| `view` | yes | `"keyMetadata"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-kv0000000000",
  "v": 1,
  "view": "keyMetadata"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "hasMetadata": false,
        "prefix": 1,
        "ref": "ref_example-key000000000"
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

### `state.inspect/metadata`

Show the configuration of one assigned database, bucket, namespace or queue.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.read-d1/default`, `inventory.read-durable-object/default`, `inventory.read-kv/default`, `inventory.read-queue/default`, `inventory.read-r2/default` |
| Answers with | one object. added by the broker: `details`, `findings`, `resource` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `d1`, `durable-object`, `kv`, `queue`, `r2` |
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
| `view` | yes | `"metadata"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-d10000000000",
  "v": 1,
  "view": "metadata"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "details": {
      "createdAt": "2026-01-01T00:00:00.000Z",
      "sizeBytes": 4096,
      "tables": 3
    },
    "findings": [],
    "resource": {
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

### `state.inspect/migrations`

Compare the names of applied migrations with the history in the product.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `state.query-d1-migration-table/default`, `state.query-d1-migrations/default` |
| Answers with | one object. added by the broker: `name`, `sha256`, `state`. next to the list: `findings`, `table`, `unexpected` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `d1` |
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
| `view` | yes | `"migrations"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-d10000000000",
  "v": 1,
  "view": "migrations"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "findings": [],
    "items": [
      {
        "name": "0001_first.sql",
        "sha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        "state": "applied"
      }
    ],
    "table": "present",
    "unexpected": 0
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

### `state.inspect/namespace`

Compare the Durable Object classes of one Worker with the product. Reads no object state.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `inventory.read-durable-object/default` |
| Answers with | one object. added by the broker: `assigned`, `className`, `drift`, `ref`, `sqlite`, `state` |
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
| `view` | yes | `"namespace"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-worker000000",
  "v": 1,
  "view": "namespace"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "assigned": true,
        "className": "Room",
        "drift": [],
        "ref": "ref_example-durable-object",
        "sqlite": true,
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

### `state.inspect/objectHeaders`

List sizes, dates and types of objects under approved prefixes. Shows no keys and no content.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `state.read-objects/default` |
| Answers with | one object. added by the broker: `media`, `modifiedAt`, `prefix`, `ref`, `sizeBytes`, `storageClass` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `r2` |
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
| `view` | yes | `"objectHeaders"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-r20000000000",
  "v": 1,
  "view": "objectHeaders"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "media": "model",
        "modifiedAt": "2026-01-01T00:00:00.000Z",
        "prefix": 1,
        "ref": "ref_example-object000000",
        "sizeBytes": 2048,
        "storageClass": "standard"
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

### `state.inspect/schema`

Compare tables, indexes, triggers and views of one database with the reviewed migrations. Shows no definitions and no rows.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `state.query-d1-schema/default` |
| Answers with | one object. added by the broker: `name`, `objectType`, `state`. next to the list: `comparison`, `undeclared` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `d1` |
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
| `view` | yes | `"schema"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-d10000000000",
  "v": 1,
  "view": "schema"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "comparison": "match",
    "items": [
      {
        "name": "projects",
        "objectType": "table",
        "state": "matched"
      }
    ],
    "undeclared": 0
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

## Security

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `controls.inspect` | planned, not available | Collect DNS, TLS, WAF and Access settings. | [90](https://github.com/Scenographist/model/issues/90) |
| `posture.assess` | planned, not available | Compare a snapshot with a baseline. | [95](https://github.com/Scenographist/model/issues/95) |
| `posture.compare` | planned, not available | Say what changed between two snapshots. | [95](https://github.com/Scenographist/model/issues/95) |
| `edge.configure` | offline | Change edge settings with human approval. | [98](https://github.com/Scenographist/model/issues/98) |

### `edge.configure/access-policy`

Change who may enter through one Access policy.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `PUT /accounts/{account_id}/access/policies/{policy_id}`, with the reviewed body `edge-configure-access-policy` |
| Filled in from | path `account_id`: `account.id`, path `policy_id`: `target.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Access: Apps and Policies Write on the account |
| Risk | development `H`, preview `H`, production `H` |
| Approval | development `human`, preview `human`, production `human` |
| Scope | one account. Targets: `access-policy` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `edge-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 98, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `change` | yes | `"access-policy"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "change": "access-policy",
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-access-policy",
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

### `edge.configure/dns-create`

Add one DNS record inside a known zone. Pending until resolvers can see it.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `POST /zones/{zone_id}/dns_records`, with the reviewed body `edge-configure-dns-create` |
| Filled in from | path `zone_id`: `zone.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | DNS Write on the zone |
| Risk | development `H`, preview `H`, production `H` |
| Approval | development `human`, preview `human`, production `human` |
| Scope | one zone. Targets: `dns-record` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `edge-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 98, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `change` | yes | `"dns-create"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "change": "dns-create",
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-dns-record00",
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

### `edge.configure/dns-edit`

Change one DNS record. Pending until the old TTL has run out.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `PATCH /zones/{zone_id}/dns_records/{dns_record_id}`, with the reviewed body `edge-configure-dns-edit` |
| Filled in from | path `dns_record_id`: `target.id`, path `zone_id`: `zone.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | DNS Write on the zone |
| Risk | development `H`, preview `H`, production `H` |
| Approval | development `human`, preview `human`, production `human` |
| Scope | one zone. Targets: `dns-record` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `edge-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 98, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `change` | yes | `"dns-edit"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "change": "dns-edit",
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-dns-record00",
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

### `edge.configure/route-edit`

Change the path or Worker of one route on the same host.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `PUT /zones/{zone_id}/workers/routes/{route_id}`, with the reviewed body `edge-configure-route-edit` |
| Filled in from | path `route_id`: `target.id`, path `zone_id`: `zone.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Workers Routes Write on the zone |
| Risk | development `H`, preview `H`, production `H` |
| Approval | development `human`, preview `human`, production `human` |
| Scope | one zone. Targets: `route` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `edge-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 98, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `change` | yes | `"route-edit"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "change": "route-edit",
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-route0000000",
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

### `edge.configure/tls-setting`

Change one TLS setting of a whole zone.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `PATCH /zones/{zone_id}/settings/{setting_id}`, with the reviewed body `edge-configure-tls-setting` |
| Filled in from | path `setting_id`: `target.id`, path `zone_id`: `zone.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Zone Settings Write on the zone |
| Risk | development `H`, preview `H`, production `H` |
| Approval | development `human`, preview `human`, production `human` |
| Scope | one zone. Targets: `zone` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `edge-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 98, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `change` | yes | `"tls-setting"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "change": "tls-setting",
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-zone00000000",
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

### `edge.configure/waf-create`

Add one rule to a known ruleset at a fixed place.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `POST /zones/{zone_id}/rulesets/{ruleset_id}/rules`, with the reviewed body `edge-configure-waf-create` |
| Filled in from | path `ruleset_id`: `parent.id`, path `zone_id`: `zone.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Zone WAF Write on the zone |
| Risk | development `H`, preview `H`, production `H` |
| Approval | development `human`, preview `human`, production `human` |
| Scope | one zone. Targets: `ruleset` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `edge-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 98, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `change` | yes | `"waf-create"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "change": "waf-create",
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-ruleset00000",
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

### `edge.configure/waf-edit`

Change one rule of a ruleset, or its place.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `PATCH /zones/{zone_id}/rulesets/{ruleset_id}/rules/{rule_id}`, with the reviewed body `edge-configure-waf-edit` |
| Filled in from | path `rule_id`: `target.id`, path `ruleset_id`: `parent.id`, path `zone_id`: `zone.id`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Zone WAF Write on the zone |
| Risk | development `H`, preview `H`, production `H` |
| Approval | development `human`, preview `human`, production `human` |
| Scope | one zone. Targets: `ruleset` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `edge-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 98, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `change` | yes | `"waf-edit"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "change": "waf-edit",
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-ruleset00000",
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

### `edge.configure/worker-secret`

Point one Worker secret at another stored version. No value is shown.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `PUT /accounts/{account_id}/workers/scripts/{script_name}/secrets`, with the reviewed body `edge-configure-worker-secret` |
| Filled in from | path `account_id`: `account.id`, path `script_name`: `target.name`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Workers Scripts Write on the account |
| Risk | development `H`, preview `H`, production `H` |
| Approval | development `human`, preview `human`, production `human` |
| Scope | one account. Targets: `worker` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `edge-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 98, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `change` | yes | `"worker-secret"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "change": "worker-secret",
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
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

### `edge.configure/worker-settings`

Change bindings or runtime date of one Worker. It serves at once.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | `PATCH /accounts/{account_id}/workers/scripts/{script_name}/settings`, with the reviewed body `edge-configure-worker-settings` |
| Filled in from | path `account_id`: `account.id`, path `script_name`: `target.name`, body `desired`: `plan.desired` |
| Answers with | one object. added by the broker: `entryRef`, `planRef`, `targetRef` |
| Credential | `account-token` |
| Candidate permissions | Workers Scripts Write on the account |
| Risk | development `H`, preview `H`, production `H` |
| Approval | development `human`, preview `human`, production `human` |
| Scope | one account. Targets: `worker` |
| Effect | `write` |
| Pages | none |
| Limits | 1 calls, 30000 ms, 65536 bytes for one answer. Rate class `edge-write` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 98, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `change` | yes | `"worker-settings"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `grantRef` | yes | reference |
| `planRef` | yes | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "change": "worker-settings",
  "grantRef": "ref_grant-8e797aad7e37dc80ed872327398f3f250173c521",
  "planRef": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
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

## Monitoring and cost

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `metrics.query` | offline | Read bounded aggregates. | [91](https://github.com/Scenographist/model/issues/91) |
| `logs.query` | **not available** | Read redacted log events. Its grant can also write, so it stays disabled. | [92](https://github.com/Scenographist/model/issues/92) |
| `health.inspect` | offline | Relate signals to a release. | [92](https://github.com/Scenographist/model/issues/92) |
| `usage.inspect` | offline | Show usage and estimated cost. | [93](https://github.com/Scenographist/model/issues/93) |
| `incident.investigate` | planned, not available | Build a timeline with evidence for and against. | [107](https://github.com/Scenographist/model/issues/107) |
| `shadow.decide` | planned, not available | Suggest a response to an incident without acting on it. | [108](https://github.com/Scenographist/model/issues/108) |

### `health.inspect/default`

Show the health of the parts of one release, what changed and what might explain errors. Works without logs and says what is missing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `componentStates`, `missingEvidence`, `possibleCauses`, `releasePair`, `signals` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
| Effect | `none` |
| Pages | none |
| Time window | at most 24 hours |
| Limits | 0 calls, 20000 ms, 0 bytes for one answer. Rate class `local-health` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 92, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `releaseRef` | yes | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

A request:

```json
{
  "releaseRef": "ref_example-release00000",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-project00000",
  "v": 1,
  "window": {
    "from": "2026-01-01T00:00:00.000Z",
    "to": "2026-01-01T02:00:00.000Z"
  }
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "componentStates": [
      {
        "component": "worker",
        "reason": "no-data",
        "resourceRef": "ref_example-worker000000",
        "state": "unknown"
      }
    ],
    "missingEvidence": [
      "logs-not-permitted"
    ],
    "possibleCauses": [],
    "releasePair": {
      "reasons": [],
      "state": "unknown"
    },
    "signals": []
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

### `logs.query/default`

List typed error events of one Worker from a reviewed query. Never shows message text.

|  |  |
| --- | --- |
| Status | **Not available**: switched off by its owner |
| Reason | The query needs a permission that can also write. Nobody has verified or granted it. |
| Asks | `POST /accounts/{account_id}/workers/observability/telemetry/query`, with the reviewed body `telemetry-events` |
| Filled in from | path `account_id`: `account.id`, body `from`: `request.window.from`, body `template`: `request.enum.templateId`, body `to`: `request.window.to` |
| Answers with | a list, from `/events/events`. from the provider: `ref` (`/id`, ref). added by the broker: `at`, `basis`, `code`, `correlationRef`, `kind`, `resourceRef`, `versionRef` |
| Credential | `account-token` |
| Candidate permissions | Workers Observability Write on the account |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `project` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Time window | at most 24 hours |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `telemetry` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 92, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `correlationRef` | no | reference |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `resourceRef` | yes | reference |
| `target` | yes | reference |
| `templateId` | yes | `"worker-errors"`, `"http-errors"`, `"d1-errors"`, `"by-correlation"` |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

### `metrics.query/cpu`

CPU time of one Worker, median and 99th percentile. The provider does not state the unit.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `metrics.read-worker-cpu-hour/default`, `metrics.read-worker-cpu-limits/default`, `metrics.read-worker-cpu-minute/default` |
| Answers with | one object. added by the broker: `at`, `p50`, `p99`, `requests`, `state`. next to the list: `completeness`, `lagSeconds`, `resolution`, `retainedFrom`, `sampling`, `source`, `states`, `unit` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `worker` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Time window | at most 24 hours |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-metrics` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `resolution` | yes | `"minute"`, `"hour"` |
| `series` | yes | `"cpu"` |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resolution": "hour",
  "series": "cpu",
  "target": "ref_example-worker000000",
  "v": 1,
  "window": {
    "from": "2026-01-01T00:00:00.000Z",
    "to": "2026-01-01T02:00:00.000Z"
  }
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "completeness": "complete",
    "items": [
      {
        "at": "2026-01-01T00:00:00.000Z",
        "p50": 206,
        "p99": 261.5,
        "requests": 12,
        "state": "measured"
      }
    ],
    "resolution": "hour",
    "sampling": {
      "method": "adaptive",
      "state": "unknown"
    },
    "source": {
      "dataset": "workersInvocationsAdaptive",
      "queryId": "worker-cpu-by-hour"
    },
    "states": {
      "measured": 1,
      "no-rows": 0,
      "not-retained": 0,
      "open": 0,
      "unknown": 0
    },
    "unit": "cpu-time-unconfirmed"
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

### `metrics.query/error-rate`

Share of requests to one Worker that failed, with both counts.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `metrics.read-worker-requests-hour/default`, `metrics.read-worker-requests-limits/default`, `metrics.read-worker-requests-minute/default` |
| Answers with | one object. added by the broker: `at`, `denominator`, `numerator`, `state`, `value`. next to the list: `completeness`, `lagSeconds`, `resolution`, `retainedFrom`, `sampling`, `source`, `states`, `total`, `unit` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `worker` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Time window | at most 24 hours |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-metrics` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `resolution` | yes | `"minute"`, `"hour"` |
| `series` | yes | `"error-rate"` |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resolution": "hour",
  "series": "error-rate",
  "target": "ref_example-worker000000",
  "v": 1,
  "window": {
    "from": "2026-01-01T00:00:00.000Z",
    "to": "2026-01-01T02:00:00.000Z"
  }
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "completeness": "complete",
    "items": [
      {
        "at": "2026-01-01T00:00:00.000Z",
        "denominator": 12,
        "numerator": 3,
        "state": "measured",
        "value": 0.25
      }
    ],
    "resolution": "hour",
    "sampling": {
      "method": "adaptive",
      "state": "unknown"
    },
    "source": {
      "dataset": "workersInvocationsAdaptive",
      "queryId": "worker-requests-by-hour"
    },
    "states": {
      "measured": 1,
      "no-rows": 0,
      "not-retained": 0,
      "open": 0,
      "unknown": 0
    },
    "unit": "errors-per-request"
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

### `metrics.query/errors`

Failed requests to one Worker.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `metrics.read-worker-requests-hour/default`, `metrics.read-worker-requests-limits/default`, `metrics.read-worker-requests-minute/default` |
| Answers with | one object. added by the broker: `at`, `state`, `value`. next to the list: `completeness`, `lagSeconds`, `resolution`, `retainedFrom`, `sampling`, `source`, `states`, `total`, `unit` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `worker` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Time window | at most 24 hours |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-metrics` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `resolution` | yes | `"minute"`, `"hour"` |
| `series` | yes | `"errors"` |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resolution": "hour",
  "series": "errors",
  "target": "ref_example-worker000000",
  "v": 1,
  "window": {
    "from": "2026-01-01T00:00:00.000Z",
    "to": "2026-01-01T02:00:00.000Z"
  }
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "completeness": "complete",
    "items": [
      {
        "at": "2026-01-01T00:00:00.000Z",
        "state": "measured",
        "value": 3
      }
    ],
    "resolution": "hour",
    "sampling": {
      "method": "adaptive",
      "state": "unknown"
    },
    "source": {
      "dataset": "workersInvocationsAdaptive",
      "queryId": "worker-requests-by-hour"
    },
    "states": {
      "measured": 1,
      "no-rows": 0,
      "not-retained": 0,
      "open": 0,
      "unknown": 0
    },
    "unit": "errors"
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

### `metrics.query/http-status`

Requests by visitors to one zone, by class of HTTP status.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `metrics.read-http-status-hour/default`, `metrics.read-http-status-limits/default`, `metrics.read-http-status-minute/default` |
| Answers with | one object. added by the broker: `at`, `groups`, `sampleInterval`, `state`, `value`. next to the list: `completeness`, `lagSeconds`, `resolution`, `retainedFrom`, `sampling`, `source`, `states`, `total`, `unit` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `zone` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Time window | at most 24 hours |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-metrics` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `resolution` | yes | `"minute"`, `"hour"` |
| `series` | yes | `"http-status"` |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resolution": "hour",
  "series": "http-status",
  "target": "ref_example-zone00000000",
  "v": 1,
  "window": {
    "from": "2026-01-01T00:00:00.000Z",
    "to": "2026-01-01T02:00:00.000Z"
  }
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "completeness": "complete",
    "items": [
      {
        "at": "2026-01-01T00:00:00.000Z",
        "groups": [
          {
            "name": "2xx",
            "value": 12
          }
        ],
        "sampleInterval": 1,
        "state": "measured",
        "value": 12
      }
    ],
    "resolution": "hour",
    "sampling": {
      "method": "adaptive",
      "state": "unknown"
    },
    "source": {
      "dataset": "httpRequestsAdaptiveGroups",
      "queryId": "http-status-by-hour"
    },
    "states": {
      "measured": 1,
      "no-rows": 0,
      "not-retained": 0,
      "open": 0,
      "unknown": 0
    },
    "unit": "requests"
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

### `metrics.query/outcomes`

How the requests to one Worker ended.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `metrics.read-worker-outcomes-hour/default`, `metrics.read-worker-outcomes-limits/default`, `metrics.read-worker-outcomes-minute/default` |
| Answers with | one object. added by the broker: `at`, `groups`, `state`, `value`. next to the list: `completeness`, `lagSeconds`, `resolution`, `retainedFrom`, `sampling`, `source`, `states`, `total`, `unit` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `worker` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Time window | at most 24 hours |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-metrics` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `resolution` | yes | `"minute"`, `"hour"` |
| `series` | yes | `"outcomes"` |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resolution": "hour",
  "series": "outcomes",
  "target": "ref_example-worker000000",
  "v": 1,
  "window": {
    "from": "2026-01-01T00:00:00.000Z",
    "to": "2026-01-01T02:00:00.000Z"
  }
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "completeness": "complete",
    "items": [
      {
        "at": "2026-01-01T00:00:00.000Z",
        "groups": [
          {
            "name": "success",
            "value": 12
          }
        ],
        "state": "measured",
        "value": 12
      }
    ],
    "resolution": "hour",
    "sampling": {
      "method": "adaptive",
      "state": "unknown"
    },
    "source": {
      "dataset": "workersInvocationsAdaptive",
      "queryId": "worker-outcomes-by-hour"
    },
    "states": {
      "measured": 1,
      "no-rows": 0,
      "not-retained": 0,
      "open": 0,
      "unknown": 0
    },
    "unit": "requests"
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

### `metrics.query/queue-backlog`

How full one queue is now, with earlier looks of this session. Values are approximate.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `metrics.read-queue/default` |
| Answers with | one object. added by the broker: `at`, `bytes`, `oldestAgeSeconds`, `state`, `value`. next to the list: `completeness`, `lagSeconds`, `sampling`, `source`, `states`, `unit` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `queue` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-metrics` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `series` | yes | `"queue-backlog"` |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "series": "queue-backlog",
  "target": "ref_example-queue0000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "completeness": "complete",
    "items": [
      {
        "at": "2026-01-01T00:00:00.000Z",
        "bytes": 1024,
        "oldestAgeSeconds": 30,
        "state": "measured",
        "value": 5
      }
    ],
    "sampling": {
      "method": "none",
      "state": "approximate"
    },
    "source": {
      "dataset": "queue-metrics",
      "queryId": "queue-now"
    },
    "states": {
      "measured": 1,
      "no-rows": 0,
      "not-retained": 0,
      "open": 0,
      "unknown": 0
    },
    "unit": "messages"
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

### `metrics.query/requests`

Requests to one Worker.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `metrics.read-worker-requests-hour/default`, `metrics.read-worker-requests-limits/default`, `metrics.read-worker-requests-minute/default` |
| Answers with | one object. added by the broker: `at`, `state`, `value`. next to the list: `completeness`, `lagSeconds`, `resolution`, `retainedFrom`, `sampling`, `source`, `states`, `total`, `unit` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `worker` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Time window | at most 24 hours |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-metrics` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `resolution` | yes | `"minute"`, `"hour"` |
| `series` | yes | `"requests"` |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resolution": "hour",
  "series": "requests",
  "target": "ref_example-worker000000",
  "v": 1,
  "window": {
    "from": "2026-01-01T00:00:00.000Z",
    "to": "2026-01-01T02:00:00.000Z"
  }
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "completeness": "complete",
    "items": [
      {
        "at": "2026-01-01T00:00:00.000Z",
        "state": "measured",
        "value": 12
      }
    ],
    "resolution": "hour",
    "sampling": {
      "method": "adaptive",
      "state": "unknown"
    },
    "source": {
      "dataset": "workersInvocationsAdaptive",
      "queryId": "worker-requests-by-hour"
    },
    "states": {
      "measured": 1,
      "no-rows": 0,
      "not-retained": 0,
      "open": 0,
      "unknown": 0
    },
    "unit": "requests"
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

### `metrics.query/security-events`

Security events of one zone by action. Counts only, never single events.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `metrics.read-security-actions-hour/default`, `metrics.read-security-actions-limits/default`, `metrics.read-security-actions-minute/default` |
| Answers with | one object. added by the broker: `at`, `groups`, `sampleInterval`, `state`, `value`. next to the list: `completeness`, `lagSeconds`, `resolution`, `retainedFrom`, `sampling`, `source`, `states`, `total`, `unit` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one project. Targets: `zone` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Time window | at most 24 hours |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `local-metrics` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `resolution` | yes | `"minute"`, `"hour"` |
| `series` | yes | `"security-events"` |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "resolution": "hour",
  "series": "security-events",
  "target": "ref_example-zone00000000",
  "v": 1,
  "window": {
    "from": "2026-01-01T00:00:00.000Z",
    "to": "2026-01-01T02:00:00.000Z"
  }
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "completeness": "complete",
    "items": [
      {
        "at": "2026-01-01T00:00:00.000Z",
        "groups": [
          {
            "name": "block",
            "value": 2
          }
        ],
        "sampleInterval": 1,
        "state": "measured",
        "value": 2
      }
    ],
    "resolution": "hour",
    "sampling": {
      "method": "adaptive",
      "state": "unknown"
    },
    "source": {
      "dataset": "firewallEventsAdaptiveGroups",
      "queryId": "security-actions-by-hour"
    },
    "states": {
      "measured": 1,
      "no-rows": 0,
      "not-retained": 0,
      "open": 0,
      "unknown": 0
    },
    "unit": "events"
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

### `usage.inspect/anomaly`

Compare the usage of this project with earlier windows of the same length.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `alerts`, `amount`, `attribution`, `basis`, `billingPeriod`, `bound`, `coverage`, `currency`, `hasUnallocated`, `kind`, `lagMs`, `lines`, `period`, `unknownLines` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one project. Targets: `project` |
| Effect | `none` |
| Pages | none |
| Time window | at most 24 hours |
| Limits | 0 calls, 20000 ms, 0 bytes for one answer. Rate class `local-usage` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 93, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"anomaly"` |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

A request:

```json
{
  "kind": "anomaly",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-project00000",
  "v": 1,
  "window": {
    "from": "2026-01-01T00:00:00.000Z",
    "to": "2026-01-02T00:00:00.000Z"
  }
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "alerts": [],
    "attribution": "none",
    "basis": "measured",
    "bound": "unknown",
    "coverage": "missing",
    "hasUnallocated": false,
    "kind": "anomaly",
    "lines": [],
    "period": {
      "from": "2026-01-01T00:00:00.000Z",
      "to": "2026-01-02T00:00:00.000Z"
    },
    "unknownLines": 1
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

### `usage.inspect/estimate`

Estimate the cost of this project from dated public prices. Not a bill.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `alerts`, `amount`, `attribution`, `basis`, `billingPeriod`, `bound`, `coverage`, `currency`, `hasUnallocated`, `kind`, `lagMs`, `lines`, `period`, `unknownLines` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one project. Targets: `project` |
| Effect | `none` |
| Pages | none |
| Time window | at most 744 hours |
| Limits | 0 calls, 20000 ms, 0 bytes for one answer. Rate class `local-usage` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 93, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"estimate"` |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

A request:

```json
{
  "kind": "estimate",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-project00000",
  "v": 1,
  "window": {
    "from": "2026-01-01T00:00:00.000Z",
    "to": "2026-01-02T00:00:00.000Z"
  }
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "alerts": [],
    "attribution": "none",
    "basis": "estimated",
    "bound": "unknown",
    "coverage": "missing",
    "hasUnallocated": false,
    "kind": "estimate",
    "lines": [],
    "period": {
      "from": "2026-01-01T00:00:00.000Z",
      "to": "2026-01-02T00:00:00.000Z"
    },
    "unknownLines": 1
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

### `usage.inspect/history`

Show what was billed for this project in one billing period.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `alerts`, `amount`, `attribution`, `basis`, `billingPeriod`, `bound`, `coverage`, `currency`, `hasUnallocated`, `kind`, `lagMs`, `lines`, `period`, `unknownLines` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one project. Targets: `project` |
| Effect | `none` |
| Pages | none |
| Time window | at most 744 hours |
| Limits | 0 calls, 20000 ms, 0 bytes for one answer. Rate class `local-usage` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 93, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"history"` |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

A request:

```json
{
  "kind": "history",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-project00000",
  "v": 1,
  "window": {
    "from": "2026-01-01T00:00:00.000Z",
    "to": "2026-01-02T00:00:00.000Z"
  }
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "alerts": [],
    "attribution": "none",
    "basis": "billed",
    "bound": "unknown",
    "coverage": "missing",
    "hasUnallocated": false,
    "kind": "history",
    "lines": [],
    "period": {
      "from": "2026-01-01T00:00:00.000Z",
      "to": "2026-01-02T00:00:00.000Z"
    },
    "unknownLines": 1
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

### `usage.inspect/usage`

Show the measured units of this project. No prices.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `alerts`, `amount`, `attribution`, `basis`, `billingPeriod`, `bound`, `coverage`, `currency`, `hasUnallocated`, `kind`, `lagMs`, `lines`, `period`, `unknownLines` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one project. Targets: `project` |
| Effect | `none` |
| Pages | none |
| Time window | at most 744 hours |
| Limits | 0 calls, 20000 ms, 0 bytes for one answer. Rate class `local-usage` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 93, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `kind` | yes | `"usage"` |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

A request:

```json
{
  "kind": "usage",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-project00000",
  "v": 1,
  "window": {
    "from": "2026-01-01T00:00:00.000Z",
    "to": "2026-01-02T00:00:00.000Z"
  }
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "alerts": [],
    "attribution": "resource",
    "basis": "measured",
    "bound": "unknown",
    "coverage": "missing",
    "hasUnallocated": false,
    "kind": "usage",
    "lines": [],
    "period": {
      "from": "2026-01-01T00:00:00.000Z",
      "to": "2026-01-02T00:00:00.000Z"
    },
    "unknownLines": 1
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

## Changes and jobs

| Tool | Status | Purpose | Issue |
| --- | --- | --- | --- |
| `change.plan` | offline | Turn an intent into a plan, without any call. | [89](https://github.com/Scenographist/model/issues/89) |
| `change.validate` | offline | Check that a plan still holds. | [89](https://github.com/Scenographist/model/issues/89) |
| `job.get` | offline | Show the state of a job. | [100](https://github.com/Scenographist/model/issues/100) |
| `job.cancel` | offline | Cancel a job that was not sent. | [100](https://github.com/Scenographist/model/issues/100) |
| `remediation.plan` | planned, not available | Propose a repair for a person to review. | [107](https://github.com/Scenographist/model/issues/107) |

### `change.plan/configure`

Plan to configure one resource. The plan changes nothing and allows nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `action`, `afterDigest`, `approvals`, `artifactDigest`, `beforeDigest`, `changeCount`, `changeDigest`, `changes`, `dispatch`, `estimatedCost`, `expiry`, `kind`, `planDigest`, `policyRevision`, `preconditions`, `reasons`, `ref`, `risk`, `rollbackRef`, `scopeRef`, `status` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `d1`, `queue`, `queue-consumer`, `r2`, `worker`, `zone` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-plan` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 89, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `action` | yes | `"configure"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `desiredRef` | yes | reference |
| `kind` | yes | `"d1.database"`, `"queue"`, `"queue.consumer"`, `"r2.bucket"`, `"worker.secret"`, `"worker.settings"`, `"zone.setting"` |
| `ownerRef` | yes | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "action": "configure",
  "desiredRef": "ref_want-6ff570e81d19c0df210116aae5511fe92313aade",
  "kind": "d1.database",
  "ownerRef": "ref_owner-456d07786cdc6594117e954633138b0a0ea95d53",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
  "target": "ref_example-target000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "action": "configure",
    "afterDigest": "3ca542696b313d84dcd03661ffd6f2032c9b6f074e8bf40a4d8e5ab8a6b6f508",
    "approvals": 1,
    "beforeDigest": "6db7d803e74f1ffa7d8f5adc0bf95b3e15bf4c8373fffadf546227cc6c6742cb",
    "changeCount": 1,
    "changeDigest": "12ea12eace7d655f471ce55e34f89b1b77a3d9d05a445ca82877dd2235beaa51",
    "changes": [
      {
        "at": "/name",
        "change": "replace"
      }
    ],
    "dispatch": "executor",
    "estimatedCost": {
      "amount": "0.00",
      "currency": "USD"
    },
    "expiry": "2026-01-01T00:15:00.000Z",
    "kind": "d1.database",
    "planDigest": "64879f7d6b960a01909762d911a32d4582c20010c5641ee90278b644a9e3b525",
    "policyRevision": "823412d1eacb67956220e532959f0104603057c88704863ca38e7cd188fda812",
    "preconditions": [
      "state-digest",
      "owner-claim",
      "policy-revision",
      "price-revision"
    ],
    "reasons": [
      "kind-d"
    ],
    "ref": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
    "risk": "D",
    "rollbackRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
    "scopeRef": "ref_acct-0b224a0116af5c9b1368c8fa6d566de147672331",
    "status": "change"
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

### `change.plan/create`

Plan to create one resource. The plan changes nothing and allows nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `action`, `afterDigest`, `approvals`, `artifactDigest`, `beforeDigest`, `changeCount`, `changeDigest`, `changes`, `dispatch`, `estimatedCost`, `expiry`, `kind`, `planDigest`, `policyRevision`, `preconditions`, `reasons`, `ref`, `risk`, `rollbackRef`, `scopeRef`, `status` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `d1`, `dns-record`, `durable-object`, `kv`, `queue`, `queue-consumer`, `r2`, `route`, `ruleset`, `worker-build` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-plan` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 89, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `action` | yes | `"create"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `desiredRef` | yes | reference |
| `kind` | yes | `"d1.database"`, `"dns.record"`, `"do.namespace"`, `"kv.namespace"`, `"queue"`, `"queue.consumer"`, `"r2.bucket"`, `"waf.rule"`, `"worker.build"`, `"worker.route"` |
| `ownerRef` | yes | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "action": "create",
  "desiredRef": "ref_want-6ff570e81d19c0df210116aae5511fe92313aade",
  "kind": "d1.database",
  "ownerRef": "ref_owner-456d07786cdc6594117e954633138b0a0ea95d53",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
  "target": "ref_example-target000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "action": "create",
    "afterDigest": "2d7ec3e4bd84eecd643119044139fd8ac19a7d0a7a0a5d878de8d4bba3c770fd",
    "approvals": 1,
    "beforeDigest": "6db7d803e74f1ffa7d8f5adc0bf95b3e15bf4c8373fffadf546227cc6c6742cb",
    "changeCount": 1,
    "changeDigest": "12ea12eace7d655f471ce55e34f89b1b77a3d9d05a445ca82877dd2235beaa51",
    "changes": [
      {
        "at": "",
        "change": "add"
      }
    ],
    "dispatch": "executor",
    "estimatedCost": {
      "amount": "0.00",
      "currency": "USD"
    },
    "expiry": "2026-01-01T00:15:00.000Z",
    "kind": "d1.database",
    "planDigest": "64879f7d6b960a01909762d911a32d4582c20010c5641ee90278b644a9e3b525",
    "policyRevision": "823412d1eacb67956220e532959f0104603057c88704863ca38e7cd188fda812",
    "preconditions": [
      "state-digest",
      "owner-claim",
      "policy-revision",
      "price-revision"
    ],
    "reasons": [
      "kind-d"
    ],
    "ref": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
    "risk": "D",
    "rollbackRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
    "scopeRef": "ref_acct-0b224a0116af5c9b1368c8fa6d566de147672331",
    "status": "change"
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

### `change.plan/delete`

Plan to delete one resource. The plan changes nothing and allows nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `action`, `afterDigest`, `approvals`, `artifactDigest`, `beforeDigest`, `changeCount`, `changeDigest`, `changes`, `dispatch`, `estimatedCost`, `expiry`, `kind`, `planDigest`, `policyRevision`, `preconditions`, `reasons`, `ref`, `risk`, `rollbackRef`, `scopeRef`, `status` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `d1`, `kv`, `queue`, `r2` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-plan` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 89, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `action` | yes | `"delete"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `desiredRef` | yes | reference |
| `kind` | yes | `"d1.database"`, `"kv.namespace"`, `"queue"`, `"r2.bucket"` |
| `ownerRef` | yes | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "action": "delete",
  "desiredRef": "ref_want-6ff570e81d19c0df210116aae5511fe92313aade",
  "kind": "d1.database",
  "ownerRef": "ref_owner-456d07786cdc6594117e954633138b0a0ea95d53",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
  "target": "ref_example-target000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "action": "delete",
    "afterDigest": "266c52e2c3aaf4614b429026313a71509436f9556b131cb664ef4a00788e2edd",
    "approvals": 2,
    "beforeDigest": "6db7d803e74f1ffa7d8f5adc0bf95b3e15bf4c8373fffadf546227cc6c6742cb",
    "changeCount": 1,
    "changeDigest": "12ea12eace7d655f471ce55e34f89b1b77a3d9d05a445ca82877dd2235beaa51",
    "changes": [
      {
        "at": "",
        "change": "remove"
      }
    ],
    "dispatch": "executor",
    "estimatedCost": {
      "amount": "0.00",
      "currency": "USD"
    },
    "expiry": "2026-01-01T00:15:00.000Z",
    "kind": "d1.database",
    "planDigest": "64879f7d6b960a01909762d911a32d4582c20010c5641ee90278b644a9e3b525",
    "policyRevision": "823412d1eacb67956220e532959f0104603057c88704863ca38e7cd188fda812",
    "preconditions": [
      "state-digest",
      "owner-claim",
      "policy-revision",
      "price-revision"
    ],
    "reasons": [
      "deletion"
    ],
    "ref": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
    "risk": "X",
    "rollbackRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
    "scopeRef": "ref_acct-0b224a0116af5c9b1368c8fa6d566de147672331",
    "status": "change"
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

### `change.plan/deploy`

Plan to deploy one resource. The plan changes nothing and allows nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `action`, `afterDigest`, `approvals`, `artifactDigest`, `beforeDigest`, `changeCount`, `changeDigest`, `changes`, `dispatch`, `estimatedCost`, `expiry`, `kind`, `planDigest`, `policyRevision`, `preconditions`, `reasons`, `ref`, `risk`, `rollbackRef`, `scopeRef`, `status` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `pages-deployment`, `worker-deployment` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-plan` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 89, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `action` | yes | `"deploy"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `desiredRef` | yes | reference |
| `kind` | yes | `"pages.deployment"`, `"worker.deployment"` |
| `ownerRef` | yes | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "action": "deploy",
  "desiredRef": "ref_want-6ff570e81d19c0df210116aae5511fe92313aade",
  "kind": "pages.deployment",
  "ownerRef": "ref_owner-456d07786cdc6594117e954633138b0a0ea95d53",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
  "target": "ref_example-target000000",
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
    "approvals": 1,
    "beforeDigest": "6db7d803e74f1ffa7d8f5adc0bf95b3e15bf4c8373fffadf546227cc6c6742cb",
    "changeCount": 1,
    "changeDigest": "12ea12eace7d655f471ce55e34f89b1b77a3d9d05a445ca82877dd2235beaa51",
    "changes": [
      {
        "at": "/name",
        "change": "replace"
      }
    ],
    "dispatch": "executor",
    "estimatedCost": {
      "amount": "0.00",
      "currency": "USD"
    },
    "expiry": "2026-01-01T00:15:00.000Z",
    "kind": "pages.deployment",
    "planDigest": "64879f7d6b960a01909762d911a32d4582c20010c5641ee90278b644a9e3b525",
    "policyRevision": "823412d1eacb67956220e532959f0104603057c88704863ca38e7cd188fda812",
    "preconditions": [
      "state-digest",
      "owner-claim",
      "policy-revision",
      "price-revision"
    ],
    "reasons": [
      "kind-d"
    ],
    "ref": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
    "risk": "D",
    "rollbackRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
    "scopeRef": "ref_acct-0b224a0116af5c9b1368c8fa6d566de147672331",
    "status": "change"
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

Plan to rollback one resource. The plan changes nothing and allows nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `action`, `afterDigest`, `approvals`, `artifactDigest`, `beforeDigest`, `changeCount`, `changeDigest`, `changes`, `dispatch`, `estimatedCost`, `expiry`, `kind`, `planDigest`, `policyRevision`, `preconditions`, `reasons`, `ref`, `risk`, `rollbackRef`, `scopeRef`, `status` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `pages-deployment`, `worker-deployment` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-plan` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 89, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `action` | yes | `"rollback"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `desiredRef` | yes | reference |
| `kind` | yes | `"pages.deployment"`, `"worker.deployment"` |
| `ownerRef` | yes | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "action": "rollback",
  "desiredRef": "ref_want-6ff570e81d19c0df210116aae5511fe92313aade",
  "kind": "pages.deployment",
  "ownerRef": "ref_owner-456d07786cdc6594117e954633138b0a0ea95d53",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
  "target": "ref_example-target000000",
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
    "approvals": 1,
    "beforeDigest": "6db7d803e74f1ffa7d8f5adc0bf95b3e15bf4c8373fffadf546227cc6c6742cb",
    "changeCount": 1,
    "changeDigest": "12ea12eace7d655f471ce55e34f89b1b77a3d9d05a445ca82877dd2235beaa51",
    "changes": [
      {
        "at": "/name",
        "change": "replace"
      }
    ],
    "dispatch": "executor",
    "estimatedCost": {
      "amount": "0.00",
      "currency": "USD"
    },
    "expiry": "2026-01-01T00:15:00.000Z",
    "kind": "pages.deployment",
    "planDigest": "64879f7d6b960a01909762d911a32d4582c20010c5641ee90278b644a9e3b525",
    "policyRevision": "823412d1eacb67956220e532959f0104603057c88704863ca38e7cd188fda812",
    "preconditions": [
      "state-digest",
      "owner-claim",
      "policy-revision",
      "price-revision"
    ],
    "reasons": [
      "kind-d"
    ],
    "ref": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
    "risk": "D",
    "rollbackRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
    "scopeRef": "ref_acct-0b224a0116af5c9b1368c8fa6d566de147672331",
    "status": "change"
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

### `change.plan/update`

Plan to update one resource. The plan changes nothing and allows nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `action`, `afterDigest`, `approvals`, `artifactDigest`, `beforeDigest`, `changeCount`, `changeDigest`, `changes`, `dispatch`, `estimatedCost`, `expiry`, `kind`, `planDigest`, `policyRevision`, `preconditions`, `reasons`, `ref`, `risk`, `rollbackRef`, `scopeRef`, `status` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `access-policy`, `d1`, `dns-record`, `durable-object`, `route`, `ruleset`, `worker-build`, `worker-version` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-plan` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 89, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `action` | yes | `"update"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `desiredRef` | yes | reference |
| `kind` | yes | `"access.policy"`, `"d1.migrations"`, `"dns.record"`, `"do.namespace"`, `"waf.rule"`, `"worker.build"`, `"worker.route"`, `"worker.version"` |
| `ownerRef` | yes | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "action": "update",
  "desiredRef": "ref_want-6ff570e81d19c0df210116aae5511fe92313aade",
  "kind": "access.policy",
  "ownerRef": "ref_owner-456d07786cdc6594117e954633138b0a0ea95d53",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
  "target": "ref_example-target000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "action": "update",
    "afterDigest": "1628eea4bf71b35140c4bd3a9e46c43cc15488aae5cf6a27802c3ef349483c8d",
    "approvals": 1,
    "beforeDigest": "6db7d803e74f1ffa7d8f5adc0bf95b3e15bf4c8373fffadf546227cc6c6742cb",
    "changeCount": 1,
    "changeDigest": "12ea12eace7d655f471ce55e34f89b1b77a3d9d05a445ca82877dd2235beaa51",
    "changes": [
      {
        "at": "/name",
        "change": "replace"
      }
    ],
    "dispatch": "executor",
    "estimatedCost": {
      "amount": "0.00",
      "currency": "USD"
    },
    "expiry": "2026-01-01T00:15:00.000Z",
    "kind": "access.policy",
    "planDigest": "64879f7d6b960a01909762d911a32d4582c20010c5641ee90278b644a9e3b525",
    "policyRevision": "823412d1eacb67956220e532959f0104603057c88704863ca38e7cd188fda812",
    "preconditions": [
      "state-digest",
      "owner-claim",
      "policy-revision",
      "price-revision"
    ],
    "reasons": [
      "kind-d"
    ],
    "ref": "ref_plan-48ea4ca7c00783c2feba6615bc268a82da536b35",
    "risk": "D",
    "rollbackRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
    "scopeRef": "ref_acct-0b224a0116af5c9b1368c8fa6d566de147672331",
    "status": "change"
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

### `change.validate/configure`

Say whether a plan to configure a resource would be made, and why not. It changes nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `problems`, `reason`, `valid` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `d1`, `queue`, `queue-consumer`, `r2`, `worker`, `zone` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-plan` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 89, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `action` | yes | `"configure"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `desiredRef` | yes | reference |
| `kind` | yes | `"d1.database"`, `"queue"`, `"queue.consumer"`, `"r2.bucket"`, `"worker.secret"`, `"worker.settings"`, `"zone.setting"` |
| `ownerRef` | yes | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "action": "configure",
  "desiredRef": "ref_want-6ff570e81d19c0df210116aae5511fe92313aade",
  "kind": "d1.database",
  "ownerRef": "ref_owner-456d07786cdc6594117e954633138b0a0ea95d53",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
  "target": "ref_example-target000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "problems": [],
    "valid": true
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

### `change.validate/create`

Say whether a plan to create a resource would be made, and why not. It changes nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `problems`, `reason`, `valid` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `d1`, `dns-record`, `durable-object`, `kv`, `queue`, `queue-consumer`, `r2`, `route`, `ruleset`, `worker-build` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-plan` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 89, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `action` | yes | `"create"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `desiredRef` | yes | reference |
| `kind` | yes | `"d1.database"`, `"dns.record"`, `"do.namespace"`, `"kv.namespace"`, `"queue"`, `"queue.consumer"`, `"r2.bucket"`, `"waf.rule"`, `"worker.build"`, `"worker.route"` |
| `ownerRef` | yes | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "action": "create",
  "desiredRef": "ref_want-6ff570e81d19c0df210116aae5511fe92313aade",
  "kind": "d1.database",
  "ownerRef": "ref_owner-456d07786cdc6594117e954633138b0a0ea95d53",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
  "target": "ref_example-target000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "problems": [],
    "valid": true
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

### `change.validate/delete`

Say whether a plan to delete a resource would be made, and why not. It changes nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `problems`, `reason`, `valid` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `d1`, `kv`, `queue`, `r2` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-plan` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 89, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `action` | yes | `"delete"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `desiredRef` | yes | reference |
| `kind` | yes | `"d1.database"`, `"kv.namespace"`, `"queue"`, `"r2.bucket"` |
| `ownerRef` | yes | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "action": "delete",
  "desiredRef": "ref_want-6ff570e81d19c0df210116aae5511fe92313aade",
  "kind": "d1.database",
  "ownerRef": "ref_owner-456d07786cdc6594117e954633138b0a0ea95d53",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
  "target": "ref_example-target000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "problems": [],
    "valid": true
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

### `change.validate/deploy`

Say whether a plan to deploy a resource would be made, and why not. It changes nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `problems`, `reason`, `valid` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `pages-deployment`, `worker-deployment` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-plan` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 89, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `action` | yes | `"deploy"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `desiredRef` | yes | reference |
| `kind` | yes | `"pages.deployment"`, `"worker.deployment"` |
| `ownerRef` | yes | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "action": "deploy",
  "desiredRef": "ref_want-6ff570e81d19c0df210116aae5511fe92313aade",
  "kind": "pages.deployment",
  "ownerRef": "ref_owner-456d07786cdc6594117e954633138b0a0ea95d53",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
  "target": "ref_example-target000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "problems": [],
    "valid": true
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

### `change.validate/rollback`

Say whether a plan to rollback a resource would be made, and why not. It changes nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `problems`, `reason`, `valid` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `pages-deployment`, `worker-deployment` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-plan` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 89, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `action` | yes | `"rollback"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `desiredRef` | yes | reference |
| `kind` | yes | `"pages.deployment"`, `"worker.deployment"` |
| `ownerRef` | yes | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "action": "rollback",
  "desiredRef": "ref_want-6ff570e81d19c0df210116aae5511fe92313aade",
  "kind": "pages.deployment",
  "ownerRef": "ref_owner-456d07786cdc6594117e954633138b0a0ea95d53",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
  "target": "ref_example-target000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "problems": [],
    "valid": true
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

### `change.validate/update`

Say whether a plan to update a resource would be made, and why not. It changes nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `problems`, `reason`, `valid` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `access-policy`, `d1`, `dns-record`, `durable-object`, `route`, `ruleset`, `worker-build`, `worker-version` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-plan` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 89, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `action` | yes | `"update"` |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `desiredRef` | yes | reference |
| `kind` | yes | `"access.policy"`, `"d1.migrations"`, `"dns.record"`, `"do.namespace"`, `"waf.rule"`, `"worker.build"`, `"worker.route"`, `"worker.version"` |
| `ownerRef` | yes | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "action": "update",
  "desiredRef": "ref_want-6ff570e81d19c0df210116aae5511fe92313aade",
  "kind": "access.policy",
  "ownerRef": "ref_owner-456d07786cdc6594117e954633138b0a0ea95d53",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_snap-d5de3bafff792641a6169dda86724588cf72475c",
  "target": "ref_example-target000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "problems": [],
    "valid": true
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

### `job.cancel/default`

Stop a job that was not sent yet. It never undoes a change that was already sent.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | the job records of the broker. Nothing is sent |
| Answers with | one object. added by the broker: `progress`, `receiptRef`, `ref`, `retryAfterMs`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `D`, preview `D`, production `D` |
| Approval | development `development-grant`, preview `development-grant`, production `development-grant` |
| Scope | one project. Targets: `job` |
| Effect | `write` |
| Pages | none |
| Limits | 0 calls, 10000 ms, 0 bytes for one answer. Rate class `local-jobs` |
| Retries | never |
| Repeating it | `single-use-ledger` |
| Errors | `DENIED`, `INVALID`, `STALE`, `UNAVAILABLE`, `UNKNOWN` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 100, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `jobRef` | yes | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "jobRef": "ref_example-job000000000",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-job000000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "progress": 100,
    "ref": "ref_example-job000000000",
    "state": "cancelled"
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

### `job.get/default`

Show the state of a job that this agent started.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | the job records of the broker. Nothing is sent |
| Answers with | one object. added by the broker: `progress`, `receiptRef`, `ref`, `retryAfterMs`, `state` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `job` |
| Effect | `read` |
| Pages | none |
| Limits | 0 calls, 10000 ms, 0 bytes for one answer. Rate class `local-jobs` |
| Retries | never |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `STALE`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 100, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `jobRef` | yes | reference |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "jobRef": "ref_example-job000000000",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-job000000000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "progress": 75,
    "ref": "ref_example-job000000000",
    "retryAfterMs": 2000,
    "state": "verifying"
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

## Not in a family yet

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

### `metrics.read-http-status-hour/default`

Read http-status by hour for one target.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `http-status-by-hour` |
| Filled in from | variable `from`: `request.window.from`, variable `to`: `request.window.to`, variable `zoneTag`: `zone.id` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Analytics Read on the zone |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | none |
| Time window | at most 24 hours |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

### `metrics.read-http-status-limits/default`

Read how much of the data behind http-status may be asked for.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `http-status-limits` |
| Filled in from | variable `zoneTag`: `zone.id` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Analytics Read on the zone |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `metrics.read-http-status-minute/default`

Read http-status by minute for one target.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `http-status-by-minute` |
| Filled in from | variable `from`: `request.window.from`, variable `to`: `request.window.to`, variable `zoneTag`: `zone.id` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Analytics Read on the zone |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | none |
| Time window | at most 24 hours |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

### `metrics.read-queue/default`

Read how full one assigned queue is now.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/queues/{queue_id}/metrics` |
| Filled in from | path `account_id`: `account.id`, path `queue_id`: `target.id` |
| Answers with | one object. from the provider: `seen` (`/backlog_count`, ref) |
| Credential | `account-token` |
| Candidate permissions | Queues Metadata Read on the account, Queues Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `queue` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `queues-read` |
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

### `metrics.read-security-actions-hour/default`

Read security-actions by hour for one target.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `security-actions-by-hour` |
| Filled in from | variable `from`: `request.window.from`, variable `to`: `request.window.to`, variable `zoneTag`: `zone.id` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Analytics Read on the zone |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | none |
| Time window | at most 24 hours |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

### `metrics.read-security-actions-limits/default`

Read how much of the data behind security-actions may be asked for.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `security-actions-limits` |
| Filled in from | variable `zoneTag`: `zone.id` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Analytics Read on the zone |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `metrics.read-security-actions-minute/default`

Read security-actions by minute for one target.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `security-actions-by-minute` |
| Filled in from | variable `from`: `request.window.from`, variable `to`: `request.window.to`, variable `zoneTag`: `zone.id` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Analytics Read on the zone |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | none |
| Time window | at most 24 hours |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

### `metrics.read-worker-cpu-hour/default`

Read worker-cpu by hour for one target.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `worker-cpu-by-hour` |
| Filled in from | variable `accountTag`: `account.id`, variable `from`: `request.window.from`, variable `scriptName`: `target.name`, variable `to`: `request.window.to` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Account Analytics Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Time window | at most 24 hours |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

### `metrics.read-worker-cpu-limits/default`

Read how much of the data behind worker-cpu may be asked for.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `worker-cpu-limits` |
| Filled in from | variable `accountTag`: `account.id` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Account Analytics Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `metrics.read-worker-cpu-minute/default`

Read worker-cpu by minute for one target.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `worker-cpu-by-minute` |
| Filled in from | variable `accountTag`: `account.id`, variable `from`: `request.window.from`, variable `scriptName`: `target.name`, variable `to`: `request.window.to` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Account Analytics Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Time window | at most 24 hours |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

### `metrics.read-worker-outcomes-hour/default`

Read worker-outcomes by hour for one target.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `worker-outcomes-by-hour` |
| Filled in from | variable `accountTag`: `account.id`, variable `from`: `request.window.from`, variable `scriptName`: `target.name`, variable `to`: `request.window.to` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Account Analytics Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Time window | at most 24 hours |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

### `metrics.read-worker-outcomes-limits/default`

Read how much of the data behind worker-outcomes may be asked for.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `worker-outcomes-limits` |
| Filled in from | variable `accountTag`: `account.id` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Account Analytics Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `metrics.read-worker-outcomes-minute/default`

Read worker-outcomes by minute for one target.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `worker-outcomes-by-minute` |
| Filled in from | variable `accountTag`: `account.id`, variable `from`: `request.window.from`, variable `scriptName`: `target.name`, variable `to`: `request.window.to` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Account Analytics Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Time window | at most 24 hours |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

### `metrics.read-worker-requests-hour/default`

Read worker-requests by hour for one target.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `worker-requests-by-hour` |
| Filled in from | variable `accountTag`: `account.id`, variable `from`: `request.window.from`, variable `scriptName`: `target.name`, variable `to`: `request.window.to` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Account Analytics Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Time window | at most 24 hours |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

### `metrics.read-worker-requests-limits/default`

Read how much of the data behind worker-requests may be asked for.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `worker-requests-limits` |
| Filled in from | variable `accountTag`: `account.id` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Account Analytics Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |

### `metrics.read-worker-requests-minute/default`

Read worker-requests by minute for one target.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | the reviewed GraphQL document `worker-requests-by-minute` |
| Filled in from | variable `accountTag`: `account.id`, variable `from`: `request.window.from`, variable `scriptName`: `target.name`, variable `to`: `request.window.to` |
| Answers with | one object. from the provider: `seen` (`/viewer`, ref) |
| Credential | `account-token` |
| Candidate permissions | Account Analytics Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `worker` |
| Effect | `read` |
| Pages | none |
| Time window | at most 24 hours |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `graphql-read` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | github.com/cloudflare/cloudflare-docs fundamentals/api/reference/permissions.mdx, read on 2026-12-24, from the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |

### `state.query-d1-migration-table/default`

Ask whether the migration table exists, with one constant statement.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `POST /accounts/{account_id}/d1/database/{database_id}/query`, with the reviewed body `d1-migration-table` |
| Filled in from | path `account_id`: `account.id`, path `database_id`: `target.id` |
| Answers with | a list, from `/0/results`. from the provider: `seen` (`/name`, ref) |
| Credential | `account-token` |
| Candidate permissions | D1 Read on the account |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `d1` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `d1-query` |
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

### `state.query-d1-migrations/default`

Read the names of applied migrations, with one constant statement.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `POST /accounts/{account_id}/d1/database/{database_id}/query`, with the reviewed body `d1-migrations` |
| Filled in from | path `account_id`: `account.id`, path `database_id`: `target.id` |
| Answers with | a list, from `/0/results`. from the provider: `seen` (`/name`, ref) |
| Credential | `account-token` |
| Candidate permissions | D1 Read on the account |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `d1` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `d1-query` |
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

### `state.query-d1-schema/default`

Read names and definitions of schema objects, with one constant statement.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `POST /accounts/{account_id}/d1/database/{database_id}/query`, with the reviewed body `d1-schema` |
| Filled in from | path `account_id`: `account.id`, path `database_id`: `target.id` |
| Answers with | a list, from `/0/results`. from the provider: `seen` (`/name`, ref) |
| Credential | `account-token` |
| Candidate permissions | D1 Read on the account |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `d1` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `d1-query` |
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

### `state.read-consumers/default`

Read the consumers of one queue.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/queues/{queue_id}/consumers` |
| Filled in from | path `account_id`: `account.id`, path `queue_id`: `target.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/consumer_id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Queues Metadata Read on the account, Queues Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `queue` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `queues-read` |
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

### `state.read-keys/default`

List key metadata under one approved prefix.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/storage/kv/namespaces/{namespace_id}/keys` |
| Filled in from | path `account_id`: `account.id`, path `namespace_id`: `parent.id`, query `prefix`: `target.name` |
| Answers with | a list, from `/`. from the provider: `seen` (`/name`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers KV Storage Read on the account |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `kv` |
| Effect | `read` |
| Pages | by provider cursor, the provider gives at most 100 records at a time, and 10 pages are the most |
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

### `state.read-objects/default`

List object headers under one approved prefix.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/r2/buckets/{bucket_name}/objects` |
| Filled in from | path `account_id`: `account.id`, path `bucket_name`: `parent.name`, query `prefix`: `target.name` |
| Answers with | a list, from `/`. from the provider: `seen` (`/key`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers R2 Storage Bucket Item Read on the account, Workers R2 Storage Read on the account |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `r2` |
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
| Scope | one zone. Targets: `worker` |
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

## Words for them

These are not tools and cannot be called.

| You say | You mean | Available |
| --- | --- | --- |
| list zones | `inventory.list/zone` | yes |
| list Workers | `inventory.list/worker` | yes |
| Worker details | `worker.inspect` | yes |
| database schema | `state.inspect` | yes |
| bucket and namespace metadata | `state.inspect` | yes |
| DNS records | `controls.inspect` | no |
| firewall rules | `controls.inspect` | no |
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
