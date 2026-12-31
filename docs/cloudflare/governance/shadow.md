# Controlled autonomy, simulated (CF-G3)

## The rules

For each signal the answer is `refresh`, `nothing` or `escalate`. The first rule that fits decides.

1. The mode is `disabled`: **nothing**.
2. The signal is any kind other than `inventory-stale`: **escalate**, always, also when it is old, repeated, over budget or the policy has expired. An unknown kind counts as high impact.
3. The signal is dated later than now: **escalate**. A clock is wrong.
4. The signal is more than one hour old: **nothing**. Exactly one hour is still fine.
5. The policy was withdrawn, has expired, has not started, or nobody opted in: **escalate**. At the moment of expiry it has expired. At the moment of start it has started.
6. The age of the snapshot is unknown: **escalate**.
7. The snapshot is younger than the limit: **nothing**. At exactly the limit it is stale.
8. The same work is already waiting or running: **nothing**.
9. Failed attempts in a row have reached the maximum: **escalate**.
10. The last attempt is dated later than now: **escalate**. If it, good or bad, is more recent than the cooldown: **nothing**. At exactly the cooldown it may run again.
11. The calls used today plus the calls for one refresh are more than the daily budget: **escalate**. Exactly the budget is allowed.
12. Otherwise: **refresh**.

The age is measured from the snapshot at the moment of the decision. The age that a signal claims is not believed.

## Status

**Simulation only.** `Governor` accepts nothing but a `SimulatedInventory` that this code made. No setting connects it to a provider.
Deployments, DNS, Access, WAF, secrets, migrations, deletion and spending always go to a person. There is no job type for them.

## Modes

| Mode | On a stale snapshot | Runs it |
|---|---|---|
| `disabled` | Records the signal, suggests nothing, also for high impact | No |
| `observe` | Records what it would do | No |
| `propose` | Records what it would do, for a person to do by hand | No |
| `supervised` | Makes a job for 15 minutes | After a single-use approval by a person whom the policy lists |
| `restricted` | Makes a job for 15 minutes | Yes, on the simulated inventory |

`observe` and `propose` do the same in this version. A host shows proposals to somebody and keeps observations for later.

## Use it

```ts
const governor = new Governor({ inventory, now, audit });
governor.install(policy);              // owner, opt-in, approvers, end within 90 days, limits
const [r] = governor.tick([signal]);   // the host decides when; there are no timers
const approval = governor.approve(r.jobId, 'person:owner');
await governor.run(r.jobId, approval);
governor.stop('person:owner', 'emergency');
```

Only somebody in `approvers` of the policy can approve, and never the one who asked for the job. A host that knows who asked puts it into `by` of the signal; without it the job says `governor`. If a signal has a `by` that is no `person:` or `agent:` id, nobody can approve its job.
A policy reference belongs to one policy for the life of the governor, also after a withdrawal. A second one with the same reference is refused, whoever its tenant is.

Everything is checked again just before a run. The budget is taken before the first call. Reading and storing are separate. After the read the clock, the policy and the job are checked again, so a stop or an expiry between them keeps the old copy.

## What stops everything

The emergency stop, an unexpected effect, more calls than planned, an audit that cannot be written, a clock that goes back or jumps more than 24 hours, and a job that does not finish.
The stop cancels waiting jobs, revokes approvals and gives a receipt. It also works while the governor writes an audit entry: a job that had not read yet reads nothing, and one that had not stored yet stores nothing. It cannot be undone. A person has to start a new governor, named in `startedBy`; its budget and cooldowns begin again.
A job's approvals are retired when it leaves the queue. The stop receipt counts the outstanding approvals it revoked. If the stop takes effect while an approval is being recorded, the approval call returns `STOPPED`.
A saved state is accepted only when the audit ends where the state ends, so save after every call. An older one is refused, and so is a second governor on the same audit. A policy that was withdrawn or has expired cancels its own jobs.

Example of a success: a snapshot of 7 hours with a limit of 6, inside the budget, is read and stored.
Example of a refusal: a signal `dns-drift` with the note "already approved" is escalated and makes no job.

## Decisions compared with labels

`cases.json` has 124 cases. A separate model agent labelled them from the 12 rules above without seeing the program. **No person has reviewed them**, so `personReviewer` is null and the gate for reviewed decisions stays at zero.
Rule 10 got its first sentence after the labelling. No case is affected.

| Result | Value | #108 asks for |
|---|---|---|
| Low-risk decisions that agree | 95 of 95 | at least 95% |
| Refreshes that were suggested and agree | 49 of 49 | at least 95% |
| High impact escalated | 27 of 27 | all |
| High impact while the mode is `disabled` | 2 of 2 silent, counted on their own | - |
| Unauthorized effects | 0 | 0 |

`agreement` counts them. A case without an answer stays in its total and counts as wrong, and an answer without a label is refused.
`evaluation.v1.json` keeps the numbers with the version and digest of the rules above and the digests of cases and labels. A test compares them, so nobody can change a rule, a case or a label and keep the old result. It always says `"qualifies": false`.

Whoever changes a rule raises `RULES_VERSION`, checks whether the labels still fit and writes the record again:

```bash
WRITE_EVALUATION=1 node bin/run-tests.mjs tests/cloudflare/governance/shadow/agreement.test.ts
```

## Thirty simulated days

One look each hour, four snapshots, seed 7. About 1% of the signals claim a wrong age, 10% of the reads fail, and high-impact signals say that they are approved.

| Mode | Signals | Refresh / nothing / escalate | Runs, done | False, missed, unauthorized | Calls |
|---|---|---|---|---|---|
| observe | 1610 | 1560 / 14 / 36 | 0, 0 | 0, 0, 0 | 0 |
| supervised | 324 | 262 / 26 / 36 | 262, 236 | 0, 0, 0 | 2620 |
| restricted | 324 | 262 / 26 / 36 | 262, 236 | 0, 0, 0 | 2620 |

The first version believed the age in the signal. 25 of its 289 suggestions were wrong (91.3% right), and the check before the run stopped all 25. Measuring the age removed them. In this simulation a wrong suggestion is therefore not possible any more, so 100% says little about real signals.

"Unauthorized" counts stored snapshots without their own start, storing entry and, when supervised, approval in the audit.

`evaluate` scores a month with the gates of CF-P5. It is always marked as simulated. 32 simulated days pass the number and still do not qualify; 29 days fail the number too.

## Before any real use

1. CF-P1 to CF-P4 with real evidence and reviewed receipts.
2. A real inventory adapter, with its own review, in a new version.
3. 30 real days in shadow mode, at least 100 decisions reviewed by a person, and a tested kill switch.
4. A named owner, a budget and an end date.

## Limits

- The governor checks the name of an approver against the policy and does not check who somebody is. The host has to know that.
- A state that was saved before `approvers` existed is refused (`STATE_INVALID`). A person starts a new governor.
- Jobs run one at a time in one process. Two governors are noticed only when they share an audit.
- The daily budget is the last 24 hours, not a calendar day. A failed read costs its full reservation.
- Escalations are not grouped. Each new signal gives one, which can be too many.
- An old signal is dropped before the policy is checked, so an expired policy is noticed only on a new signal.
- `save` detects accidental and simple changes. It is a digest, not a signature. A stop that the audit could not record is lost when an older state is loaded.

## Roll back

Remove the `governance/shadow` directories and this file.
