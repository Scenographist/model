# Cloudflare MCP server

Issue #94. A local MCP server that offers a short list of typed Cloudflare operations to an agent. **It runs on invented data only.** It has no Cloudflare access, no network and no credential.

## Start it

```
node src/cloudflare/mcp/server/main.ts --profile fixture-stage
```

The two profiles, `fixture-stage` and `fixture-gallery`, are separate projects. The server reads and writes MCP messages on standard input and output. It exits with status 2 if the arguments differ from the line above, or if its environment holds a Cloudflare credential.

## What happens to a call

1. The session must exist, be unexpired and not be revoked.
2. The call counts against the budget: 120 calls a minute, 8 provider calls at once. These are for one connection. With a `BudgetPort`, all connections of a project share a second budget.
3. The tool must be registered and offered to this session. Hidden and unknown names get the same answer. A list shows only the variants that the session may use.
4. The input must fit a closed schema. Text that looks like a credential is refused and not repeated.
5. Policy decides on this operation, its variant and this target. Listing the tool earlier has no influence.
6. The decision is stored. If that fails, nothing is sent.
7. The session and policy are checked once more, then the broker is called with a deadline.
8. The session and policy are checked again. The answer is cleaned, checked against its schema and recorded. An answer that does not fit is dropped whole.

A port that does not answer cannot hold a call: policy and provider share the deadline of the call, and each audit write gets 5 seconds more. An audit store that answers later than that can hold a decision without an outcome. Nothing was sent for it.

A read that times out may be retried. An operation that may have changed something ends as `unknown` and is never offered for retry. Operations with an effect stay `unavailable` until the job manager of #100 is connected.

## Examples

A read (`inventory_list`), shortened:

```json
{ "v": 1, "requestId": "…", "status": "ok", "data": { "items": [] }, "evidenceRefs": ["ref_…"], "observedAt": "2026-01-01T00:00:00.000Z", "warnings": ["simulated"], "auditId": "ref_…" }
```

The same tool with a target of the other project:

```json
{ "v": 1, "requestId": "…", "status": "denied", "evidenceRefs": [], "observedAt": "2026-01-01T00:00:00.000Z", "warnings": [], "auditId": "ref_…", "error": { "code": "DENIED", "retryable": false } }
```

`contracts/cloudflare/mcp/server/transcript.json` holds a whole conversation.

## Protocol

| Client opens with | Versions | Behaviour |
| --- | --- | --- |
| A version in `_meta` on each request | 2026-07-28 | Nothing is remembered between requests |
| `initialize` | 2025-11-25, 2025-06-18 | One handshake for each process |

- Refused, failed and invalid calls are tool results with `isError: true`. An unknown or hidden name is the JSON-RPC error `-32602`, as the specification asks.
- `structuredContent` holds the result. `content` repeats it as JSON text for clients that read only text.
- Dots in operation names become underscores in tool names, because some model APIs refuse dots.
- A cancelled request gets no answer. Its audit record is still closed.
- Several clients drop a tool whose input schema has a choice at the top. So a tool with variants announces one plain object, and the exact variant is checked here.
- Resources, prompts, sampling, elicitation and tasks are not offered.

## Ports for other issues

All are in `src/cloudflare/mcp/server/contract.ts`.

| Port | Owner | Now |
| --- | --- | --- |
| `Operation` list | #73 | `launch.ts` starts five fixture tools. `fromCatalog` reads the real catalogue |
| `SessionPort` and the profile | #75 | Two fixed profiles in `launch.ts`. The real sessions of #83 through `server/host.ts` |
| `BrokerPort.call(envelope, session, signal)` | #72 | Real broker, policy and ledger through `server/host.ts` ([host](host.md)) |
| `PolicyPort.authorize(session, action)` | #83 | As above. `action.refs` lists every handle in the input besides the target. Policy must refuse one of another project |
| `AuditPort.decide` and `finish` | #84 | As above |
| `EffectPort.submit` | #100 | The job manager. All four executors run as jobs ([hosted](../changes/hosted.md)). Without it a change is `unavailable` |
| `BudgetPort.take` and `hold` | #75 | `profileBudget` in `server/host.ts`. It counts over all sessions of one process |

The real parts run offline on a simulated provider. The program that a client starts, `launch.ts`, still serves the fixture.

Each error code belongs to one status, as in #73: `INVALID`, `DENIED` and `STALE` are `denied`; `UNAVAILABLE`, `THROTTLED` and `TIMEOUT` are `unavailable`; `PROVIDER` is `failed`; `UNKNOWN` is `unknown`. Warnings on a refused input name the rule and the field, such as `input-range-page-limit`.

The broker decides again and keeps its own record. Its audit reference is in `evidenceRefs`; `auditId` is the decision made here.

`compileRegistry` refuses operations with free-form inputs such as `url`, `sql`, `script`, `token` or `accountId`, names such as `execute`, and strings or lists without a limit. A profile pins the digest of the reviewed operations, so a changed description or schema stops the start.

## Limits

- An unreadable message has no id, so its error has none. The 2025-06-18 schema has no form for that; the newer versions do.
- Cleaning uses a list of patterns. It cannot recognise every secret. Closed output schemas are the main protection.
- The server cannot tell to which project an item in an answer belongs. The broker must return only the session's own.
- A client is told about a changed policy or a revoked session, not about a session that runs out. Its next call is refused.
- A single-response channel does not advertise or send list-change notifications. A new `tools/list` call always reflects the current policy.
- Audit records of the fixture are lost when the process ends. #84 must provide a durable store.
- The launcher checks for credentials by variable name. It is not a sandbox. #106 owns isolation.
- The scene MCP service of the product is a different service with user accounts and scene tools. Nothing here reads it, imports it or shares its tokens.

## Rollback

Nothing starts this server by itself. Revert the commit, or delete the four `mcp/server` folders and this file.

## Separate clients

Each client starts a process of its own, which serves one profile. `tests/cloudflare/mcp/server/sessions.test.ts` runs two at once with their own clients: each sees its own tools and project, a reference or page cursor of the other gives nothing, and one that ends does not touch the other. The same file checks that the connector and the model runtime import nothing of each other's permissions: a grant for a model says nothing about Cloudflare, and the other way round.
