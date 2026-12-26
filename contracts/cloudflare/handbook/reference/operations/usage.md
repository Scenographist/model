# Operations of `usage`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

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
