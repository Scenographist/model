# Findings (#95)

`posture.assess` compares what was read from Cloudflare with a reviewed
baseline and gives findings. `posture.compare` says what became of one rule's
findings after a change. Both are class L. They read finished snapshots, make no
provider call and change nothing.

Everything here is offline and synthetic. A finding is advice. It shows that a
setting differs from the baseline. It does not show that anyone can exploit it,
and it cannot authorize a change.

## Use it

```ts
import { createControls } from '../controls/index.ts';
import { createPosture } from './index.ts'; // src/cloudflare/posture/findings

const controls = createControls({ session: inventory.session });
const posture = createPosture({ session: inventory.session, controls: controls.snapshots, baselines, exceptions });

// The host gathers readings that were already made.
const snapshotRef = posture.capture({ controls: [dnsRef, tlsRef, wafRef], workers: [settingsResult], identity: { report, observedAt }, dependencies });
const result = await posture.call('posture.assess', { v: 1, requestId, target: projectRef, snapshotRef, baselineRef, exceptionsRef });
```

| Reading | From |
| --- | --- |
| `controls` | Snapshot refs of `controls.inspect` (#90) |
| `workers` | Whole results of `worker.inspect` with the view `settings` (#86) |
| `identity` | The report of `identity.inspect` with the view `permissions` (#75) |
| `dependencies` | Package versions of one release, from its lockfile. The host supplies them |

`capture` is a function for the host and not a tool. It trusts the host to pass
real results. It refuses a reading of another project or environment, a time in
the future, and two readings of one thing.

`baselines` and `exceptions` give a document by ref. The broker holds these
documents, so a caller can name one but cannot send one.

## Rules, version 1

| Rule | Finds | Severity |
| --- | --- | --- |
| `tls-mode` | A mode that is not approved | Critical for `off` and `flexible`, otherwise high |
| `tls-minimum` | A lowest TLS version below the approved one | High |
| `dns-exposure` | An assigned record that is missing, not approved, of another type, or not proxied | High if an address is not proxied, otherwise medium. Low for other records nobody approved |
| `waf-phase` | An expected phase with no ruleset, no active rule, or a rule before it that skips everything | High |
| `access-coverage` | A missing application, or a policy that lets everyone in or bypasses the login | Critical, or high for a bypass that is limited |
| `api-inventory` | An operation that is missing, not approved, or has another HTTP method | Medium, or low if not approved |
| `grant-excess` | A verified permission that is not approved, or reaches further than approved | Critical if a reading credential can write, high for other write permissions, otherwise medium |
| `binding-drift` | A binding that differs from the configuration, or leads to a resource that is not assigned here | Critical if both, medium if only undeclared, otherwise high |
| `dependency-advisory` | A package version with a reviewed advisory | The advisory's own |

`contracts/cloudflare/posture/findings/rules.v1.json` has the text of each rule.
Give a rule a new version whenever a change alters what it decides. The
comparison refuses to mix versions, so an edited rule cannot look like a fix.

## Deviation or missing evidence

| Classification | Meaning |
| --- | --- |
| `deviation` | Something was seen that the baseline does not allow |
| `missing-evidence` | It was not read, could not be read, or was read too long ago. Severity is `not-rated` and there is no proposal |
| `accepted` | A deviation that a valid exception covers. The severity stays |

Coverage assumptions:

- A pass needs evidence. The `summary` counts what passed, so an empty list of
  findings with nothing passed means that nothing was checked.
- Evidence older than `maxAgeMinutes` of the baseline is missing evidence.
- Account-wide firewall rulesets are not read (#90). So a `waf-phase` finding has
  medium confidence at most.
- A skip rule in an earlier firewall phase can switch off a later one. #90 does
  not show which phases a rule skips, so the later phase is then unknown.
- Access shows which kinds of condition a policy has, and not their values. A
  policy for "any login method" passes, although it can admit anyone who
  can receive a one-time code. Review such policies by hand.
- Only assigned resources are checked. A stranger's record is never reported.
- `api-inventory` says what API Shield lists. It does not say that API Shield
  enforces anything.
- An advisory needs a review and an exact version of the form `1.2.3`. Another
  form, such as a pre-release, is unknown. An advisory without a review is
  ignored, with the warning `unreviewed-advisory-ignored`.
- A Worker that was read without its configuration gives missing evidence. It
  does not give drift.

A tool that needs no provider has no pages. If there are more than 500 findings,
the worst 500 are shown with the warning `truncated`. The counts always cover all.

## Exceptions

An exception names one rule version, one resource, one subject if there is one,
and each condition that it accepts. It has a reason, and a person who asked and
another who approved. It ends after at most 90 days.

An exception does not cover a new condition. If `full` was accepted and the mode
becomes `flexible`, the finding is a deviation again with `does-not-cover`. A new
rule version ends all exceptions for the old one.

To review one:

1. Read the finding and its evidence.
2. Ask whether the reason still holds and who fixes the gap by when.
3. Approve a new end in a pull request, or remove the exception.

Accepting a gap does not close it. `posture.compare` still says `unchanged`.

## Check a fix

A finding may hold a proposal for `change.plan` (#89). It names the action, the
kind and what is still needed. It holds no values and no approval. Where the
finding does not name the exact resource, such as one policy of an application,
`needs` contains `target` and a person has to choose it. There is no proposal
where `change.plan` cannot help, such as for a phase without a ruleset.

1. Plan, approve and apply the change with #89, #83 and #84. Or do it by hand.
2. Run the inspection in `verification` again. Do not reuse the old snapshot.
3. Capture and assess with the same baseline.
4. Call `posture.compare` with both assessments and the finding's `ruleRef`.

| Verdict | Meaning |
| --- | --- |
| `fixed` | At least one deviation is gone, seen in a newer reading. Nothing is open, new or unseen |
| `unchanged` | A deviation is still there (`unresolved`), or there was none |
| `regressed` | A deviation is new (`introduced`), or an old one has `worsened` |
| `unknown` | Evidence is missing before or after, nothing was read again, or the rule version or baseline differs |

The worst news decides, in the order `regressed`, `unknown`, `unchanged`,
`fixed`. Every row stays in `changes`, so one fix cannot hide what is open.

Snapshots, postures and assessments end with the authority that they were made
under. After a new policy revision, assess again before and after the change.
Assessments end after a day, and snapshots of #90 after an hour.

## How well it finds things

`tests/cloudflare/posture/findings/corpus/` has 145 synthetic cases. Each is a
small change to one project (`world.json`), sent through the real reader of #90,
`capture` and `posture.assess`. Workers, grants and packages enter as finished
readings.

| Labels | Cases | Clean | TP | FP | FN | Critical found | Recall | False positives |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `author` | 145 | 43 | 80 | 0 | 0 | 26 of 26 | 100% | 0 of 43 clean cases |

**These numbers are not independent.** One author wrote the rules, the cases and
the labels. The labels were written before the first run and all agreed in it.
That shows that the code does what its author meant. It does not show that the
rules are right, or how they do on real configurations. The CF-P3 threshold of
#62 stays open until somebody else has labelled cases.

### Label the cases independently

1. Read `corpus/world.json` and `corpus/cases.json`, and the rule table above. Do
   not open `labels.author.json`, `evaluation.v1.json` or the rules' code.
2. Write `corpus/labels.<name>.json`:

   ```json
   { "by": "who, and what they had seen", "labels": { "case-001": [], "case-002": [["deviation", "critical", "tls-mode", "site"]] } }
   ```

   Each label is a classification, a severity (`not-rated` for missing evidence),
   a rule, a resource and, for firewall phases, grants, bindings and advisories, a
   subject. An empty list is a clean case.
3. Run `UPDATE_EXAMPLES=1 npm test -- tests/cloudflare/posture/findings/examples.test.ts`, then the
   tests of this folder. They hold every set of labels to the thresholds.
4. Report each difference. Do not change a rule to fit these cases. For a real
   holdout, write new cases and keep them out of this repository until the rules
   are frozen.

## When it refuses

| Answer | Reason |
| --- | --- |
| `DENIED` | The target is not this project, or the baseline or exceptions are unknown, not valid or of another project. All look the same |
| `STALE` | The posture or assessment is unknown, has ended, or belongs to another authority |
| `INVALID` (thrown) | The request does not fit its schema |

`examples.json` in the contracts folder has findings, a fix, an unknown and two
refusals. The tests create it, so it cannot drift.

## Roll back

Revert the pull request. Nothing is stored outside the process, and no other
module imports this one.
