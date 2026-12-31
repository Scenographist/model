# Clients of the Cloudflare connector

Issue #101. All four clients in the parity suite are simulated. Separate recorded runs exercise the installed Claude Code and Codex programs against the local fixture, without a model turn.

## What is known

| Client | How it connects | State | What that rests on |
| --- | --- | --- | --- |
| Claude Code 2.1.358 | stdio | Program tested, no model (`tested-without-model`) | The installed program against the running fixture server. The script is `tests/cloudflare/mcp/clients/claude-code-run.mjs`, the record `contracts/cloudflare/mcp/clients/claude-code-run.v1.json` |
| Codex 0.172.0-alpha.2 | stdio | Program tested without a model for discovery and two reads (`tested-without-model`) | Network-isolated app-server probe at Model commit `9118f10a849f75f15d031fad2d3a1064d8cd8256`. Record: `contracts/cloudflare/mcp/clients/codex-run.v1.json` |
| Local MLX model | `ToolBridge`, no MCP | **Blocked.** Simulated only, mlx-lm and a model are not installed where this was built | Answer format in the source of mlx-lm 0.32.2. No model was loaded |
| Own orchestration | `Gateway.invoke` | Simulated only | Our own code |
| MCP TypeScript SDK 1.32.3 and 2.6.0 | stdio | SDK tested | Official libraries against the running fixture server. The script is `tests/cloudflare/mcp/clients/sdk-run.mjs`, the record `contracts/cloudflare/mcp/clients/sdk-runs.v1.json` |

The SDK runs show that the server speaks the protocol. They do not show that a program works. `verdict` in `compatibility.ts` says "tested" only for a run of the program itself, with version, day and method, and refuses a simulated run that names a version. A real run also needs the commit of the server and the digests of its script and record.

The SDK script needs packages that this repository does not have, so CI does not run it. The record holds the package versions and hashes, the commit of the server and what each client saw. The outcome is worked out from that. A test checks that the script is still the one that ran. Nothing proves that the record was not edited, so repeat the run to be sure. The first lines of the script say how.

## The run of Claude Code

```bash
unshare -rn node tests/cloudflare/mcp/clients/claude-code-run.mjs "$(readlink -f "$(command -v claude)")" 2026-12-26 contracts/cloudflare/mcp/clients/claude-code-run.v1.json
```

It needs a checkout without changes in `src` and in `jobs-server.mjs`. `unshare -rn` gives it a network with nothing but a loopback device, and the script stops without that, so nothing could leave the machine. It also stops where settings for the whole machine exist. The program starts with an empty home folder and no credential. A small local server answers in place of the model and asks for a fixed list of calls, so no model is called and nothing is spent.

Seen on 2026-12-26 with 2.1.358 on Linux and Node 22.24.0:

- It connects with the published settings as they are, and speaks protocol `2026-07-28` (`server/discover`, then `subscriptions/listen`).
- It offers the four tools of the profile. A read, its second page, a denial, an invalid input and a missing service arrive with the same facts that the server sent. The server got each call once.
- For a success it shows the model `structuredContent`, for an error the text block. Both hold the same.
- A tool that is not offered is refused by the program itself (`No such tool available`). The server never hears of it.

A second run starts `tests/cloudflare/mcp/clients/jobs-server.mjs`, the same server with the job manager of #100 and an invented provider:

- It submits a job, reads it while it waits and again when it is done. A second job is cancelled before it is sent. The provider got one request.
- A call that never answers ends in the program after its own limit (`MCP_TOOL_TIMEOUT`, three seconds here). It sends `notifications/cancelled`, and the server stops the call. The model reads a text of the program and no structured error, so it learns nothing about a possible effect. A change is therefore always a job here, and `job_get` says what became of it.
- When the session is revoked, the server says that the list has changed, and the program reads it again. A call after that gets `Unknown tool` and no data. This is a protocol error, so the model does not see the code `DENIED`, which the server sent in `data`.

The run covers this client version and platform. Model-selected tools and a stop initiated by a person still need separate evidence.

## The run of Codex

```bash
unshare -rn python3 tests/cloudflare/mcp/clients/codex-run.py "$(command -v codex)" /path/to/clean/model
```

Use the recorded Model commit for the fixture server. The harness requires an isolated Linux network namespace, uses an empty temporary Codex home, and loads the published launcher. The app-server negotiated MCP `2025-06-18` and listed four tools. It made exactly two inventory calls. The assigned synthetic project returned `ok` and the other synthetic project returned `DENIED` without data. Structured and text results matched for both calls.

Codex pagination, cancellation, revocation, and model-selected calls still need evidence from the program. The local MLX run still needs compatible hardware and an authorized model.

## The suite

`runSuite` holds fourteen conversations with each client on a fresh copy of the same invented account: discovery with and without jobs, reads, pages with a reconnect, invalid inputs, denials, a refused change, missing capabilities, a stop in time and a stop too late, an instruction in a name, an undeclared field, a job, and text instead of a call. It compares for each step:

- the meaning of the announced schemas (Codex writes a fixed value as `enum`, which means the same),
- the decision, status, error code, retry advice and warnings,
- a digest of the data and of the whole result, the evidence references and whether there is a next page,
- the audit reference **that the server stored**. A client that shows another one fails, also for tools that are not offered,
- how many decisions the server stored and how many requests reached the provider side. So a client that calls twice is noticed.

Clients can also agree on something wrong. So each answer is checked by itself: it must match the published output schema and name the request that was asked, its text and its structured form must say the same, `isError` must fit the status, and the listed tools must have the output schemas and annotations of the server. No client is right by its name: when one differs from the others, that one is named. If two stand against two, the direct one decides.

One difference is real and stays: for a tool that is not offered, Claude Code and Codex get a short protocol error, while the MLX bridge and a program get a whole result with status and retry advice. `modelReads` in `transcripts.json` lists these steps.

`transcripts.json` also says what each conversation `needs`. Without needs, the server that the templates start can hold it as published, and a test does that with a real process. `jobs` needs the job manager of #100, which that server does not have: there, `preview_toggle`, `job_get` and `job_cancel` are unknown tools. `prepared-account` needs an invented fault that only the suite can set.

A stopped call is judged by the record of the server, not by the client. Text instead of a call exists only for the bridge. For the other three clients that step is `not-applicable` and does not count as agreement.

An instruction in a resource name **arrives at the model as data**, because it is a valid name. Hidden characters are removed. Nothing follows from it here, but a model can still be misled, so names are never to be trusted.

Bytes differ by client and are measured, not compared. On the build machine, 700 simulated conversations for each client took at most 21 ms at p95, and the largest step was 5,015 bytes. The provider is invented, so this says nothing about real latency. Run `node src/cloudflare/mcp/clients/publish.ts --measure` to repeat it.

## Settings

Nothing here installs anything. Copy by hand:

- Claude Code: `contracts/cloudflare/mcp/clients/claude-code.mcp.json` as `.mcp.json` in the root of this repository. Start Claude Code there, because the path is relative.
- Codex: append `contracts/cloudflare/mcp/clients/codex.config.toml` to its `config.toml` and set `cwd`.

Both start the fixture server and hold no credential. The server needs none and refuses to start when it finds one for Cloudflare in its environment. If your shell has one, start the client from a shell without it. Codex passes only a short list of variables to a server (`rmcp-client/src/utils.rs`).

## A local model

```ts
const bridge = new ToolBridge({ gateway, toolSupport: true, maxResultBytes: 16_384 });
// Send bridge.tools() as `tools` to the chat endpoint, then:
const turn = await bridge.turn(answer.choices[0]);
if (turn.kind === 'results') messages.push(answer.choices[0].message, ...turn.messages);
```

- `toolSupport` is false for a model whose chat template has no tool calls. The bridge then abstains, and the model gets no tools.
- mlx-lm drops a call that it cannot parse, but still reports `finish_reason: tool_calls`. If no call is left, the bridge refuses with `call-lost`. If some are left, nobody can see the loss.
- A result that is too large for `maxResultBytes` is replaced by a note with its size, status, error code and job. It is never cut. The limit is at least 512 bytes. Small contexts are tested for the bridge only, not compared between clients.
- Other forms of call, such as `function_call` or content in parts, are refused as `malformed-call`.

## Text is not a call

Commands, scripts and tool calls written as text are never run or parsed, whatever client sends them. The bridge also labels such text `text-instead-of-call`, so that a program does not take it for an answer. The label comes from a pattern list over the first 20,000 characters and can miss some. The rule does not depend on it: there is no code that turns text into a call.

**This protects only the connector.** Claude Code and Codex have shells of their own. Whether they may run `wrangler` there is decided by their own permissions and by which credentials are on the machine, not here.

## Examples

The same read, as each client's model sees it: a `tools/call` result (Claude Code reads its `structuredContent`, or the text of an error, Codex always its `structuredContent`), or a `role: tool` message (MLX). All three hold:

```json
{ "v": 1, "requestId": "…", "status": "ok", "data": { "items": [] }, "evidenceRefs": ["ref_…"], "observedAt": "…", "warnings": ["simulated"], "auditId": "ref_…" }
```

A model answers with a script:

```json
{ "kind": "refused", "reason": "text-instead-of-call" }
```

## Real evidence, when it is allowed

Needed for each program: its version, a home folder without settings or credentials, the template above, a list of tools and one read, and the audit records of the server. Listing tools needs no model. A tool call by a hosted model sends the invented inventory to that provider and costs money, so it needs its own permission.

## Rollback

Nothing uses this by itself. Remove the settings from the client, then revert the commit or delete the four `mcp/clients` folders and this file.
