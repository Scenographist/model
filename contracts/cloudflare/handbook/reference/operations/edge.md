# Operations of `edge`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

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
