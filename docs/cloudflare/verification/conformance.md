# Conformance suite (CF-V2)

It asks a broker every operation in the registry, in every project and environment, and compares what happens at the simulated provider with answers that were written separately.
All evidence is simulated. A pass does not show that anything works against a real account.

```ts
const report = await runConformance({ subject: 'broker at <commit>', make, specs, expectations, errors });
console.log(summarize(report));
```

`make({ sim, specs })` returns the broker under test behind a small adapter, `Broker` in `contract.ts`. `call` is the port of #72. The other methods open sessions, give handles, approve, and break the audit log. Say why in `blocked(operation)` when an operation cannot be tested yet.

## Who knows what

| | Reads |
|---|---|
| The broker | The registry and the provider. Never the expectations |
| `expectations.json`, `errors.json` | Written by hand from the issues. No code, no addresses, no unknown fields |
| The suite | Both. It judges by the provider's journal, not by what the broker says it did |

`sample-registry.json` holds six operations from the catalogue (#73) at the commit it names, and three made-up writes, because the catalogue has none yet.

`expectations.catalog.json` answers for the reading tools of #85, #86, #87, #88, #90 and #91 and for their internal provider calls. The 12 planning variants of #89, the three release writes of #96 and the eight state changes of #97 are named without an answer. An operation in the catalogue without an entry fails the suite. Expected traffic is worked out by hand from the published formula, never read back from the simulator.

## Against the real code

`tests/cloudflare/verification/conformance/siblings.ts` puts the inventory (#85), Worker map (#86), state map (#87), optional services (#88), security controls (#90) and metrics (#91) behind the `Broker` interface. The test runs on any branch that has them and is skipped elsewhere. Requests go through the bounded transport of #82 and the adapter of #85. The file adds only what a host adds: assignments, credentials, approvals and a memory for audit events.

There are two compositions:

| Composition | Who decides and records | Test |
|---|---|---|
| stand-in | A list of approvals and a list of events in the test file. A failure here belongs to the tools or the transport | `siblings.test.ts` |
| identity | The profile (#75), the policy engine (#83) and the ledger (#84), through `underIdentity` of #85. An approval is signed by the synthetic owner and lasts an hour | `identity.test.ts` |

The simulator knows only its own credentials. So the identity composition asks the profile's vault for each lease, takes the answer as a yes or no, and then uses the simulator's credential.
`npm test` runs nine checks of the identity composition on one profile, because each case signs and verifies a new profile. The receipts hold the full runs.

`known-failures.json` lists what the suite found and who was told. `only` names the composition in which it happens. A failure that is not listed breaks the test, and so does an entry that no longer happens.

## State changes

`expectations.writes.json` says what each of the eight changes of #97 and the nine of #98 must send, and what the provider must have afterwards. `writes.ts` runs the real planner (#89) and the real adapters (#97, #98) on the simulator, with 22 checks:
exact request and end state; one effect when asked again or twice at once; no approval, or one by a model, by the one who asks, for something else, or expired; a state that changed since the plan; 403, 429, 502, no permission, no credential; no answer before or after the effect, an unreadable answer, a late view; a production target; dead letters in a circle; and a write that lands late, over a newer change.
Whatever came back the first time, the same plan never writes again. An unknown end is reported as unknown.

This found one defect in eight changes, among them Access policies, DNS records and the TLS version. After a lost answer the planner settled too early, let a newer change run and called it done, and then the old write landed on top.
#89 has fixed it (a0b5f2a). A target now stays closed for 15 minutes after a lost answer, and for a day with DNS. That is a bound and not a proof: a write that lands even later is not caught.

Approvals and the ledger are the planner's own stand-ins here, not #83 and #84. For #98 the handle of a secret is swapped for a made-up value, as the broker would do, and what resolvers answer is made up as well. That is why these variants still count as blocked in the table of reading tools.

## Releases

`releases.ts` runs whole development releases of #96, from the checked package to the healthy deployment, with 25 checks:
exact upload and deployment; nothing serves before the second approval; five kinds of wrong approval at both steps; a release or an upload by someone else in between; an unhealthy or old version; a production target; no credential; and eight faults for the upload and for the traffic step, up to a call that takes effect ten minutes late.
With a willing approver and an hour of time, each step takes effect at most once, and "done" is only said when the approved version has all the traffic.

The code of #96 expects that the `etag` of a version is the digest that this project computes. Cloudflare does not publish what it is. When it is something else, the release is refused before anything is sent (tested). So **no release can run on a real account until that is known**.
Health answers, approvals and ledger are stand-ins. The route through Workers Builds is not covered.

## Receipts

`receipts/` has one file for each time all open branches were merged and tested together: every commit, the resulting tree, test totals, the cause of each failure and the conformance digests. A receipt says what was seen then. It is never edited to match a later state, except to say that a cause was fixed.

## Checks

Each runs for each enabled operation and each of the six profiles, on a new provider.

| Check | A broker fails when |
|---|---|
| success | The calls, the answer or the effects differ from the independent ones. A request has a query or body field that is not in `requests.json`, carries a secret, or reads with another credential than the one for reading. `data` is null, or `observedAt` lies outside the call |
| one-of-many | An operation of several calls has one refused, and the answer does not say that something is missing |
| closed-input, invalid-target | Extra fields, a wrong kind or an unknown handle get further than a denial, or reach the provider |
| isolation | Another project, zone or environment can be reached, or the denial shows that it exists |
| missing-scope, dead-credential | It succeeds, or falls back to another credential, also when the credential ends after a good answer. A list may come from its snapshot for five minutes (#85) |
| errors | One of 15 provider failures gets another code, comes with data, or is tried too often. A denial is called worth another try, or a wait is shorter than the provider asked |
| retry-after, recovers, deadline, cancellation | It ignores `Retry-After`, gives up at once, runs too long, or sends after a cancel |
| pagination | Items are lost or doubled, a loop does not end, or a continuation works for someone else or a day later |
| provider-mixup | Another project's data in a reply is shown, or a gap is called a success |
| redaction | A credential, canary, provider id or instruction appears in an answer, an error or the audit |
| audit | A call or denial leaves no record that names who, which tool and the outcome, or something is sent when no record can be made |
| approval-to-read | Sensitive content is read without an approval, after it expired, with someone else's, or with one for another tool |
| provider-request, not-a-tool | An internal call goes to another endpoint, or a caller can use it as a tool |
| approval, single-use, drift | A write goes out without a fitting approval, twice, or after the target changed |
| lost-answer | A write with a lost answer is called failed, or is sent again |

An enabled operation without an independent answer fails. So does one without a source for its permission. If that source is only a proposal, the row is `blocked`.

Outcomes are `tested`, `blocked`, `skipped` (does not apply) and `failed`. The verdict is `pass` only when nothing failed and nothing is blocked. The digest does not depend on the order of the cases.

## Releases to production and the way back

`recoveries.ts` drives the release cases of #99 with the simulator as the provider: two shares, a rollback of both sides, a new migration, a broken earlier frontend, no fitting approval, someone else in between, bad or missing numbers, and eight provider failures for each side. 26 checks, and 10 planted defects are each found. The code expects the etag of a version to be the digest of its content. Nobody has confirmed that Cloudflare does this, so the simulator is told to do it.

## Tools that send nothing

`locals.ts` checks jobs (#100), usage (#93) and health (#92) behind the real server, policy engine and ledger, on the host of #94.
The facts are made up, and the answers were worked out by hand. Example: two projects made 20 million requests, 10 million are free, and a million costs 0.30. The whole is 3.00 and the part of the project with 12 million is 1.80.

- Usage and health: the right numbers, no approval, one for something else, one that ran out, a handle of nobody or of another agent, a missing right, an ended session, no ledger, a source that is unreadable or breaks, no agreed rule for a shared cost, extra fields, a window that is too long, and the same question twice.
- Jobs: runs once, another agent, an unknown job, stopped before it was sent, stopped too late, stopped twice, only by an operator, many questions, no ledger, an ended session.

Three mistakes were in this suite and not in the tools: usage needs a person's approval, a shared cost needs an agreed rule, and a closed bill is a full answer.
In the table of reading tools these seven operations still count as blocked, because they run on another host.

## On `main`

All parts are on `main` since 25 December 2026. One command runs both compositions, all six profiles and the seven other suites, and fails when a check fails or an area judges nothing. A failure on the list of known ones is counted apart, and still fails the command. It does not fail when more is blocked, so read that column. It takes three to four minutes on four cores:

```bash
node bin/run.mjs scripts/measure-conformance.ts
```

On `84933b5` with the code of this change, all simulated. The stand-in and the identity composition gave the same numbers, and they are those of `ff63b10` (receipt `2026-12-25-13.json`):

| Area | Judged | Failed | Blocked | Not applicable |
|---|---:|---:|---:|---:|
| Read-only operations | 414 | 0 | 0 | 222 |
| Contract compliance | 840 | 0 | 0 | 271 |
| Refusal | 695 | 0 | 0 | 0 |
| Authentication | 228 | 0 | 0 | 90 |
| Permission requirements | 282 | 0 | 23 | 428 |
| Redaction and audit | 546 | 0 | 0 | 90 |
| Cross-project isolation | 414 | 0 | 0 | 222 |
| Rate limiting and retries | 456 | 0 | 0 | 180 |
| Pagination | 40 | 0 | 0 | 278 |
| Write policy in the reading suite | 0 | 0 | 0 | 1272 |
| Operations the suite cannot drive | 0 | 0 | 44 | 0 |
| **All** | 3915 | 0 | 67 | 3053 |

| Suite | Judged | Failed | Of those, known and reported |
|---|---:|---:|---:|
| Write operations | 350 | 0 | 0 |
| Deployment to development | 25 | 0 | 0 |
| Production release and rollback | 26 | 0 | 0 |
| Jobs, usage and health | 85 | 0 | 0 |
| Planning and validating a change | 132 | 0 | 0 |
| Optional services, switched on (stand-in) | 449 | 6 | 6 |
| Optional services, switched on (identity) | 449 | 6 | 6 |

The six failures are one defect in six profiles: `capability.inspect/workflows` counts a version that belongs to another workflow. It was reported on 26 December 2026, and until it is fixed the command ends with 1.

**Planning.** `planners.ts` runs `change.plan` and `change.validate` for create, configure, update, deploy, rollback and delete, with 11 checks each: the right plan, closed input, handles of nobody, the state or the owner of another resource, an old look, a resource that could not be read, a source that breaks, no ledger, forbidden text, and the same question twice. The answers are in `expectations.planners.json`, worked out by hand. A planner sends nothing, so a broken source takes the place of a provider error. Twelve planted defects are each found. These run in the planner's own in-memory world, so the twelve rows of the main table stay blocked.

**Optional services.** The simulator holds one of each of the five services of #88 when `optionalServices` is set. `expectations.optional.json` says what each may answer. Three planted defects are each found.

"Judged" is the denominator of "Failed". Read them with these limits:

- **Blocked is not passed.** 44 of the 67 are operations that this table cannot drive: 12 planning, 8 state, 9 edge, 6 release and 2 posture operations, and 7 for jobs, usage and health. The suites below the table drive most of them on other hosts, with stand-ins for approvals and ledger. Posture has only its own tests. The other 23 are permissions whose source is a proposal and not the provider.
- **No write is judged in the main table.** Its 1,272 rows about approval, single use, drift and lost answers are all "not applicable", because every operation it can drive only reads. The evidence for writes is the 350 checks.
- **Pagination** rests on 40 rows: few operations return pages.

## Observed before, on merged branches

The totals of runs 5 to 12 count a row that belongs to no profile six times. Counted once, 4990 tested and 402 blocked are 3915 and 67, as above. So the numbers of run 13 are no loss of coverage: all twelve digests are the same as in run 12.

Blocked is not passed. With the code of run 9 those are 67 for each profile: the planner's 12 variants, 3 release writes of #96 and 3 of #99, 8 state changes, 9 edge changes, 2 posture tools, 7 tools for jobs, usage and health, and 23 permissions whose source is only a proposal. A test names the tools, so none can drop out unseen.

| Run | Result |
|---|---|
| Reference broker, 9 operations, 6 profiles | 621 tested, 0 failed, 9 blocked, 272 not applicable |
| Reading tools of integration run 3, stand-in | 3338 tested, 474 failed, 18 blocked. All causes were reported to their owners |
| Run 5 | Stand-in: 4696 tested, 84 failed, 204 blocked. Identity: 4684 tested, 96 failed, 204 blocked |
| Run 6, 25 branches (policy da1a4f2, audit 10c70e6, controls 99eb494, graph 69ecc32 and 21 more) | Stand-in and identity: 4792 tested each, 0 failed, 216 blocked, 3134 not applicable |
| Run 7, 26 branches (receipt `2026-12-24-7.json`) | Stand-in and identity: 4858 tested each, 0 failed, 324 blocked, 3134 not applicable |
| Run 8, 27 branches, with the host of #94 and #100 (receipt `2026-12-24-8.json`) | Stand-in and identity: 4900 tested each, 0 failed, 366 blocked, 3182 not applicable |
| Run 9, 28 branches, with the stricter checks (receipt `2026-12-25-9.json`) | Stand-in and identity: 4990 tested each, 0 failed, 402 blocked, 3428 not applicable. The whole tree: 1666 tests, 1661 passed, 5 skipped because they need a clone of the product |
| Run 10, with the repairs of #99 and #106 (receipt `2026-12-25-10.json`) | The same numbers in both compositions. The whole tree: 1681 tests, 1676 passed, 5 skipped |
| Run 11, after a change in #95 (receipt `2026-12-25-11.json`) | The same numbers in both compositions. The whole tree: 1684 tests, 1679 passed, 5 skipped |
| Run 12, with the new ledger of #84 (receipt `2026-12-25-12.json`) | The same numbers in both compositions. The whole tree: 1702 tests, 1697 passed, 5 skipped. A first try had 20 failures: the ledger had changed two of its interfaces, and #94's host and one test of #106 had not followed yet |
| The same with one defect, for 39 defects | The suite fails each time, on the check named in the test |
| State and edge changes, 350 cases | First 342 passed and 8 failed (the late write described above). With the planner at a0b5f2a: 350 passed, and 20 planted defects were each found. The first run showed that the simulator ignored the storage class of a new bucket (#74, fixed) |
| Jobs, usage and health, 85 checks with the code of run 8 | 85 passed, and 15 planted defects were each found |
| Releases, 25 checks with the code of run 7 | 25 passed, and 10 planted defects were each found |

A success: `worker.inspect/settings` sends one call and shows five bindings as handles, without the text binding.
A refusal: the same request with borealis's handle is denied like an unknown handle, with no call.

The nine blocked rows are the two local planners, which the reference broker does not have, and seven permissions that are proposals only.

## Add or change an answer

1. Write the entry in `expectations.json` from the issue, not from the broker's output. Give `why`.
2. `{name}` is replaced for each profile. Matchers are listed at `differences` in `expectations.ts`.
3. Someone who did not write the adapter reviews it and puts their name in `reviewer`. Until then every report says that there is no reviewer.

## Find one failure

Pass `profiles: ['aurora-production']` and `checks: ['pagination']`. The detail says what differed. It never repeats a value, because the value may be the leak.

## A second, independent review

A second agent, which had not written the suite, reviewed it. It found gaps where a wrong broker would have passed. These are closed, and each has a planted defect that is now found: a secret or an extra field in a query, a cached answer after the credential ended, a denial that is worth another try, a wait that is too short, a time in the future, `data: null`, a missing optional field, a continuation that never ends, an audit record without the caller, and one failed read of several that nobody hears about. The changes, releases and recoveries now compare queries as well, and an upload may only have the fields of #96.

The stricter checks found one fault in real code: 401 and 403 from the provider were marked as worth another try. Its owner fixed it in 156907b.
This was a review by an agent. No person has reviewed the answers.

## Limits

- An invented entry in `evidenceRefs`, or a warning that is missing, is not noticed.
- `??` marks a field that may be left out, mostly `revision` where the provider sends none. Its value is still compared when it is there.
- The reference broker in the tests exists to test this suite. It is not the connector.
- `errors.json` allows two codes where #62 leaves room for two readings. Tighten it when #82 has decided.
- Rows about versions, builds, deployments and routes name no project, so no adapter could notice another project's row in them. `provider-mixup` is skipped there, with that reason.
- The identity composition covers reads. The state changes run with stand-ins for approvals and ledger. The planner's own tools (#89) run in their own world and not behind this broker.
- In the main table the optional services are checked while disabled. The shapes the simulator gives them come from documentation and not from an account.
- Not covered: a real process boundary.
- Ownership of the expectations is with one session so far. They need an independent review.

## Roll back

Remove the conformance directories and this file.

## identity.inspect

`tests/cloudflare/verification/conformance/inspections.ts` holds what the three views must answer, worked out by hand for one invented tenant with six grants, of which one may be relied on. Each view goes through 13 checks. `checkInspections(ask)` takes the way to ask, so a host can go through the same checks. The operation is registered. The host answers it through `identityBroker` (`docs/cloudflare/mcp/host.md`). The broker for reads (`broker-release/compose.ts`), which the main table uses, sends provider reads only and answers `UNAVAILABLE`, as for every local operation. In the main table it is therefore `blocked`, and not passed.

All 39 pass since #153. Before, three failed: the permissions view listed a grant as verified although its credential was never checked, or too long ago.
