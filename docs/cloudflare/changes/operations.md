# Operating changes

Runbooks for whoever looks after the change system, for #89 and #94 to #101. The
runbooks of the whole connector are in [the handbook](../handbook/runbooks.md).

**Only simulated operation exists.** No command here reaches Cloudflare, needs a
credential or changes anything outside of this checkout. A step that would need a
real account says so and has no command.

Each runbook names the test that walks through it. Run one like this:

```bash
node bin/run-tests.mjs tests/cloudflare/changes/hosted/state.test.ts
```

## First installation

1. Node 22.18 or newer, and the packages of the lock file:

   ```bash
   npm ci
   ```
2. The workspace is whole, without a network:

   ```bash
   npm run --silent cli -- doctor --offline --fixture
   ```

   Good: the answer holds `"code": "OK"`.
3. The policy engine, the ledger and all executors work together:

   ```bash
   node bin/run-tests.mjs tests/cloudflare/changes/hosted/state.test.ts tests/cloudflare/changes/hosted/edge.test.ts tests/cloudflare/changes/hosted/release.test.ts tests/cloudflare/changes/hosted/recovery.test.ts
   ```

Stop here. A profile for a real project needs the owner's sign-off (stage 2 in the handbook).

## Read-only configuration

1. Use a profile with grants for the `read` slot only. A write slot without a verified permission opens nothing, whatever the client asks.
2. The fixture server shows how a client sees it. The settings are in `contracts/cloudflare/mcp/clients/`, and they hold no credential.
3. Check what a role is offered, and that hidden tools fail when they are called directly:

   ```bash
   node bin/run-tests.mjs tests/cloudflare/mcp/host/host.test.ts tests/cloudflare/mcp/server/gateway.test.ts
   ```

Shown by: "a session is offered what the engine allows its role, and nothing that is disabled", "hidden and unknown tools look the same and never reach the broker".

## A permission fails

| Answer | Means | Do |
|---|---|---|
| `APPROVAL_REQUIRED` | Nobody signed this plan, or the approval has expired | Ask for a new approval |
| `GRANT_MISMATCH` | The caller named another approval | Name the one for this plan |
| `STATE_UNAVAILABLE` | The health of the token was not checked for five minutes, or the target cannot be read | Look at the regular token check first |
| `NOT_SENT` | No verified permission for the write, or a stop came in between | Look at the grants of the profile. Never widen a token to try |
| `REQUEST_INVALID` | Session, project and request do not belong together | Open a new session |

Nothing was sent in any of these cases.
Shown by: "a permission that nobody verified opens no credential, and then nothing was sent", "a token whose health nobody checked lately opens nothing, neither to look nor to change".

## A deployment was interrupted

1. Do not start it again. Start the process again with the same journals. A write that was on its way becomes `unknown`. `ReleaseDocuments.unfinished()` lists the releases and cases that have not ended.
2. Open the board, `HostedChanges.desk(...)`, and follow the next runbook for each case.
3. Then call the release tool again with the same plan. It goes on where the old process stopped. A step that is done answers `DUPLICATE` with its first outcome.
4. The remaining steps need a new approval, also when somebody had signed before. The policy engine keeps approvals in memory only, so they end with the process and the call answers `APPROVAL_REQUIRED`.

```bash
node bin/run-tests.mjs tests/cloudflare/changes/hosted/release.test.ts tests/cloudflare/changes/hosted/documents.test.ts
```

Shown by: "a crash at any write of a recovery sends nothing twice, and a new process brings it to its end", "a new process finds the release where the old one left it, and does not send again", "a set stops at a lost answer, keeps what was made, and goes on after a restart", "an approval ends with the process, and has to be given again".

## Nobody knows how a change ended

While such a case is open, every other change of the project gets `RECONCILE_FIRST`.

1. Practise first. This plays a whole case:

   ```bash
   node bin/run.mjs src/cloudflare/changes/reconcile/drill.ts
   ```
2. Read `desk.board()`. `next` says what to do: `look`, `wait`, `restore-read-access` or `person`.
3. Call `desk.look(session, auditId)`. It only reads. A look that shows the change, or its absence late enough, settles the case.
4. Never send the change again to find out.

Shown by: "a lost answer blocks the project until it was looked at, and nothing is sent twice", "the desk waits a day for a DNS change, and a person cannot say earlier that it did not happen".

## An operator settles a case

Only when `next` is `person`.

1. Look at the provider yourself, in its own console. It must not be the person who asked for the change (`OWN_CHANGE`).
2. Sign a statement with `auditId`, `unknownDigest`, the outcome and the `evidenceRef` of the newest look.
3. Give it to `desk.resolve(document)`. The table of refusals is in [reconciliation](reconciliation.md).
4. Keep the receipt. It is the same for everyone and after a restart.

```bash
node bin/run-tests.mjs tests/cloudflare/changes/reconcile/desk.test.ts
```

Shown by: "at the desk a person settles a change that somebody else overwrote, and then the project goes on", "a statement without fitting evidence settles nothing, and the refusal is on record".

## The target is not as the plan expects

`STALE_STATE`, `OTHER_RELEASE` or a word of a last check, such as `ROUTES_UNREADABLE`.

1. Nothing was sent. The approval is used up when the change was already reserved.
2. Find out who changed the target. The ledger shows whether it was this system.
3. Make a new plan from the state that is there now. Do not bring the old state back to make the old plan fit.

Shown by: "something around the record that changed after the review stops the write", "a deployment by somebody else after the approval stops the recovery at its last check".

## Plan a rollback

1. A release that was `verified` is the way back. Without one there is only a fix that goes forward.
2. Open a case with the purpose `rollback`. It lists the steps, frontend first, and the risks to confirm.
3. Each step is a plan of its own with an approval of its own. Whoever signs has read the risks.
4. Accepted is not healthy. The case ends as `verified` only after the numbers were good for the soak time.
5. A database is never rolled back here. `DATABASE_AHEAD` and `MIGRATION_DRIFT` go to the database owner.

```bash
node bin/run-tests.mjs tests/cloudflare/changes/recovery/incidents.test.ts
```

Shown by: "a rollback of a known release runs under policy, and is healthy only after somebody looked", "9. the database moved on: no Worker rollback, and nothing pretends to restore data".

## Get the audit record of a change

1. The answer of each call names its `auditId`. `ledger.entry(auditId)` gives the state, and `ledger.records` all lines of it.
2. `LedgerView.find(planRef)` finds it from the plan. A repair of an incident has a record that `recordProblems` compares with the ledger. `UNRECORDED` means that the ledger never saw it.
3. Records hold digests and references, no credentials and no provider text. The plan itself is in the plan store.
4. `retireBoth` ([host.md](../mcp/host.md)) removes old records from the queue and the ledger, never those of an open case or job and never before 30 days. Export the ledger first. `ReleaseDocuments.retire` does the same for releases and recovery cases, and has to run before it.

```bash
node bin/run-tests.mjs tests/cloudflare/identity/audit/audit.test.ts tests/cloudflare/governance/supervised/repair.test.ts
```

Shown by: "a record that somebody edited or made up does not pass", "the board names whoever asked for the change, also after somebody else looked".

## Shut down safely

1. Set the emergency stop of the policy engine. From then on no new write starts. One whose credential is already being used cannot be called back.
2. Wait for running calls. Do not end the process to stop a change: that makes its outcome unknown and helps nobody.
3. Look at the board. Write down open cases and who takes them.
4. Keep the journals of the ledger, the jobs and the releases together with the plan store, and the `head` of each journal elsewhere. Journals that are all put back to an older copy cannot be noticed without it.
5. After the start, look at the board before anything else.

Shown by: "a stop, a revoked approver and a revoked session during the last check end the write", "a rejection during the last check comes too late, and whoever rejects is told so", "the emergency stop ends an approved repair", "after a restart the case is there, without a look, and nothing can be claimed yet".

## What was checked of the MCP server

| Point | Where |
|---|---|
| Tool discovery, and one list for each protocol version | `tests/cloudflare/mcp/server/protocol.test.ts` |
| Schemas, structured answers, kinds of errors | `tests/cloudflare/mcp/server/gateway.test.ts` |
| Resource scope, and handles of others | `tests/cloudflare/mcp/server/gateway.test.ts` |
| Tools by policy, also right after a revocation | `tests/cloudflare/mcp/host/host.test.ts` |
| Cancelling, time limits, limits on calls at once | `tests/cloudflare/mcp/server/gateway.test.ts` |
| Long jobs and their progress. A client asks `job.get`. The server sends no `notifications/progress` | `tests/cloudflare/mcp/jobs/manager.test.ts` |
| Approval before a job, and again before it is sent | `tests/cloudflare/mcp/host/host.test.ts` |
| Releases, edge changes and recoveries as jobs | `tests/cloudflare/changes/hosted/executor-jobs.test.ts` |
| Audit references | `tests/cloudflare/mcp/host/adapters.test.ts` |

A real Claude Code 2.1.358 was run against the fixture server without a network, with a
script in place of the model. The command and the record come with pull request 157,
in [the client tests](../mcp/clients.md). **Codex is blocked:** the program is not
installed here, so only a simulation of it was tried.

## How far each part is

Categories: code (1), simulated operation (2), approved use in an isolated
development account (3), production (4). **3 and 4 have not started anywhere.**

| Part | Code | Simulated | On the real engine and ledger | Reviewed by a person | Live |
|---|---|---|---|---|---|
| Change planner (#89) | yes | yes | yes | no | no |
| MCP server (#94) | yes | yes | yes, for reads and jobs | no | no |
| Release executor (#96) | yes | yes | yes | no | no |
| State executor (#97) | yes | yes | yes. Deletion has no registered operation | no | no |
| Edge executor (#98) | yes | yes | all but Access, which runs only alone | no | no |
| Recovery (#99) | yes | yes | Worker and Pages rollback, Worker promotion. Cases survive a restart | no | no |
| Reconciliation desk (#99, #100) | yes | yes | yes | no | no |
| Jobs (#100) | yes | yes | yes, with the changes of all four executors (#96 to #99) | no | no |
| Clients (#101) | yes | yes | Claude Code without a model. Codex blocked | no | no |
| Incident repair (#107) | yes | yes | one queue in development, with evidence from the ledger and simulated metrics. Incidents survive a restart | no | no |
| Controlled autonomy (#108) | yes | yes | no, it only refreshes a simulated inventory | no | no |

Four things are missing before category 3: an independent review by a person, a
permission group that was checked with a real token, a store for the journals that is
fit for a deployed broker, and the owner's approval for an isolated account.
