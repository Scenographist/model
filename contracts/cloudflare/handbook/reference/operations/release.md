# Operations of `release`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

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
