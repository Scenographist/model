# Operations of `identity`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

### `identity.inspect/permissions`

Show which attested permissions may be relied on, and why the others may not.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `active`, `aliases`, `blockedReasons`, `expiresAt`, `unknownGrants`, `verifiedGrants`, `view` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one project. Targets: `project` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 1000 ms, 0 bytes for one answer. Rate class `local-identity` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 75, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `view` | yes | `"permissions"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-project00000",
  "v": 1,
  "view": "permissions"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "active": true,
    "aliases": [
      {
        "alias": "alpha-stage",
        "kind": "project"
      }
    ],
    "blockedReasons": [],
    "expiresAt": "2026-01-01T01:00:00.000Z",
    "unknownGrants": [],
    "verifiedGrants": [
      {
        "expiresAt": "2026-01-11T00:00:00.000Z",
        "permissionGroup": "Workers Scripts Read",
        "scopeAlias": "main",
        "slot": "read"
      }
    ],
    "view": "permissions"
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

### `identity.inspect/profile`

Show what the installed project profile assigns, and whether reading is ready.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `active`, `aliases`, `blockedReasons`, `expiresAt`, `unknownGrants`, `verifiedGrants`, `view` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 1000 ms, 0 bytes for one answer. Rate class `local-identity` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 75, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `view` | yes | `"profile"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-project00000",
  "v": 1,
  "view": "profile"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "active": true,
    "aliases": [
      {
        "alias": "alpha-stage",
        "kind": "project"
      }
    ],
    "blockedReasons": [],
    "expiresAt": "2026-01-01T01:00:00.000Z",
    "unknownGrants": [],
    "verifiedGrants": [],
    "view": "profile"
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

### `identity.inspect/tokenHealth`

Show whether each credential slot works. This says nothing about permissions.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `active`, `aliases`, `blockedReasons`, `expiresAt`, `slots`, `unknownGrants`, `verifiedGrants`, `view` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one project. Targets: `project` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 1000 ms, 0 bytes for one answer. Rate class `local-identity` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `STALE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 75, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `target` | yes | reference |
| `v` | yes | `1` |
| `view` | yes | `"tokenHealth"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-project00000",
  "v": 1,
  "view": "tokenHealth"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "active": true,
    "aliases": [
      {
        "alias": "alpha-stage",
        "kind": "project"
      }
    ],
    "blockedReasons": [],
    "expiresAt": "2026-01-01T01:00:00.000Z",
    "slots": [
      {
        "checkedAt": "2026-01-01T00:00:00.000Z",
        "slot": "read",
        "state": "active"
      }
    ],
    "unknownGrants": [],
    "verifiedGrants": [],
    "view": "tokenHealth"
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
