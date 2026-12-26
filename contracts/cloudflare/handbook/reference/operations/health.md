# Operations of `health`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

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
