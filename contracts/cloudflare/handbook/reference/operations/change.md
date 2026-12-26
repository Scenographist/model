# Operations of `change`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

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
