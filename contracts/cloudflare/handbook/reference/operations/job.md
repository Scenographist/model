# Operations of `job`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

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
