# Operations of `controls`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

### `controls.inspect/access`

Show the assigned Access applications of one account and their policies in order, without identities.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `controls.read-access-apps/default`, `controls.read-access-policies/default` |
| Answers with | one object. added by the broker: `admits`, `alias`, `appType`, `decision`, `excludes`, `policies`, `policyCoverage`, `position`, `reasons`, `ref`, `requires`, `shared`, `state`, `target`, `type`. next to the list: `parts`, `snapshotRef`, `target` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `account` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `controls` |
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
| `view` | yes | `"access"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-account00000",
  "v": 1,
  "view": "access"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "alias": "admin",
        "appType": "self_hosted",
        "policies": 1,
        "policyCoverage": "complete",
        "reasons": [],
        "ref": "ref_example-access-app00",
        "state": "observed",
        "target": "ref_example-access-app00",
        "type": "access-app"
      },
      {
        "admits": [
          "email_domain"
        ],
        "decision": "allow",
        "excludes": [],
        "position": 1,
        "reasons": [],
        "ref": "ref_example-access-policy",
        "requires": [],
        "shared": "no",
        "state": "observed",
        "target": "ref_example-access-app00",
        "type": "access-policy"
      }
    ],
    "parts": [
      {
        "coverage": "complete",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "source": "access-apps"
      }
    ],
    "snapshotRef": "ref_example-snapshot0000",
    "target": "ref_example-account00000"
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

### `controls.inspect/apiShield`

Show which assigned API operations one zone has in API Shield.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `controls.read-api-operations/default` |
| Answers with | one object. added by the broker: `alias`, `changedAt`, `reasons`, `ref`, `state`, `target`, `type`, `verb`. next to the list: `parts`, `snapshotRef`, `target` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `controls` |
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
| `view` | yes | `"apiShield"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-zone00000000",
  "v": 1,
  "view": "apiShield"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "alias": "create-project",
        "changedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-api-operation",
        "state": "observed",
        "target": "ref_example-api-operation",
        "type": "api-operation",
        "verb": "POST"
      },
      {
        "reasons": [
          "not-read"
        ],
        "ref": "ref_example-api-enforcement",
        "state": "unknown",
        "target": "ref_example-zone00000000",
        "type": "api-enforcement"
      }
    ],
    "parts": [
      {
        "coverage": "complete",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "source": "api-operations"
      }
    ],
    "snapshotRef": "ref_example-snapshot0000",
    "target": "ref_example-zone00000000"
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

### `controls.inspect/dns`

Show type and proxy state of the assigned DNS records of one zone. Names and values are left out.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `controls.read-dns/default` |
| Answers with | one object. added by the broker: `alias`, `changedAt`, `proxied`, `reasons`, `recordType`, `ref`, `state`, `target`, `type`. next to the list: `parts`, `snapshotRef`, `target` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `controls` |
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
| `view` | yes | `"dns"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-zone00000000",
  "v": 1,
  "view": "dns"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "alias": "www",
        "changedAt": "2026-01-01T00:00:00.000Z",
        "proxied": true,
        "reasons": [],
        "recordType": "CNAME",
        "ref": "ref_example-dns-www00000",
        "state": "observed",
        "target": "ref_example-dns-www00000",
        "type": "dns-record"
      }
    ],
    "parts": [
      {
        "coverage": "complete",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "source": "dns"
      }
    ],
    "snapshotRef": "ref_example-snapshot0000",
    "target": "ref_example-zone00000000"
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

### `controls.inspect/gateway`

Show the assigned Gateway rules of one account in their order, without expressions.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `controls.read-gateway-rules/default` |
| Answers with | one object. added by the broker: `action`, `alias`, `applies`, `conditions`, `enabled`, `filters`, `position`, `reasons`, `ref`, `state`, `target`, `type`. next to the list: `parts`, `snapshotRef`, `target` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `account` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `controls` |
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
| `view` | yes | `"gateway"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-account00000",
  "v": 1,
  "view": "gateway"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "action": "block",
        "alias": "block-malware",
        "applies": "always",
        "conditions": [
          "traffic"
        ],
        "enabled": "yes",
        "filters": [
          "dns"
        ],
        "position": 1,
        "reasons": [],
        "ref": "ref_example-gateway-rule",
        "state": "observed",
        "target": "ref_example-gateway-rule",
        "type": "gateway-rule"
      }
    ],
    "parts": [
      {
        "coverage": "complete",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "source": "gateway-rules"
      }
    ],
    "snapshotRef": "ref_example-snapshot0000",
    "target": "ref_example-account00000"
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

### `controls.inspect/tls`

Show the TLS mode and the lowest TLS version of one zone, and what is not known about its certificate.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `controls.read-min-tls-version/default`, `controls.read-ssl/default` |
| Answers with | one object. added by the broker: `reasons`, `ref`, `state`, `target`, `type`, `value`. next to the list: `parts`, `snapshotRef`, `target` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `controls` |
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
| `view` | yes | `"tls"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-zone00000000",
  "v": 1,
  "view": "tls"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "reasons": [],
        "ref": "ref_example-tls-mode0000",
        "state": "observed",
        "target": "ref_example-zone00000000",
        "type": "tls-mode",
        "value": "strict"
      },
      {
        "reasons": [],
        "ref": "ref_example-tls-minimum0",
        "state": "observed",
        "target": "ref_example-zone00000000",
        "type": "tls-minimum",
        "value": "1.2"
      },
      {
        "reasons": [
          "not-read"
        ],
        "ref": "ref_example-certificate0",
        "state": "unknown",
        "target": "ref_example-zone00000000",
        "type": "certificate"
      }
    ],
    "parts": [
      {
        "coverage": "complete",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "source": "ssl"
      }
    ],
    "snapshotRef": "ref_example-snapshot0000",
    "target": "ref_example-zone00000000"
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

### `controls.inspect/waf`

Show the firewall phases of one zone and the rules of assigned rulesets in their order, without expressions.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | these operations: `controls.read-ruleset/default`, `controls.read-rulesets/default` |
| Answers with | one object. added by the broker: `action`, `enabled`, `matches`, `overrides`, `parent`, `parentRef`, `phase`, `position`, `reasons`, `ref`, `rules`, `rulesetRef`, `skips`, `state`, `target`, `type`. next to the list: `parts`, `snapshotRef`, `target` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 30 calls, 15000 ms, 262144 bytes for one answer. Rate class `controls` |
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
| `view` | yes | `"waf"` |

A request:

```json
{
  "requestId": "00000000-0000-4000-8000-000000000001",
  "target": "ref_example-zone00000000",
  "v": 1,
  "view": "waf"
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "items": [
      {
        "phase": "http_ratelimit",
        "reasons": [],
        "ref": "ref_example-phase0000000",
        "rules": 1,
        "rulesetRef": "ref_example-ruleset00000",
        "state": "observed",
        "target": "ref_example-ruleset00000",
        "type": "waf-phase"
      },
      {
        "action": "block",
        "enabled": "yes",
        "matches": "some",
        "phase": "http_ratelimit",
        "position": 1,
        "reasons": [],
        "ref": "ref_example-rule00000000",
        "state": "observed",
        "target": "ref_example-ruleset00000",
        "type": "waf-rule"
      }
    ],
    "parts": [
      {
        "coverage": "complete",
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "source": "rulesets"
      }
    ],
    "snapshotRef": "ref_example-snapshot0000",
    "target": "ref_example-zone00000000"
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

### `controls.read-access-apps/default`

Read the Access applications of one assigned account.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/access/apps` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Access: Apps and Policies Read on the account |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `account` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 100 records at a time, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `access-read` |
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

### `controls.read-access-policies/default`

Read the policies of one assigned Access application.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/access/apps/{app_id}/policies` |
| Filled in from | path `account_id`: `account.id`, path `app_id`: `target.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Access: Apps and Policies Read on the account |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `access-app` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 100 records at a time, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `access-read` |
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

### `controls.read-api-operations/default`

Read the API Shield operations of one assigned zone.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /zones/{zone_id}/api_gateway/operations` |
| Filled in from | path `zone_id`: `zone.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/operation_id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Domain API Gateway Read on the zone |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 50 records at a time, also for a higher `limit`, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `api-gateway-read` |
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

### `controls.read-dns/default`

Read the DNS records of one assigned zone.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /zones/{zone_id}/dns_records` |
| Filled in from | path `zone_id`: `zone.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | DNS Read on the zone |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | by page number, the provider gives at most 100 records at a time, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `dns-read` |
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

### `controls.read-gateway-rules/default`

Read the Gateway rules of one assigned account.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /accounts/{account_id}/gateway/rules` |
| Filled in from | path `account_id`: `account.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Zero Trust Read on the account |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `account` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `gateway-read` |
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

### `controls.read-min-tls-version/default`

Read the zone setting min tls version.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /zones/{zone_id}/settings/min_tls_version` |
| Filled in from | path `zone_id`: `zone.id` |
| Answers with | one object. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Zone Settings Read on the zone |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `zones-read` |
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

### `controls.read-ruleset/default`

Read the rules of one assigned ruleset.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /zones/{zone_id}/rulesets/{ruleset_id}` |
| Filled in from | path `ruleset_id`: `target.id`, path `zone_id`: `zone.id` |
| Answers with | one object. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Zone WAF Read on the zone |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one zone. Targets: `ruleset` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `rulesets-read` |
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

### `controls.read-rulesets/default`

Read which rulesets one assigned zone has, without their rules.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /zones/{zone_id}/rulesets` |
| Filled in from | path `zone_id`: `zone.id` |
| Answers with | a list, from `/`. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Zone WAF Read on the zone |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | by provider cursor, the provider gives at most 50 records at a time, also for a higher `limit`, and 10 pages are the most |
| Limits | 30 calls, 15000 ms, 1048576 bytes for one answer. Rate class `rulesets-read` |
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

### `controls.read-ssl/default`

Read the zone setting ssl.

|  |  |
| --- | --- |
| Status | Internal: other operations use it |
| Asks | `GET /zones/{zone_id}/settings/ssl` |
| Filled in from | path `zone_id`: `zone.id` |
| Answers with | one object. from the provider: `seen` (`/id`, ref) |
| Credential | `account-token` |
| Candidate permissions | Zone Settings Read on the zone |
| Risk | development `R`, preview `R`, production `R` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one zone. Targets: `zone` |
| Effect | `read` |
| Pages | none |
| Limits | 3 calls, 15000 ms, 1048576 bytes for one answer. Rate class `zones-read` |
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
