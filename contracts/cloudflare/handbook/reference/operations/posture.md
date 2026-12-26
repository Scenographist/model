# Operations of `posture`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

### `posture.assess/default`

Compare one captured posture with a reviewed baseline. Gives findings with their evidence, and changes nothing.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `assessmentRef`, `baselineRef`, `exceptions`, `findings`, `snapshotRef`, `summary` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-posture` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `STALE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 95, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `baselineRef` | yes | reference |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `exceptionsRef` | no | reference |
| `requestId` | yes | request id |
| `snapshotRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "baselineRef": "ref_example-baseline0000",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "snapshotRef": "ref_example-posture00000",
  "target": "ref_example-project00000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "assessmentRef": "ref_example-assessment00",
    "baselineRef": "ref_example-baseline0000",
    "exceptions": {
      "rejected": [],
      "state": "none"
    },
    "findings": [
      {
        "classification": "deviation",
        "conditions": [
          "mode-flexible"
        ],
        "confidence": "high",
        "coverage": "complete",
        "evidenceRefs": [
          "ref_example-snapshot0000"
        ],
        "expiry": "2026-01-01T01:00:00.000Z",
        "impact": "Traffic can be read or changed between visitors, Cloudflare and the origin.",
        "limitations": [
          "The setting was read. No connection was tried, and the certificate of the origin was not looked at.",
          "Rules that change the mode for some requests are not read."
        ],
        "observedAt": "2026-01-01T00:00:00.000Z",
        "reasons": [],
        "ref": "ref_example-finding00000",
        "remediation": {
          "proposal": {
            "action": "configure",
            "kind": "zone.setting",
            "needs": [
              "desiredRef",
              "snapshotRef",
              "ownerRef"
            ],
            "targetRef": "ref_example-zone00000000",
            "tool": "change.plan"
          },
          "step": "Plan the approved mode. First check that the origin has a certificate that this mode accepts."
        },
        "ruleId": "tls-mode",
        "ruleRef": "ref_rule-tls-mode-v1",
        "ruleVersion": 1,
        "severity": "critical",
        "source": "controls.inspect/tls",
        "targetRef": "ref_example-zone00000000",
        "verification": "Run controls.inspect with the view tls again, capture, assess with the same baseline, and compare."
      }
    ],
    "snapshotRef": "ref_example-posture00000",
    "summary": [
      {
        "accepted": 0,
        "deviations": 1,
        "missing": 0,
        "passed": 0,
        "ruleId": "tls-mode",
        "ruleRef": "ref_rule-tls-mode-v1",
        "ruleVersion": 1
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

### `posture.compare/default`

Say what became of the deviations of one rule between two assessments. Missing evidence never counts as a fix.

|  |  |
| --- | --- |
| Status | Offline: works with made-up data only |
| Asks | nothing. It is worked out locally |
| Answers with | one object. added by the broker: `changes`, `passed`, `ruleRef`, `verdict`, `why` |
| Credential | none |
| Candidate permissions | none |
| Risk | development `L`, preview `L`, production `L` |
| Approval | development `none`, preview `none`, production `none` |
| Scope | one project. Targets: `project` |
| Effect | `none` |
| Pages | none |
| Limits | 0 calls, 5000 ms, 0 bytes for one answer. Rate class `local-posture` |
| Retries | never |
| Repeating it | `local-digest` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `STALE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 95, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `afterRef` | yes | reference |
| `beforeRef` | yes | reference |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `requestId` | yes | request id |
| `ruleRef` | yes | reference |
| `target` | yes | reference |
| `v` | yes | `1` |

A request:

```json
{
  "afterRef": "ref_example-assessment-b",
  "beforeRef": "ref_example-assessment-a",
  "requestId": "00000000-0000-4000-8000-000000000001",
  "ruleRef": "ref_rule-tls-mode-v1",
  "target": "ref_example-project00000",
  "v": 1
}
```

Its answer:

```json
{
  "auditId": "ref_example-audit0000000",
  "data": {
    "changes": [
      {
        "after": "pass",
        "before": "deviation",
        "reasons": [],
        "targetRef": "ref_example-zone00000000",
        "verdict": "fixed"
      }
    ],
    "passed": 1,
    "ruleRef": "ref_rule-tls-mode-v1",
    "verdict": "fixed",
    "why": []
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
