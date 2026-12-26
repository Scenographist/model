# Operations of `metrics`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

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
| Answers with | one object. added by the broker: `at`, `denominator`, `numerator`, `state`, `value`. next to the list: `completeness`, `lagSeconds`, `resolution`, `retainedFrom`, `sampling`, `source`, `states`, `total`, `totalOf`, `unit` |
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
| Answers with | one object. added by the broker: `at`, `state`, `value`. next to the list: `completeness`, `lagSeconds`, `resolution`, `retainedFrom`, `sampling`, `source`, `states`, `total`, `totalOf`, `unit` |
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
| Answers with | one object. added by the broker: `at`, `groups`, `sampleInterval`, `state`, `value`. next to the list: `completeness`, `lagSeconds`, `resolution`, `retainedFrom`, `sampling`, `source`, `states`, `total`, `totalOf`, `unit` |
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
| Answers with | one object. added by the broker: `at`, `groups`, `state`, `value`. next to the list: `completeness`, `lagSeconds`, `resolution`, `retainedFrom`, `sampling`, `source`, `states`, `total`, `totalOf`, `unit` |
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
| Answers with | one object. added by the broker: `at`, `state`, `value`. next to the list: `completeness`, `lagSeconds`, `resolution`, `retainedFrom`, `sampling`, `source`, `states`, `total`, `totalOf`, `unit` |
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
| Answers with | one object. added by the broker: `at`, `groups`, `sampleInterval`, `state`, `value`. next to the list: `completeness`, `lagSeconds`, `resolution`, `retainedFrom`, `sampling`, `source`, `states`, `total`, `totalOf`, `unit` |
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
