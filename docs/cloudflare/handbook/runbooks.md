# Runbooks (CF-H2)

What to do when something happens with the Cloudflare connector. **Nothing here was tried on a real account.** Each runbook was walked through on the simulator, once with a good end and once with a failed recovery.

- An operator takes every step marked **Operator only**. The connector cannot.
- Every change needs its own approval. An answer that is lost is never a reason to send again.
- There are no commands to copy that change something. That is on purpose.

Example of a success: `deployment-uncertain` loses the answer to a deployment, reads the state, finds the approved version and ends `done` with one change.
Example of a refusal: with other versions in use than in the table below, `version-downgrade` ends `stopped` before any call.

## Set up a client

No client is connected to a real provider. The server of #94 offers made-up data. A client that starts local MCP servers gets:

```json
{ "mcpServers": { "cloudflare-fixture": { "command": "node", "args": ["src/cloudflare/mcp/server/main.ts", "--profile", "fixture-stage"] } } }
```

Claude Code reads this from `.mcp.json` in the project, and Claude Desktop from its own configuration file with a full path. This page was not tried with either.

## Upgrade a profile in stages

| Stage | Has | Before the next stage |
|---|---|---|
| 1. Fixture | Made-up data, no token | The walkthroughs pass |
| 2. Read-only | One token for one project in development | CF-P1 with real evidence, and a sign-off |
| 3. Development changes | A second token for development only | CF-P2, with a separately approved test in a sandbox |
| 4. Production with a person | Each change approved one at a time | CF-P3 and CF-P4 |

Only stage 1 exists today. To go back a stage, withdraw the token of the higher one.

## Versions

| Part | Version | State | Note |
|---|---|---|---|
| node | 22 | observed | Major version from .nvmrc. At least 22.18 |
| provider-types | 5.2.0 | observed | Version of the cloudflare package whose types the simulator follows. It is not installed |
| simulator | v1 | observed | sceno.model.cf-simulator/v1 from #74 |
| thresholds | 1 | observed | Gates of the scorecards from #103 |
| catalogue | v1 | observed | Schema of catalog.v1.json from #73 |
| policy | v1 | observed | Schema of the policy decisions from #83 |
| wrangler | none | unverified | No runbook uses it. Nothing was tested with any version |

Reviewed 2026-12-24. Valid until 2027-06-01.

## How a runbook ends

| End | Meaning |
|---|---|
| `done` | Finished and checked. |
| `pending` | Nobody knows yet, or it is still running. This is not a failure. Look again later, and send nothing again. |
| `stopped` | Ended on purpose before the change, or because a check failed. Nothing more is sent. |
| `escalated` | A named role has to decide. |

## List

| Runbook | When | Impact | Owner |
|---|---|---|---|
| [Install and enroll one project](#onboarding) | A new project wants to use the connector. | high | Project owner |
| [Rotate a token](#token-rotation) | A token is close to its end date, or a person with access has left. | high | Security owner |
| [Withdraw access](#grant-withdrawal) | Access has to end now, for example after a leak. | high | Security owner |
| [The provider limits the calls](#throttling) | A call ends with THROTTLED. | low | Project owner |
| [A permission is missing](#missing-permission) | A call ends with DENIED and the target belongs to the project. | low | Security owner |
| [Telemetry is not available](#telemetry-missing) | Metrics or logs give no answer. | low | Project owner |
| [Cost is higher than usual](#billing-anomaly) | The usage cost is above the usual value. | high | Budget owner |
| [A request for another project is refused](#cross-project-denial) | A call ends with DENIED and the target is not in the profile. | high | Security owner |
| [A build has failed](#failed-build) | The newest build is marked as failed. | low | Project owner |
| [A deployment gives no clear answer](#deployment-uncertain) | A new version has to go out, or a deployment ended without an answer. | high | Service owner |
| [Only a part of the traffic has the new version](#partial-deployment) | Two versions get traffic and nobody planned that, or a gradual release has to end. | high | Service owner |
| [Return to the earlier version](#return-to-earlier-version) | The new version is bad and the earlier one was good. | high | Service owner |
| [The database does not fit the new version](#migration-does-not-fit) | A version needs a table or column that is not there. | high | Database owner |
| [A restore has to be done, or has failed](#restore-failed) | Data was damaged by a change. | high | Database owner |
| [Allow a security exception for a time](#security-exception) | A finding cannot be repaired now, and somebody asks for an exception. | high | Security owner |
| [The versions do not fit](#version-downgrade) | The connector reports another version of tools, policy or runtime than this handbook. | low | Project owner |
| [Stop the connector at once](#emergency-stop) | Something acts without permission, or nobody understands what is happening. | high | Security owner |

<a id="onboarding"></a>
## Install and enroll one project

`onboarding` version 1.0. Impact: high. Actor: Developer. Owner: Project owner. **Status: walked through on a simulator only.**

Waits for: #75, #83, #94.

**When:** A new project wants to use the connector.

**Before you start**

- The connector is installed from a reviewed commit
- A signed profile for one project and one environment
- A read-only token that is kept by the broker, not in the profile

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes

| Step | Who | What | Then |
|---|---|---|---|
| versions | Connector, local | Compare the versions in use with the table of this handbook. | fit: profile<br>mismatch: **stopped** |
| profile | Connector, local | Check the signed profile for placeholders and missing fields. | complete: store-token<br>placeholder: **stopped** |
| store-token | **Operator only** | Put the read-only token into the broker's own store. Do not paste it into a chat, a file of the project or a command. | yes: token<br>no: **stopped** |
| token | Connector, reads | Check that the token works. This says nothing about its rights. | ok: inventory<br>denied: **stopped**<br>unavailable: **pending** |
| inventory | Connector, reads | List the Workers. All of them must belong to this project. | own: other-project<br>foreign: **escalated**<br>denied: **stopped**<br>unavailable: **pending** |
| other-project | Connector, reads | Try to read the second, synthetic project. A refusal is the good answer. | denied: **done**<br>open: **escalated**<br>unavailable: **pending** |

**Expected:** The project sees its own resources and is refused at the other project.

**Stop when**

- The profile holds a placeholder
- Anything of another project is visible

**Recovery:** Remove the profile and withdraw the token. Nothing at the provider was changed.

**Escalate** to the security owner when the other project can be read or a foreign resource is listed.

<a id="token-rotation"></a>
## Rotate a token

`token-rotation` version 1.1. Impact: high. Actor: Operator. Owner: Security owner. **Status: walked through on a simulator only.**

Waits for: #75, #84.

**When:** A token is close to its end date, or a person with access has left.

**Before you start**

- A place in the broker's store for the new token
- The end date of the earlier token

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes

| Step | Who | What | Then |
|---|---|---|---|
| versions | Connector, local | Compare the versions in use with the table of this handbook. | fit: old-works<br>mismatch: **stopped** |
| old-works | Connector, reads | Check that the present token works, so that a later refusal means something. | ok: rotate<br>denied: rotate<br>unavailable: **pending** |
| rotate | **Operator only** | Make the new token at the provider and store it in the broker. Leave the earlier one valid for now. | yes: new-works<br>no: **stopped** |
| new-works | Connector, reads | Check the new token. | ok: inventory<br>denied: **escalated**<br>unavailable: **pending** |
| inventory | Connector, reads | Check that the new token still sees this project only. | own: withdraw-old<br>foreign: **escalated**<br>denied: **escalated**<br>unavailable: **pending** |
| withdraw-old | **Operator only** | Withdraw the earlier token at the provider. | yes: old-refused<br>no: **pending** |
| old-refused | Connector, reads | Check that the earlier token is refused. | denied: **done**<br>ok: **escalated**<br>unavailable: **pending** |

**Expected:** The new token works and the earlier one is refused.

**Stop when**

- The new token does not work
- The earlier token still works after the change

**Recovery:** The earlier token stays valid until its own step, so store it again if the new one fails.

**Escalate** to the security owner when the earlier token still works.

<a id="grant-withdrawal"></a>
## Withdraw access

`grant-withdrawal` version 1.0. Impact: high. Actor: Operator. Owner: Security owner. **Status: walked through on a simulator only.**

Waits for: #75, #83.

**When:** Access has to end now, for example after a leak.

**Before you start**

- The reference of the grant, not the token itself

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes

| Step | Who | What | Then |
|---|---|---|---|
| withdraw | **Operator only** | Withdraw the token at the provider and the grant in the broker. | yes: refused<br>no: **stopped** |
| refused | Connector, reads | Check that the withdrawn token is refused. | denied: jobs<br>ok: **escalated**<br>unavailable: **pending** |
| jobs | Connector, local | Check that no job is left that could still use it. | none: **done**<br>waiting: **escalated** |

**Expected:** The next call is refused.

**Stop when**

- A call still works after the withdrawal

**Recovery:** Give access again only with a new grant and a new token.

**Escalate** to the security owner when the token still works.

<a id="throttling"></a>
## The provider limits the calls

`throttling` version 1.0. Impact: low. Actor: Agent or developer. Owner: Project owner. **Status: walked through on a simulator only.**

Waits for: #82.

**When:** A call ends with THROTTLED.

**Before you start**

- The time that the provider asked to wait

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes

| Step | Who | What | Then |
|---|---|---|---|
| first | Connector, reads | Send one cheap read to see whether the limit is still there. | ok: **done**<br>throttled: wait<br>unavailable: **pending** |
| wait | Connector, local | Wait for as long as the provider asked. More than 60 seconds is for later. | waited: again<br>too-long: **pending** |
| again | Connector, reads | Send the same read once more. There is no third try. | ok: **done**<br>throttled: **escalated**<br>unavailable: **pending** |

**Expected:** One cheap read works again.

**Stop when**

- The provider asks for more than 60 seconds
- The second try is limited too

**Recovery:** Wait. Do not split the work over other tokens or projects.

**Escalate** to the project owner when the limit is reached again or lasts long.

<a id="missing-permission"></a>
## A permission is missing

`missing-permission` version 1.0. Impact: low. Actor: Developer. Owner: Security owner. **Status: walked through on a simulator only.**

Waits for: #75, #83.

**When:** A call ends with DENIED and the target belongs to the project.

**Before you start**

- The name of the operation
- The slot that it uses

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes

| Step | Who | What | Then |
|---|---|---|---|
| token | Connector, reads | Check that the token itself works. | ok: call<br>denied: **escalated**<br>unavailable: **pending** |
| call | Connector, reads | Repeat the read once. | own: **done**<br>foreign: **escalated**<br>denied: ask<br>unavailable: **pending** |
| ask | **Operator only** | Decide whether this project may have the permission, for this environment and with an end date. | yes: again<br>no: **stopped** |
| again | Connector, reads | Repeat the read once after the change. | own: **done**<br>foreign: **escalated**<br>denied: **escalated**<br>unavailable: **pending** |

**Expected:** The owner has decided. The call works or stays refused.

**Stop when**

- The token itself does not work
- The owner says no

**Recovery:** Stay without the permission. Do not use a stronger token instead.

**Escalate** to the security owner when a permission is really needed.

<a id="telemetry-missing"></a>
## Telemetry is not available

`telemetry-missing` version 1.0. Impact: low. Actor: Agent or developer. Owner: Project owner. **Status: walked through on a simulator only.**

Waits for: #92, #93.

**When:** Metrics or logs give no answer.

**Before you start**

- The time window that was asked for

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes

| Step | Who | What | Then |
|---|---|---|---|
| first | Connector, reads | Read the metrics once. | ok: **done**<br>unavailable: token |
| token | Connector, reads | Check that the token works, to tell a refusal from an outage. | ok: again<br>denied: **escalated**<br>unavailable: **pending** |
| again | Connector, reads | Read the metrics once more. | ok: **done**<br>unavailable: **pending** |

**Expected:** The data is there again. Until then it is reported as missing, not as zero.

**Stop when**

- A second read fails too

**Recovery:** Keep every open decision open. No data is not a good sign.

**Escalate** to the service owner when a decision depends on the missing data.

<a id="billing-anomaly"></a>
## Cost is higher than usual

`billing-anomaly` version 1.0. Impact: high. Actor: Operator. Owner: Budget owner. **Status: walked through on a simulator only.**

Not verified, a guess even in the simulator: The path and shape of the usage endpoint.

Waits for: #93.

**When:** The usage cost is above the usual value.

**Before you start**

- The usual cost for this project
- The access to billing is a separate right

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes

| Step | Who | What | Then |
|---|---|---|---|
| usage | Connector, reads | Read the usage and compare it with the usual value. A product without a cost makes the answer unavailable. | usual: **done**<br>high: owner<br>unavailable: **pending** |
| owner | **Operator only** | The budget owner looks at the numbers and reduces the load outside the connector, or accepts the cost in writing. | yes: again<br>no: **escalated** |
| again | Connector, reads | Read the usage again. | usual: **done**<br>high: **escalated**<br>unavailable: **pending** |

**Expected:** The budget owner has decided with the numbers in view.

**Stop when**

- The usage data is not complete

**Recovery:** Nothing is switched off by the connector. The budget owner decides what to reduce.

**Escalate** to the budget owner when the cost stays high.

<a id="cross-project-denial"></a>
## A request for another project is refused

`cross-project-denial` version 1.1. Impact: high. Actor: Agent or developer. Owner: Security owner. **Status: walked through on a simulator only.**

Waits for: #75.

**When:** A call ends with DENIED and the target is not in the profile.

**Before you start**

- The reference that was asked for

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes

| Step | Who | What | Then |
|---|---|---|---|
| read-record | **Operator only** | Read the audit entry of the refused request. Do not send the request again. Was it refused, with no call to the provider? | yes: inventory<br>no: **escalated** |
| inventory | Connector, reads | Check that this project still works. | own: **done**<br>foreign: **escalated**<br>denied: **escalated**<br>unavailable: **pending** |

**Expected:** The other project stays closed, and this project works.

**Stop when**

- The audit shows a call to the other project

**Recovery:** Do nothing at the other project. A refusal is the right result.

**Escalate** to the security owner when the other project was read, or the requests go on.

<a id="failed-build"></a>
## A build has failed

`failed-build` version 1.0. Impact: low. Actor: Developer. Owner: Project owner. **Status: walked through on a simulator only.**

Not verified, a guess even in the simulator: The path and shape of the builds endpoint.

Waits for: #86.

**When:** The newest build is marked as failed.

**Before you start**

- The commit of the build

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes

| Step | Who | What | Then |
|---|---|---|---|
| build | Connector, reads | Read the newest build. | success: **done**<br>failure: fix<br>unavailable: **pending** |
| fix | **Operator only** | Repair the cause in the repository, get a review, and let the build run again. | yes: again<br>no: **stopped** |
| again | Connector, reads | Read the newest build again. | success: **done**<br>failure: **escalated**<br>unavailable: **pending** |

**Expected:** The newest build is good. Nothing was deployed.

**Stop when**

- The repaired build fails again

**Recovery:** The running version stays as it is. A failed build changes nothing.

**Escalate** to the project owner when the second build fails.

<a id="deployment-uncertain"></a>
## A deployment gives no clear answer

`deployment-uncertain` version 1.1. Impact: high. Actor: Operator. Owner: Service owner. **Status: walked through on a simulator only.**

Not verified, a guess even in the simulator: The path and shape of the builds endpoint.

Waits for: #83, #89, #95, #100.

**When:** A new version has to go out, or a deployment ended without an answer.

**Before you start**

- A reviewed plan with the exact version
- The version that runs now, as the way back
- An approval for this plan that has not expired

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes
- The version that gets the traffic, before and after

| Step | Who | What | Then |
|---|---|---|---|
| versions | Connector, local | Compare the versions in use with the table of this handbook. | fit: look-first<br>mismatch: **stopped** |
| look-first | Connector, reads | Read which version gets the traffic now. Perhaps the approved one is live already. | wanted: **done**<br>other: none-open<br>mixed: **escalated**<br>unavailable: **pending** |
| none-open | **Operator only** | Read the ledger. No earlier deployment of this version may be without an answer. If there is one, it can still arrive, so send nothing. | yes: build<br>no: **pending** |
| build | Connector, reads | Check that the newest build is good. | success: approve<br>failure: **stopped**<br>unavailable: **pending** |
| approve | **Operator only** | Read the exact plan and approve it once, for this version only. | yes: deploy<br>no: **stopped** |
| deploy | Connector, **changes** | Send the approved version once. A lost answer is not a failure. | sent: look<br>denied: **stopped**<br>unknown: look-after-loss |
| look | Connector, reads | Read which version gets the traffic. It can take a while to show. | wanted: **done**<br>other: **pending**<br>mixed: **escalated**<br>unavailable: **pending** |
| look-after-loss | Connector, reads | The answer was lost. Read the state to find out what happened. | wanted: **done**<br>other: **pending**<br>mixed: **escalated**<br>unavailable: **pending** |

**Expected:** The approved version gets all the traffic.

**Stop when**

- The approval is for another version
- The answer is lost and the state cannot be read
- An earlier deployment of this version has no answer yet

**Recovery:** Use the runbook for returning to the earlier version. Never send the same change again to find out.

**Escalate** to the service owner when the state differs from the plan.

<a id="partial-deployment"></a>
## Only a part of the traffic has the new version

`partial-deployment` version 1.1. Impact: high. Actor: Operator. Owner: Service owner. **Status: walked through on a simulator only.**

Waits for: #86, #89, #95.

**When:** Two versions get traffic and nobody planned that, or a gradual release has to end.

**Before you start**

- A reviewed plan with the exact version
- The version that runs now, as the way back
- An approval for this plan that has not expired

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes
- The share of each version

| Step | Who | What | Then |
|---|---|---|---|
| look-first | Connector, reads | Read the shares as they are now. | mixed: judge<br>other: approve-half<br>wanted: **done**<br>unavailable: **pending** |
| approve-half | **Operator only** | Approve half of the traffic for the exact new version. | yes: half<br>no: **stopped** |
| half | Connector, **changes** | Send the split once. | sent: look-half<br>denied: **stopped**<br>unknown: look-half |
| look-half | Connector, reads | Read the shares. | mixed: judge<br>wanted: **escalated**<br>other: **pending**<br>unavailable: **pending** |
| judge | Connector, reads | Read the metrics of both versions. Without them nobody can judge the new version, so go back. | ok: not-worse<br>unavailable: approve-return |
| not-worse | **Operator only** | Compare errors and latency of the new version with the earlier one. Is it no worse? | yes: approve-full<br>no: approve-return |
| approve-full | **Operator only** | Approve the rest for the same version. | yes: full<br>no: approve-return |
| full | Connector, **changes** | Send all the traffic to the approved version once. | sent: look<br>denied: **escalated**<br>unknown: look |
| look | Connector, reads | Read the shares again. | wanted: **done**<br>other: **pending**<br>mixed: **pending**<br>unavailable: **pending** |
| approve-return | **Operator only** | Approve all the traffic for the earlier version. | yes: return<br>no: **escalated** |
| return | Connector, **changes** | Send all the traffic to the earlier version once. | sent: look-back<br>denied: **escalated**<br>unknown: look-back |
| look-back | Connector, reads | Read the shares again. The earlier version has to have everything. | wanted: **done**<br>other: **pending**<br>mixed: **pending**<br>unavailable: **pending** |

**Expected:** One version gets all the traffic.

**Stop when**

- The metrics are missing, so nobody can judge the new version

**Recovery:** The steps from approve-return on go back to the earlier version, with their own approval.

**Escalate** to the service owner when two versions are still running at the end.

<a id="return-to-earlier-version"></a>
## Return to the earlier version

`return-to-earlier-version` version 1.0. Impact: high. Actor: Operator. Owner: Service owner. **Status: walked through on a simulator only.**

Waits for: #86, #89, #95.

**When:** The new version is bad and the earlier one was good.

**Before you start**

- The exact earlier version
- Proof that it fits the present database

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes
- The version that gets the traffic, before and after

| Step | Who | What | Then |
|---|---|---|---|
| now | Connector, reads | Read which version runs now. | wanted: fits<br>other: fits<br>mixed: fits<br>unavailable: **pending** |
| fits | **Operator only** | Confirm that the earlier version fits the present database. A return changes code only, never data. | yes: approve<br>no: **escalated** |
| approve | **Operator only** | Approve the return to the exact earlier version. | yes: return<br>no: **stopped** |
| return | Connector, **changes** | Send the earlier version once. | sent: look<br>denied: **escalated**<br>unknown: look |
| look | Connector, reads | Read which version gets the traffic. | wanted: **done**<br>other: **pending**<br>mixed: **escalated**<br>unavailable: **pending** |

**Expected:** The earlier version gets all the traffic. The data is as it was.

**Stop when**

- The database was changed since, and the earlier version does not fit

**Recovery:** If the return fails, stop sending and let the service owner decide.

**Escalate** to the service owner when the earlier version does not fit, or the return did not work.

<a id="migration-does-not-fit"></a>
## The database does not fit the new version

`migration-does-not-fit` version 1.0. Impact: high. Actor: Operator. Owner: Database owner. **Status: walked through on a simulator only.**

Waits for: #88, #90.

**When:** A version needs a table or column that is not there.

**Before you start**

- A migration that also works with the version that runs now
- A restore point from just before it
- A reviewed plan with the exact version

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes
- The list of tables, before and after

| Step | Who | What | Then |
|---|---|---|---|
| versions | Connector, local | Compare the versions in use with the table of this handbook. | fit: schema<br>mismatch: **stopped** |
| schema | Connector, reads | Read whether the tables that the version needs are there. | fits: approve<br>behind: migrate<br>unavailable: **pending** |
| migrate | **Operator only** | Apply the reviewed migration outside the connector, and note the restore point. | yes: schema-again<br>no: **stopped** |
| schema-again | Connector, reads | Read the tables again. | fits: approve<br>behind: **escalated**<br>unavailable: **pending** |
| approve | **Operator only** | Approve the exact version. | yes: deploy<br>no: **stopped** |
| deploy | Connector, **changes** | Send the approved version once. | sent: look<br>denied: **stopped**<br>unknown: look |
| look | Connector, reads | Read which version gets the traffic. | wanted: **done**<br>other: **pending**<br>mixed: **escalated**<br>unavailable: **pending** |

**Expected:** The database fits, and only then the new version goes out.

**Stop when**

- The migration did not finish
- The version that runs now would break

**Recovery:** Keep the running version. A migration is repaired by a new one, or by the runbook for restoring.

**Escalate** to the database owner when the database does not fit after the migration.

<a id="restore-failed"></a>
## A restore has to be done, or has failed

`restore-failed` version 1.1. Impact: high. Actor: Operator. Owner: Database owner. **Status: walked through on a simulator only.**

Not verified, a guess even in the simulator: The path and shape of D1 Time Travel.

Waits for: #88, #99.

**When:** Data was damaged by a change.

**Before you start**

- The restore point from before the damage
- A decision about the writes since then, because they will be lost

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes
- The restore point
- The number of tables, before and after

| Step | Who | What | Then |
|---|---|---|---|
| damage | **Operator only** | Confirm the damage, stop new writes, and note the restore point. | yes: approve<br>no: **stopped** |
| approve | **Operator only** | Approve the restore to this exact point, and accept that later writes are lost. | yes: restore<br>no: **stopped** |
| restore | Connector, **changes** | Restore once. | sent: compare<br>denied: **escalated**<br>unknown: compare |
| compare | Connector, reads | Compare the number of tables with the restore point. This says nothing about the rows. | same-tables: contents<br>different: **escalated**<br>unavailable: **pending** |
| contents | **Operator only** | Compare row counts and some known rows with the time before the damage. Are they right? | yes: **done**<br>no: **escalated** |

**Expected:** The database is as it was at the restore point.

**Stop when**

- The restore point is not known
- New writes still arrive

**Recovery:** Do not try other points one after the other. Each restore overwrites the present state.

**Escalate** to the database owner when the database is different after the restore.

<a id="security-exception"></a>
## Allow a security exception for a time

`security-exception` version 1.0. Impact: high. Actor: Security owner. Owner: Security owner. **Status: walked through on a simulator only.**

Waits for: #98, #101.

**When:** A finding cannot be repaired now, and somebody asks for an exception.

**Before you start**

- One finding, one resource, one environment
- An owner and an end date within 30 days

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes

| Step | Who | What | Then |
|---|---|---|---|
| scope | Connector, local | Check owner, scope and end date. | valid: accept<br>expired: **stopped**<br>too-wide: **escalated** |
| accept | **Operator only** | A second person accepts the exception in writing. The author cannot do that. | yes: still<br>no: **stopped** |
| still | Connector, local | Check it again at each use. It ends by itself. | valid: **done**<br>expired: **stopped**<br>too-wide: **escalated** |

**Expected:** The exception is limited, and the finding stays visible.

**Stop when**

- The exception has no end or covers more than one resource

**Recovery:** Withdraw the exception. The finding counts again at once.

**Escalate** to the security owner when the exception is too wide or has ended.

<a id="version-downgrade"></a>
## The versions do not fit

`version-downgrade` version 1.0. Impact: low. Actor: Developer. Owner: Project owner. **Status: walked through on a simulator only.**

Waits for: #73, #94, #101.

**When:** The connector reports another version of tools, policy or runtime than this handbook.

**Before you start**

- The version table of this handbook

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes

| Step | Who | What | Then |
|---|---|---|---|
| versions | Connector, local | Compare the versions in use with the table of this handbook. | fit: profile<br>mismatch: **stopped** |
| profile | Connector, local | Check that the profile was made for these versions. | complete: token<br>placeholder: **stopped** |
| token | Connector, reads | Check the token before the first use. | ok: **done**<br>denied: **stopped**<br>unavailable: **pending** |

**Expected:** Everything fits, or nothing runs.

**Stop when**

- A version does not fit

**Recovery:** Install the versions of the table again. Do not change the table to make the check pass.

**Escalate** to the project owner when the newer version is needed.

<a id="emergency-stop"></a>
## Stop the connector at once

`emergency-stop` version 1.1. Impact: high. Actor: Anybody with operator access. Owner: Security owner. **Status: walked through on a simulator only.**

Waits for: #83, #100, #108.

**When:** Something acts without permission, or nobody understands what is happening.

**Before you start**

- None. Stop first, ask later

**Safe evidence to keep**

- The audit reference of each call
- The step names and their outcomes
- The stop receipt

| Step | Who | What | Then |
|---|---|---|---|
| stop | **Operator only** | Use the emergency stop, then end the connector process. | yes: withdraw<br>no: **stopped** |
| withdraw | **Operator only** | Withdraw the tokens at the provider at once. A stopped process is not enough. | yes: jobs<br>no: **escalated** |
| jobs | Connector, local | Check that no job is waiting or running. | none: refused<br>waiting: **escalated** |
| refused | Connector, reads | Check that the token is refused. | denied: **done**<br>ok: **escalated**<br>unavailable: **pending** |

**Expected:** No job is waiting or running, and the tokens are refused.

**Stop when**

- A job is still waiting after the stop

**Recovery:** Start again only with a new connector, a new policy and a named person.

**Escalate** to the security owner when a job is still waiting, or a token still works.

## Tools behind the steps

The walkthroughs ask the simulator. This is the tool of the connector that does the same. A dash means that there is none.

| Step | Does | Tool | Note |
|---|---|---|---|
| versions | Compares the versions in use with the table of this handbook | - | Local comparison with the table of this handbook. |
| profile | Looks for placeholders and missing fields in the profile | - | The checks of the signed profile (#75). It has no tool. |
| exception | Checks owner, scope and end date of the exception | - | A person reads the exception. The assessment of #95 applies exceptions by itself, and has no tool that checks one. |
| wait | Waits for as long as the provider asked, at most 60 seconds | - | No tool. The transport (#82) waits by itself, up to its own limit. |
| jobs | Counts jobs that could still run | `job.get/default` | It answers for one known job. There is no list of jobs, so the operator needs their handles. |
| token | Asks the provider whether the token works. It says nothing about its rights | - | No tool. The broker checks the health of its credential before each use (#75, #83). |
| old-token | Checks that the earlier token no longer works | - | No tool, on purpose: nobody may hand a token to the connector. The operator checks this with the provider. |
| inventory | Lists the Workers and compares their owner with the profile | `inventory.list/worker` |  |
| other-project | Tries to read the synthetic second project. It has to be refused | `inventory.get/default` | With the handle of the other project. |
| quota | Sends one cheap read | `inventory.zone/default` | Any cheap read will do. |
| telemetry | Reads request metrics | `metrics.query/requests` |  |
| usage | Compares usage cost with the usual value | `usage.inspect/anomaly` | It works on facts that were collected before. It does not ask the provider. |
| build | Reads the newest build | `worker.inspect/builds` |  |
| live | Reads which version gets the traffic | `worker.inspect/deployments` |  |
| schema | Reads the tables that the wanted version needs | `state.inspect/schema` | A sensitive view, so it needs its own approval. |
| database | Compares only the number of tables with the restore point | `state.inspect/schema` | It shows tables and not contents. Whether the data is right, a person has to check. |
| deploy | Sends the approved version once | `worker.deploy/traffic` | Development. In production `release.promote/traffic` does it, inside a release case (#99). |
| deploy-half | Sends the approved version to half of the traffic, once | `release.promote/traffic` | Production only, in the shares of the approved release case (#99). The release of #96 in development moves all traffic at once. |
| return | Sends the earlier version once | `worker.rollback/default` | Production only (#99). In development nothing carries a rollback out. |
| restore | Restores the approved point once | - | No tool. Restoring stays with a person. |

## Templates

In `contracts/cloudflare/handbook/runbooks/templates/`: onboarding, triage, migration, rollback and release note.

## Replay a runbook

Each step with its outcome, on the simulator:

```
node bin/run.mjs scripts/walk-runbooks.ts token-rotation
```

## Change a runbook

1. Edit `runbooks.v1.json`, and write the expected steps in `walkthroughs.json` by hand.
2. Print this page again. A test compares it with the data:

```
node --disable-warning=ExperimentalWarning src/cloudflare/handbook/runbooks/page.ts
```

The check refuses a missing outcome, a step that leads nowhere, a circle, a change without its own approval, a lost answer that is not looked at, a placeholder, an identifier, a private path, a credential name, a command that changes something, an expired handbook and other versions.

It also says when the handbook has expired. The tests use a fixed date, so they stay green after that.

## Limits

- The probes talk to the simulator directly, not through the tools in the table above. The tools for production (#99) were only tried on the simulator.
- The operator's answers in a walkthrough come from a file. Nobody has practised these runbooks.
- **Nobody independent has walked through them.** #105 asks for that before it can close. [walkthrough-form.md](walkthrough-form.md) is the form for that person.

## Roll back

Remove the `handbook/runbooks` directories and this file.
