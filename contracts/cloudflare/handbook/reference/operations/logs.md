# Operations of `logs`

Generated from every fragment in this checkout. Do not edit it: change the fragment and generate it again.

[All operations, and how to read this](../handbook.md)

### `logs.query/default`

List typed error events of one Worker from a reviewed query. Never shows message text.

|  |  |
| --- | --- |
| Status | **Not available**: switched off by its owner |
| Reason | The provider lists groups that only read beside ones that also write. Nobody has verified which one is enough, or granted it. |
| Asks | `POST /accounts/{account_id}/workers/observability/telemetry/query`, with the reviewed body `telemetry-events` |
| Filled in from | path `account_id`: `account.id`, body `from`: `request.window.from`, body `template`: `request.enum.templateId`, body `to`: `request.window.to` |
| Answers with | a list, from `/events/events`. from the provider: `ref` (`/id`, ref). added by the broker: `at`, `basis`, `code`, `correlationRef`, `kind`, `resourceRef`, `versionRef` |
| Credential | `account-token` |
| Candidate permissions | Workers Observability Write on the account |
| Risk | development `S`, preview `S`, production `S` |
| Approval | development `sensitive-grant`, preview `sensitive-grant`, production `sensitive-grant` |
| Scope | one account. Targets: `project` |
| Effect | `read` |
| Pages | everything in one answer, shown in pages, the provider gives at most 100 records at a time, and one page is the most |
| Time window | at most 24 hours |
| Limits | 3 calls, 20000 ms, 1048576 bytes for one answer. Rate class `telemetry` |
| Retries | at most 2, after `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Repeating it | `safe-read` |
| Errors | `DENIED`, `INVALID`, `PARTIAL`, `PROVIDER`, `STALE`, `THROTTLED`, `TIMEOUT`, `UNAVAILABLE` |
| Audit | `actor`, `approvalRef`, `costBasis`, `decision`, `durationMs`, `environment`, `inputDigest`, `operation`, `policyRevision`, `project`, `providerRequestId`, `resultDigest`, `retryCount`, `rollbackRef`, `targetAlias`, `timestamps` |
| Source | Scenographist/model issue 92, read on 2026-12-24, not confirmed by the provider |

| Field | Required | Value |
| --- | --- | --- |
| `correlationRef` | no | reference |
| `deadlineMs` | no | whole number, 100 to 30000 |
| `page` | no | object (`cursor` optional: cursor; `limit` optional: whole number, 1 to 100) |
| `requestId` | yes | request id |
| `resourceRef` | yes | reference |
| `target` | yes | reference |
| `templateId` | yes | `"worker-errors"`, `"http-errors"`, `"d1-errors"`, `"by-correlation"` |
| `v` | yes | `1` |
| `window` | yes | object (`from`: UTC time; `to`: UTC time) |
