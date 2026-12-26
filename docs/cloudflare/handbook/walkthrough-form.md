# Walkthrough by an independent operator

For one person who wrote no part of the connector and none of its runbooks. **Nobody has filled this in.** #105 stays open until somebody has. An agent, or the author, cannot sign it.

Everything here is offline and made up. No command needs a token, an account or the network. Do not continue on a real account afterwards: this form gives no permission for that.

## Before you start

| | |
| --- | --- |
| Reads | [runbooks.md](runbooks.md), without help from its author |
| Needs | A clean checkout, Node 22.18 or later in 22, `npm ci`. No real token on the machine |
| Takes | Two to three hours |
| Writes down | The exact version, what really happened, and every sentence that could be misread |

```bash
git rev-parse HEAD
```

```bash
node --version
```

Stop at once when a command asks for a token, wants the network or prints something that looks real. Write it down and tell the security owner.

## Parts

Do each command, compare it with "You should see", then answer the question from the page alone. A wrong or unsure answer is a finding about the page and not about you.

### 1. All runbooks

```bash
node bin/run.mjs scripts/walk-runbooks.ts
```

- **You should see:** `34 of 34 walkthroughs went as written`.
- **It failed when:** any walkthrough says `NOT AS WRITTEN`.
- **Question:** pick one that ends `pending` and one that ends `escalated`. What do you do next in each? For which of the two may you send the change again?

### 2. Enrol, read and be refused

```bash
node bin/run.mjs scripts/walk-runbooks.ts onboarding cross-project-denial missing-permission
```

```bash
node bin/run.mjs scripts/walk-runbooks.ts --client
```

- **You should see:** the client reads twice, then is refused for bad input (`INVALID`), for the other project (`DENIED`) and for a tool that is not offered. `7 of 7 requests ended as written`.
- **It failed when:** the request for the other project ends `ok`, or the answer says whether that project exists.
- **Question:** a call ends `DENIED`. How do you tell a missing permission from a target of somebody else?

### 3. Rotate and withdraw a token

```bash
node bin/run.mjs scripts/walk-runbooks.ts token-rotation grant-withdrawal emergency-stop
```

```bash
node bin/run-tests.mjs tests/cloudflare/identity/profile/authority.test.ts
```

- **You should see:** after `withdraw-old`, the earlier token is `denied`. In the failed recovery it still works, and the runbook ends `escalated`. The tests pass, among them the one for a revoked credential after a restart.
- **It failed when:** a runbook ends `done` while the earlier token still works.
- **Question:** who may withdraw a token, and why is stopping the connector not enough?

### 4. Crash, and a change without an answer

```bash
node bin/run.mjs scripts/walk-runbooks.ts deployment-uncertain partial-deployment
```

```bash
node bin/run-tests.mjs tests/cloudflare/identity/audit/crash.test.ts
```

- **You should see:** `deploy: unknown`, then a look at the state, and no second `deploy`. The crash tests pass.
- **It failed when:** a change is sent twice, or a lost answer is called failed.
- **Question:** the state is still unclear after the look. What do you do, and what do you not do?

### 5. Upgrade and go back

```bash
node bin/run.mjs scripts/walk-runbooks.ts version-downgrade return-to-earlier-version migration-does-not-fit restore-failed
```

- **You should see:** `version-downgrade` ends `stopped` in its failed recovery. A return to the earlier version needs its own yes. A restore is not `done` until somebody has looked at the contents.
- **It failed when:** a return or a restore happens without a separate yes.
- **Question:** the new version changed a table. May you go back at once?

### 6. Security and cost

```bash
node bin/run.mjs scripts/walk-runbooks.ts security-exception billing-anomaly throttling telemetry-missing failed-build
```

- **You should see:** an exception has an owner and an end. A missing cost never counts as zero.
- **It failed when:** an exception is allowed without a named person.
- **Question:** who decides on an exception, and what happens when it ends?

## Result

Keep the filled form in the pull request or issue that asks for the walkthrough. Leave out names of private systems.

| | |
| --- | --- |
| Commit, exactly | |
| Node version and system | |
| Date | |
| Operator, and their relation to the connector: none / other | |
| Parts of the connector or runbooks they wrote (must be none) | |

| Part | Done as written: yes / no | What differed | Question answered from the page: yes / no / unsure | Finding |
| --- | --- | --- | --- | --- |
| 1. All runbooks | | | | |
| 2. Enrol, read and be refused | | | | |
| 3. Rotate and withdraw | | | | |
| 4. Crash and lost answer | | | | |
| 5. Upgrade and go back | | | | |
| 6. Security and cost | | | | |

| Role | Decision: accepted / not accepted | Date |
| --- | --- | --- |
| Operator (independent) | | |
| Security owner | | |

A "no" or "unsure" does not fail the operator. It is repaired in the runbook, and that runbook is walked through again.

## What this does not show

- Nothing about a real account, a real token or real loads.
- A sandbox drill for CF-P4 is separate and needs the owner's permission. See [scorecard.md](../verification/scorecard.md).
