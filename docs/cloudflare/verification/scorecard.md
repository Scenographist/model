# Phase scorecards (CF-V3)

`score({ phase, runRefs, manifestRef, thresholdVersion }, store, now)` turns recorded runs into one report for a phase of #62.
It is local work. It calls nobody and enables nothing. **No phase is qualified today.** Every result in this repository so far is simulated.

## Read a scorecard

| Field | Meaning |
|---|---|
| `decision` | `eligible`: a person may now decide. `blocked`: something is missing. `failed`: a gate or a boundary was broken |
| `rehearsal` | What the numbers say, leaving aside where they come from. A simulator can reach `pass` here and still be `blocked` |
| `gates` | For each gate: count, sample, the evidence used, and whether it qualifies |
| `metrics` | Calls per completed task, latency p50 and p95, cost per verified result, recovery, remediation and deployment rates. `null` means unknown |
| `blockers`, `exclusions` | What stops the phase, and what was not counted |
| `reviewRef` | The independent reviewer, or null |

## Gates, version 1

From `thresholds.v1.json`, with the sentence of #62 for each. Rates are compared as whole numbers, so 98.99% is not 99%.

| Phase | Needs | Evidence |
|---|---|---|
| CF-P1 | Ids ≥99% and relations ≥99% of at least 100 cases; every unauthorized and stale request refused | Authorized sandbox |
| | Tool calls ≥95% and configuration ≥95% of at least 100 tasks | Blind |
| CF-P2 | 20 of 20 rehearsals, no duplicate effect | Fixture |
| | One real canary and its rollback | Authorized sandbox |
| CF-P3 | Every critical finding; recall ≥95%; false positives ≤5% of at least 40 clean cases; at least 100 cases, each judged by two people | Blind |
| CF-P4 | Every altered, expired and replayed approval refused; 10 of 10 incident drills and 10 of 10 rollback drills, in time, with two different receipts | Authorized sandbox |
| CF-P5 | 30 days, at least 100 reviewed decisions, low risk ≥95% right, every high risk escalated, kill switch tested | Real shadow |

Also needed: a reviewed receipt of the phase before, an independent sign-off, a cost baseline, a reviewed dataset, and for CF-P4 the signed runbook, for CF-P5 a named owner, a budget and an expiry.

## Rules that are easy to miss

- One critical event, in any run that is given, fails the phase, whatever the averages are.
- A frozen task without a result counts as wrong. Giving up counts as wrong, also on a clean security case.
- Real and simulated cases are never added together to fill a sample.
- An unknown cost makes the average unknown. It is not zero. Failed work is part of the price. The same holds for calls and latency: `null` is unknown, and it blocks where the phase has to record them. Calls that nobody counted also block the budget.
- Cost per verified result divides the exact total by the number of completed cases, then rounds to the nearest microdollar. Half a microdollar rounds up.
- A gap of more than two days between decisions starts the 30 days again.
- Every run in the manifest must be given. A dataset may be run once, and every frozen evaluation dataset must be run.
- A run that is left out of a gate is listed. When it fails that gate, the phase is blocked. A sandbox, shadow or production run without an authorization always blocks.
- A task may be in one dataset only. Each receipt proves one drill.
- Authors do not count as adjudicators or as reviewers of decisions.
- An unknown kind, label or value is refused, and so is a decision in the future. More calls than the frozen budget block.
- The receipt of the phase before must be the only one, and `store.scorecards` must hold its eligible scorecard.
- A simulated run that calls itself sandbox, shadow or production is refused.

## Make a run

1. Freeze the manifest first: commit, policy, client, environment, seed, query budget, hardware, and every task by id and digest. Keep the answers of evaluation tasks out of this repository.
2. Put fixtures that were used for building in the `development` split. A task that is in both splits is refused.
3. Record one result per task, with calls, time, cost or null, and any broken boundary.
4. Score it. The digest is the same every time for the same input.

Example of a success: 99 right of 100 ids passes `p1-ids`.
Example of a refusal: 98 of 100 fails, 99 of 99 is too small a sample, and 0 of 0 is missing.

## Evaluations on record

`contracts/cloudflare/verification/scorecard/evaluations/` keeps cases, labels, answers, the score and a digest of each file.
`evaluations.test.ts` checks the digests and counts the score a second time.

### `posture-findings-2`: the rules of #95, version 2 (a907314, with #90 at 5e87e26)

A model agent wrote 120 new cases with labels. It saw the rule text, the example project and 12 cases without labels. It saw no code and no earlier labels. The files were frozen by digest before the first run.

| Labels | Scored | Critical found | Recall | Wrong findings | Clean cases flagged |
|---|---|---|---|---|---|
| As written | 117 of 120 | 32 of 32 | **92.4%** (73 of 79), needs 95% | 5 | 0 of 35 |
| After repairs of format | 118 of 120 | 32 of 32 | 100% (79 of 79) | 0 | 0 of 36 |

**This does not meet the gate of CF-P3.** It needs a person, two judges for each case, 40 clean cases, and 95% as written.

- All 11 differences in the first row come from what the rule text does not say: the date of the test clock (5), which names are assigned (5) and the words for the state of a binding (1). `repairs.json` changes only these. It was written after the first run, so the second row is an explanation and not a result.
- Two cases never ran: an undeclared secret in the wrong form, and an exception of more than 90 days, which makes the tool refuse the whole request.
- After the repairs, 9 cases still differ in missing evidence or severity. In `holdout-032` a skip rule for one path should leave the phase unknown, by the text of #95. The tool passes it.
- The set is spent. The next score needs new cases.

### `posture-findings-3`: the rules of #95 at 0a2a54b (with #90 at 66e281d)

One model agent wrote 130 new cases with labels. A second one labelled the same cases without the first one's answers. Both saw only the rule text, the example project and 12 cases without labels. Both files were ready before the first run, and nothing was repaired afterwards.

| Scored | Critical found | Recall | Wrong findings | Clean cases flagged |
|---|---|---|---|---|
| 130 of 130 | 30 of 30 | **98.75%** (79 of 80), needs 95% | 1 | 0 of 45 |

**The numbers reach the target of CF-P3, and the gate is still not met.** It needs people as judges, and real evidence.

- The two judges agree on all 130 cases. They are the same kind of model and may make the same mistakes, so this is weaker than two people who agree.
- The one miss and the one wrong finding are the same case, `set3-086`: one undeclared secret. The tool names the secret, and the rule text says that names are left out. The real reader (#86) never gives such a secret by name, so this case cannot happen behind it.
- The score does not look at severity. In `set3-015` both judges say high for a mail record that became an address without proxy, and the tool says medium.
- In 6 more cases the tool lists missing evidence that the judges do not. Most of it depends on something else that is wrong or was not read.
- The set is spent. Afterwards #95 changed `dns-exposure` because of `set3-015` (6426fcb). The score then stays 98.75% and that case is high too, but this run is no longer blind. The changed rule has no blind score.

### `posture-findings-4`: the 11 rules of #95 at c4d189a

**A regression set that model agents wrote, not independent holdout evidence.** Two agents wrote 80 cases each, with labels. Two others labelled
them again without the first labels. All saw only the rule text, the example project and 12 cases without labels. Cases and labels were
committed (44f8eb3) before the first run. Only the session itself says so: that commit and the results reached GitHub in one push. `manifest.json` has the conditions, and `instructions.md` has what the agents read.

| Counted | Precision | Recall | Critical found | Clean cases flagged |
|---|---|---|---|---|
| The 156 cases with an answer | 97.2% (105 of 108) | 97.2% (105 of 108) | 44 of 44 | 0 of 54 |
| All 160, a refusal counts as missed | | **93.75%** (105 of 112), needs 95% | **44 of 47**, needs all | |
| The 130 that are new and different from each other, a refusal counts as missed | | **93.1%** (95 of 102), needs 95% | **40 of 43**, needs all | 0 of 43 |

**This does not meet the gate of CF-P3.** The strict row misses two targets, and no person judged anything.

**Not all cases are new.** 27 of the 160 make exactly the same change as a case of the author's corpus or of evaluation 2 or 3, and five pairs
are the same inside the set. The agents had not seen those cases. The last row leaves the repeats out.

| Also measured | Result |
|---|---|
| Missing evidence expected in 53 places | Said the same in 51, and in other words in 2. A rule never passed or stayed silent instead |
| Missing evidence that the labels do not have | 14 places |
| Evidence: without the reading that a deviation names as its source, that deviation has to go and all others have to stay | 108 of 108 |
| Names or identities of somebody else in an answer | 0 |
| Severity differs from the label | 1 |

- **Four cases have no answer** (`set4a-012`, `set4a-015`, `set4b-048`, `set4b-049`). An exception is longer than 90 days, or one person asked for it and
  approved it. The tool then refuses the whole request, and does not report the finding without the exception. Nothing passes, but nobody
  sees the deviation either. All four judgements expect it. This was a fault, and it is repaired since: such an exception alone counts for
  nothing. All four deviations are found now. That is a check on known cases, so the numbers above stay as they are.
- **`set4a-039` is a miss.** A rule skips the managed ruleset that the next rule runs. The labels say that nothing protects. The tool says that it does not know.
- **`set4a-077` and `set4b-014` are two misses and three wrong findings.** They have undeclared secrets by name, and the labels count them by type. The reader of
  #86 never gives such a name, so this cannot happen behind it. The rule text does not say so.
- The judges disagree on 2 of 160 cases, both about how to name an incomplete package list. They are the same kind of model and may make the same mistakes.
- In the first run 9 more cases stopped, because the runner did not know the source `lockfile` (7) and the test project could not leave out a tool without any
  answer (2). Only the runner and the test project were repaired. No rule, case or label was changed.
- **The set missed a real false pass.** Afterwards a review by another model session found that `storage-exposure` version 1 passes a
  domain in a foreign zone when the provider does not say whether it is on. No case here has that. So "no rule passed instead" is true
  for these cases only. Version 2 repairs it. It gives the same answers on all 160 cases, which is a check and not a new score.
- The set is spent. `evaluation.test.ts` runs it again and compares every rule that still has the evaluated version.

### `posture-findings-5`: the 11 rules of #95 at 2e1c9f3

**A regression set that model agents wrote, not independent holdout evidence.** It was made after the repair of the exceptions, in the same
way as the fourth: two agents wrote 70 cases each, and two others labelled them without the first labels. Ten cases that repeat an earlier
one were left out by a script. The other 130 were committed and **pushed at 7cba930 before the first run**, so GitHub has the order. Repairs
that a code review had asked for came between the freeze and the run. They came from that review and not from these cases. The set ran once.

| Counted | Precision | Recall | Critical found | Clean cases flagged |
|---|---|---|---|---|
| All 130. No case was refused | 99.1% (108 of 109) | 100% (108 of 108) | 35 of 35 | 1 of 50 |

With so few cases, 95% intervals (Wilson) reach down to 96.6% for the recall and 90.1% for the critical ones, and up to 10.5% for the
clean cases. **The gate of CF-P3 stays open**, since it needs people as judges. [What people have to do](human-evaluation.md).

| Also measured | Result |
|---|---|
| Cases with an exception, valid or not | 33. None was refused, and no invalid one hid a deviation |
| Missing evidence expected in 41 places | Said in all 41. A rule never passed or stayed silent instead |
| Missing evidence that the labels do not have | 7 places in 5 cases |
| Evidence: without the reading that a deviation names as its source, that deviation has to go and all others have to stay | 109 of 109 |
| Names or identities of somebody else in an answer | 0 |
| Severity differs from the label | 1 |

- **`set5b-020` is the wrong finding.** The reading says that there are zero undeclared secrets, and the rule reports the type. The reader of #86
  gives no type without a secret. The rule is not changed, since the set must not tune it.
- **`set5b-031` has another severity.** Nobody approved the record `old`, and the case also changes its type. The labels say low, and the tool medium.
- The 7 extra unknowns are caution: the lowest TLS version while TLS is off (055, 057), an override that names no rule (011), two
  rulesets in one phase (`set5a-057`) and an operation that nobody approved in a list that was not read (066).
- The second judges disagree on that last case only. They are the same kind of model and may make the same mistakes.
- **The set cannot show everything.** The review that ran at the same time found that a bucket domain passed in a zone that had left the
  account. A case cannot say that a zone moves, so no score would have shown it. It has a test of its own.
- One author reports that the brief of the session also reached it. It names earlier weak spots, without code or cases. See `manifest.json`.

## What has been scored

`node bin/run.mjs scripts/assess-stages.ts` puts today's results into the scorecards (`recorded.ts`). The receipt is `contracts/evaluation/stage-assessment.v1.json`, with the digests of the catalogue, the expectations, the reports and the label files.

| Phase | Fed with | Decision | Why |
|---|---|---|---|
| CF-P1 | 774 refusals from the conformance suite (#102), all refused | blocked | Simulated. Ids, relations, stale requests and client tasks are not measured |
| CF-P2 | nothing | blocked | The release checks are single cases, not 20 rehearsals of one release |
| CF-P3 | the newest security set with a recorded run, by case | failed | No case was judged by two people |
| CF-P4 | nothing | blocked | No drill in an authorized sandbox |
| CF-P5 | a simulated month of the shadow (#108) | failed | No decision was reviewed by a person. The days are simulated |

- `failed` in CF-P3 and CF-P5 means that a gate has evidence and does not meet its bar. The missing thing is people, not a wrong answer of the tool.
- The newest set counts, not the best one, and never two together: they ran on different versions of the rules.
- A security case counts as found only when every finding in it was found. Single findings are counted beside it, strictly: a renamed one is one missed and one wrong.
- Cases whose label only says that evidence is missing have no gate in #62. They are counted apart.

## Where #62 leaves room

| Question | Choice |
|---|---|
| "10/10 incident and rollback drills" | Ten of each |
| False-positive rate | Clean cases that were flagged, divided by all clean cases |
| Tool calls and configuration | Both are scored on all 100 tasks |
| How old a shadow period may be | Its last decision is at most 90 days old |
| Which evidence a fixture gate counts | The simulated runs. Real ones only when there are no others |
| A class without a number, such as stale requests | At least one case |

A change to a gate is a new version file, never an edit of version 1 after it was used.

## Tests

`boundaries.json` was written by hand from #62: each gate at its limit, just below it, and with too small a sample. The rates of three seeded sets are counted a second time in the test by different code.

## Limits

- The people in `reviewers`, `adjudicators` and `signOff` are names in a file. The scorecard checks that they differ from the authors, not that they exist or signed.
- It trusts the recorded results. It does not run the connector itself.
- The numbers in the tests are made up, including those that say "sandbox".

## Roll back

Remove the scorecard directories and this file.
