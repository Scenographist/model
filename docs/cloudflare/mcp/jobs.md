# Cloudflare jobs

Issue #100. Changes run as jobs, because they can outlive the connection that asked for them. **Only an invented provider is connected.** Nothing here can reach Cloudflare.

## States

```
queued → reserved → sent → verifying → done | failed | unknown
   └────────┴→ cancelled-before-send
```

| State | Meaning |
| --- | --- |
| `queued` | Accepted and stored. Nothing was sent |
| `reserved` | A worker holds it and checks access again. Nothing was sent |
| `sent` | The request left. It cannot be taken back |
| `verifying` | The target is read to see whether the change arrived |
| `done` | The change was seen, and its receipt is stored. This is "completed" |
| `failed` | The provider definitely refused it |
| `unknown` | Nobody can say yet. It is never sent again and blocks other changes to its target |
| `cancelled-before-send` | It ended without being sent. In tool results the name is `cancelled`, as in #73 |

## Cancelling

`job.cancel` ends a job only before `sent`. Later it changes nothing: the answer keeps the real state and adds the warning `cancel-too-late`. Undoing a change is a new change with its own approval. Closing the connection cancels no job.

## Handles

A handle belongs to a project, an environment and an agent. It survives a new credential of the same agent, but a job that waits under an old credential is not sent under a new one. Cancelling needs the right to make the change itself, because it carries the same risk. It needs no new approval. Every read needs a live session and a fresh policy decision on the target of the job. A handle of someone else, an unknown one, an expired one and a revoked one get the same answer. The `target` of the call is the job itself, as in the catalogue of #73, or the resource that the job changes. After a reconnect the same agent continues with its job handle, and the job uses the new session at dispatch. Where approvals or plans belong to one session, as in #83, policy refuses such a dispatch and nothing is sent. The policy revision stays the one of the submission.

Sending the same `requestId` with the same input returns the same job. When that job ended before a restart or was forgotten, the answer is `STALE` with `already-submitted`, and nothing is sent. This also happens when the ledger stored the job too late for its answer. Such a job is cancelled, and its plan can be used under a new `requestId`. Other input under that id is refused.

A plan is carried out once, whatever the request id. Only a job that sent nothing gives its plan back.

## Before a job is sent

The worker needs a valid lease, a live session, an unchanged policy revision, a new policy decision, a stored audit record and a stored intent, in this order. After the last write, lease and session are checked and policy is asked again, because a stop may leave the revision unchanged. Nothing waits between that answer and the request. If one is missing, the job ends as `cancelled-before-send` and the reason is in its warnings.

## Leases and recovery

- A lease has a number that only rises, and is good for one worker. A replaced worker can neither send nor report.
- A lease that ends before sending puts the job back in the queue, at most three times.
- A lease that ends after sending is taken over for reading only.
- After a restart, jobs without a stored intent end. Jobs with one are only looked up, even if the request may never have left. So is a job that the audit ledger knows as sent although the queue does not, because the queue can be an older copy.
- A change that is not seen within the time limit is `unknown`, not `failed`, because it can show up late. Only proof from the audit ledger that it did not and cannot happen makes it `failed`. An operator can look again with `reconcileUnknown`.
- An outcome is shown, and its target is free, only when the receipt is stored. If that fails, the outcome is `unknown`, whatever was seen. A receipt that comes late still counts.
- Policy, audit and ledger get 5 seconds for each call. A store that hangs ends the step, not the worker.

The limits are in `contracts/cloudflare/mcp/jobs/states.json`. A full queue answers `THROTTLED` with `retryAfterMs`. Limits for each agent keep one agent from filling the queue or the memory. An agent keeps its 32 latest settled jobs, for one hour. `retryAfterMs` looks only at the agent's own jobs.

## Examples

A job that is done:

```json
{ "v": 1, "requestId": "…", "status": "ok", "data": { "ref": "ref_…", "state": "done", "progress": 100, "receiptRef": "ref_…" }, "evidenceRefs": ["ref_…", "ref_…"], "observedAt": "…", "warnings": ["job-done", "change-observed"], "auditId": "ref_…" }
```

`status: ok` only says that the job could be read. Look at `data.state`. `progress` counts steps and predicts no time.

The handle of another project:

```json
{ "v": 1, "requestId": "…", "status": "denied", "evidenceRefs": [], "observedAt": "…", "warnings": [], "auditId": "ref_…", "error": { "code": "DENIED", "retryable": false } }
```

| Situation | Error | Warning |
| --- | --- | --- |
| Queue full | `THROTTLED` | `queue-full` |
| Another change to this target is running | `STALE` | `target-busy` |
| An earlier change to this target is unresolved | `STALE` | `target-unresolved` |
| The plan was already carried out or tried | `STALE` | `plan-already-used` |
| Request id used with other input | `INVALID` | `input-request-id-reused` |
| The intent cannot be stored | `UNAVAILABLE` | `ledger-unavailable` |

## HTTP

`HttpChannel` is a contract for Streamable HTTP, not a service. A renewed token carries its session on with the same budget. Its mode is `off`, it has no listener, and tests call it with plain objects. The order of its checks and its status codes are in `contracts/cloudflare/mcp/jobs/http.json`. It serves only the 2026-07-28 revision, which has no session id. The caller's token is checked before the call and once more before the answer. Gateway, broker and audit never see it. A budget belongs to the session, so a new token brings no new budget.

Before anyone switches it on, these are needed:

1. A decision by the owner, and a security review by someone who did not write this.
2. A verifier for real tokens with key rotation and revocation. Tests use an invented one.
3. A host with TLS, request limits and its own identity, separate from the scene MCP service.
4. A durable ledger (#84) and broker isolation (#106).

## Ports

| Port | Owner | Now |
| --- | --- | --- |
| `LedgerPort`: `reserve`, `start`, `settle`, `open` | #84 | `JobJournal`, on the store of #84. See [host.md](host.md) |
| `EffectAdapter`: `send`, `readback`, `started` | #82, #96, #97 | Fixture |
| `PolicyPort`, `AuditPort` | #83, #84 | Fixtures of #94 |

## Limits

- A handle of #75 belongs to one session. `TargetPort` gives the lasting name behind it, so that two sessions cannot change one resource at the same time. A host may leave it out only where a handle means the same to every session.
- One process owns the jobs. Several processes would need leases inside the ledger.
- The input of a job lives in memory only. A restart ends jobs that were not sent; the agent must ask again.
- `applied` is as good as the readback of the adapter. An adapter must recognise its own change, not just the wanted value.

## Rollback

Nothing starts jobs by itself. Without this module the server of #94 answers changes with `unavailable`. Revert the commit, or delete the four `mcp/jobs` folders and this file.
