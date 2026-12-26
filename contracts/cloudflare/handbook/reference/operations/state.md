# Operations of `state`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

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

### `state.inspect/publicAccess`

Say whether anybody can read one bucket on its r2.dev address or on custom domains. Shows no address, and calls none.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `state.read-bucket-development-url/default`, `state.read-bucket-domains/default` |
| Answers with | one object. added by the broker: `developmentUrl`, `domains`, `domainsKnown`, `target` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `r2` |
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
| `view` | yes | `"publicAccess"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-r20000000000",
  "v": 1,
  "view": "publicAccess"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "developmentUrl": "off",
    "domains": [
      {
        "domainRef": "ref_example-bucket-domain",
        "enabled": "yes",
        "zoneRef": "ref_example-zone00000000",
        "zoneState": "assigned"
      }
    ],
    "domainsKnown": true,
    "target": "ref_example-r20000000000"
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

### `state.read-bucket-development-url/default`

Read whether one bucket is public on its r2.dev address.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/r2/buckets/{bucket_name}/domains/managed` |
| Filled in from | path `account_id`: `account.id`, path `bucket_name`: `target.name` |
| Answers with | one object. from the provider: `seen` (`/enabled`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers R2 Storage Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `r2` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `r2-read` |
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

### `state.read-bucket-domains/default`

Read which custom domains make one bucket public.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/r2/buckets/{bucket_name}/domains/custom` |
| Filled in from | path `account_id`: `account.id`, path `bucket_name`: `target.name` |
| Answers with | a list, from `/domains`. from the provider: `seen` (`/domain`, ref) |
| Credential | `account-token` |
| Candidate permissions | Workers R2 Storage Read on the account |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one account. Targets: `r2` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `r2-read` |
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
