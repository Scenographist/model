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
const snapshotRef = posture.capture({ controls: [dnsRef, tlsRef, wafRef], workers: [settingsResult], exposure: [exposureResult], buckets: [publicAccessResult], identity: { report, observedAt }, dependencies });
const result = await posture.call('posture.assess', { v: 1, requestId, target: projectRef, snapshotRef, baselineRef, exceptionsRef });
```

| Reading | From |
| --- | --- |
| `controls` | Snapshot refs of `controls.inspect` (#90) |
| `workers` | Whole results of `worker.inspect` with the view `settings` (#86) |
| `exposure` | Whole results of `worker.inspect` with the view `exposure` (#86) |
| `buckets` | Whole results of `state.inspect` with the view `publicAccess` (#87) |
| `identity` | The report of `identity.inspect` with the view `permissions` (#75) |
| `dependencies` | Package versions of one release, from its lockfile. The host supplies them |

`capture` is a function for the host and not a tool. It trusts the host to pass
real results. It refuses a reading of another project or environment, a time in
the future, and two readings of one thing.

`baselines` and `exceptions` give a document by ref. The broker holds these
documents, so a caller can name one but cannot send one.

## Rules

`tls-mode`, `tls-minimum`, `worker-exposure` and `storage-exposure` are version 1, `api-inventory` and `grant-excess`
version 2, and the other five version 3.

| Rule | Finds | Severity |
| --- | --- | --- |
| `tls-mode` | A mode that is not approved | Critical for `off` and `flexible`, otherwise high |
| `tls-minimum` | A lowest TLS version below the approved one | High |
| `dns-exposure` | An assigned record that is missing, not approved, of another type, or not proxied | High if an address is not proxied and that was not approved for its type, otherwise medium. Low for other records nobody approved |
| `waf-phase` | An expected phase with no ruleset, no active rule, or a rule that skips it for every request. A managed ruleset that overrides switch off, or set to log only, is not active | High |
| `access-coverage` | A missing application, one that is only a bookmark, a policy that lets everyone in, a bypass, or Service Auth that asks for no token or certificate | Critical, or high if limited to a place or another kind |
| `api-inventory` | An operation that is missing, not approved, or has another HTTP method | Medium, or low if not approved |
| `grant-excess` | A verified permission that is not approved, or reaches further than approved | Critical if a reading credential can write, high for other write permissions, otherwise medium |
| `binding-drift` | A binding that differs from the configuration, or leads to a resource that is not assigned here. Undeclared secrets count by type, without names | Critical if both, medium if only undeclared, otherwise high |
| `dependency-advisory` | A package version with a reviewed advisory | The advisory's own |
| `worker-exposure` | A `workers.dev` address, or addresses of single versions, that the baseline does not allow for this Worker | High |
| `storage-exposure` | A public `r2.dev` address or custom domain that the baseline does not allow for this bucket, or a public domain in a zone that is not assigned here | Critical for `r2.dev`, otherwise high |

The last two check only the Workers and buckets that the baseline lists under `workers` and
`buckets`. Both lists are optional, so a baseline from before these rules is still valid. The
`summary` then shows that nothing passed for them. If a captured Worker or bucket is public and the
baseline does not name it, the answer has the warning `public-worker-not-in-baseline` or
`public-bucket-not-in-baseline`. That is no finding, since nobody has said what is right for it. If it is
not even known whether it is public, the warning is `worker-exposure-not-known` or `bucket-exposure-not-known`.

Version 2 of `storage-exposure` no longer passes a domain in a zone that is not assigned when the
provider does not say whether it is on. It also gives each set of public domains a condition of its own,
`domains-…`, so an exception for one domain does not cover the next. What could not be read next to a public
domain is a condition too. A zone that another account holds now is not ours any more, and one whose owner
cannot be confirmed is unknown, whatever the assignment says.

Every finding also has a `source`, which is the reading that it comes from, and `observedAt`, the
time of that reading. Without a reading there is no time. `limitations` says what the finding
does not show.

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
- A verdict counts only with a reading of the captured posture behind it. Without one it is missing evidence
  (`evidence-not-in-posture`), also when a rule says that all is well.
- Account-wide firewall rulesets are not read (#90). So a `waf-phase` finding has
  medium confidence at most.
- A skip rule in an earlier firewall phase can switch off a later one. That is a
  deviation when it surely runs for every request, and otherwise unknown.
- A skip for some requests may cover any share of them. If the baseline says
  `reach: all`, the phase is then unknown. With `reach: any` some protection is
  enough, so such a skip is not reported. A person who accepts a narrow skip in
  a managed phase has to choose `any` in the baseline.
- If overrides change single rules or categories of a managed ruleset, the phase is
  unknown, unless another rule protects it. #90 does not show which ones they
  change. A ruleset that Cloudflare does not manage is not read when another one
  runs it. It may hold a skip, so what follows it is unknown too.
- Access decides Bypass and Service Auth policies first, so a policy that denies
  cannot stop them. A policy without a precedence can be anywhere among the rest.
- Access shows which kinds of condition a policy has, and not their values. A
  policy for "any login method" passes, although it can admit anyone who
  can receive a one-time code. So does one for an Access group, which can contain
  everyone. Review such policies by hand. A kind that #90 does not know is unknown.
- An Access policy can protect a `workers.dev` address or a custom domain of a bucket.
  Neither rule looks for one. So `worker-exposure` has medium confidence at most.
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

**An exception that is not valid covers nothing, and it hides nothing.** The finding stays a deviation with its evidence, and its
`exception` has the state `invalid` with the `problems`. The answer lists every such entry in `exceptions.rejected` and warns
with `exception-rejected`. The other entries still count.

| Problem | Meaning |
| --- | --- |
| `self-approved` | One person asked and approved |
| `no-approver` | Nobody approved, or not a person |
| `no-end`, `too-long` | It has no end after its approval, or ends more than 90 days after it |
| `id-used-twice` | Two entries have one id. Neither counts, since nobody can say which one was approved |
| `malformed` | Anything else that does not fit the schema, such as no conditions |

A document that does not fit around its entries counts for nothing as a whole: `exceptions.state` is `not-usable`. A document
of another project or environment, or one that does not exist, is refused as before.

An exception does not cover a new condition. If `full` was accepted and the mode
becomes `flexible`, the finding is a deviation again with `does-not-cover`. A new
rule version ends all exceptions for the old one.

Conditions hold the value where it can change for the worse: the TLS mode, the
type of a record, the method of an operation, the number of undeclared secrets and
the severity of an advisory. `policies-…` stands for the kinds in the policies that
were found, and `to-…` for the resource that a binding leads to, so any change of
these needs a new exception. What could not be read next to a found policy is a
condition too. Conditions do not hold what #90 hides, such as where a record points
or which addresses a bypass is for, and not which resource a binding leads to
outside this project.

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
| `regressed` | A deviation is new (`introduced`), or an old one has `worsened`: a higher severity, or something on top |
| `unknown` | Evidence is missing before or after, the second reading is by now older than `maxAgeMinutes` (`evidence-too-old`), nothing was read again, the rule version or baseline differs, or there is another gap of the same severity instead (`different-gap`) |

Compare soon after the second reading, or read again. `fixed` says how it was at `observedAt`, and nobody watches it afterwards.

The worst news decides, in the order `regressed`, `unknown`, `unchanged`,
`fixed`. Every row stays in `changes`, so one fix cannot hide what is open.

Snapshots, postures and assessments end with the authority that they were made
under. After a new policy revision, assess again before and after the change.
Assessments end after a day, and snapshots of #90 after an hour.

## How well it finds things

`tests/cloudflare/posture/findings/corpus/` has 163 synthetic cases. Each is a
small change to one project (`world.json`), sent through the real reader of #90,
`capture` and `posture.assess`. Public addresses go through the real
readers of #86 and #87. Bindings, grants and packages enter as finished readings.

| Labels | Rules | Cases | Clean | TP | FP | FN | Critical found | Recall | False positives |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `author` | Current | 163 | 47 | 92 | 0 | 0 | 28 of 28 | 100% | 0 of 47 clean cases |
| `session-6` | Version 1 | 145 | 43 | 64 | 16 | 18 | **20 of 26** | **78%** | 0 of 43 clean cases |

Session 6 then had another model agent write 120 new cases for version 2, which had
seen only this document's rules, `world.json` and 12 cases without labels. The
[cases, labels and score](https://github.com/Scenographist/model/tree/cf/scorecard/contracts/cloudflare/verification/scorecard/evaluations/posture-findings-2)
are on the branch `cf/scorecard`. 117 ran. All 32 critical cases were found, recall was
**92.4%** (73 of 79), 5 findings were wrong, and none of 35 clean cases was flagged. The
agent named resources, times and binding states that do not exist here, because
this document did not list them. It does now. That set is used up as well.

A third set tested the rules at commit `0a2a54b`. One model agent wrote and labelled 130
new cases, and a second labelled them again without seeing the first labels. They
agree on all of them. The
[record](https://github.com/Scenographist/model/tree/cf/scorecard/contracts/cloudflare/verification/scorecard/evaluations/posture-findings-3)
says: all 30 critical cases found, recall **98.75%** (79 of 80), 1 wrong finding, and none
of 45 clean cases flagged. One rule has changed since: an address without a proxy is now
high where only a mail record was approved without one (`dns-exposure` version 3).

A fourth set tested the 11 rules at commit `c4d189a`, with 160 cases by two model agents and second labels by two others. 130 of them are new and differ from each other.
Of the 156 cases with an answer, all 44 critical deviations were found, precision and recall are both **97.2%** (105 of 108),
and none of 54 clean cases was flagged. The tool refused 4 cases because of an exception that is not valid. If these count as missed,
recall is **93.75%** and 44 of 47 critical deviations were found, which is **below the target**. See
[the record](../verification/scorecard.md#posture-findings-4-the-11-rules-of-95-at-c4d189a). `storage-exposure` has changed since,
because a review found a false pass that no case covered.

The repair is that an exception that is not valid falls away alone. A fifth set then tested the rules at `2e1c9f3` with 130 new cases, which were pushed
before their only run. It found 108 of 108 deviations and 35 of 35 critical ones, refused nothing, and flagged 1 of 50 clean cases. See
[the record](../verification/scorecard.md#posture-findings-5-the-11-rules-of-95-at-2e1c9f3).

**The numbers of #62 were reached in the third and the fifth set, and the target stays open.** It
needs people as judges. All judges were model agents of one kind, and all evidence is
synthetic.

- `author` is not independent. One author wrote the rules, the cases and these
  labels, before the first run. That shows only that the code does what its
  author meant.
- `session-6` was labelled blind by another model agent, not a person. It had read
  this document, with the author's totals in it. Its score stands as it was handed in,
  against what version 1 found (`corpus/findings.rules-v1.json`). The current rules
  are not scored on it, because their author had seen these labels.

Looked at afterwards, and so no longer blind, the 30 differing cases of `session-6` have
these causes:

- **Names (12 false positives and 12 misses).** This document did not say how to
  write a permission, or which resource an advisory belongs to. With these two
  matched, the score is 24 of 26 and 93%.
- **Grants on a zone (3 and 3).** The rule reports them on the account, so that a
  grant with another scope is the same finding. The labels name the zone. With
  this matched too, it is 26 of 26 and 96%. A review then showed that this was a
  fault: an exception for one zone also covered the whole account. Version 2 names
  the zone.
- **Values that are not known (cases 032 and 088).** The rules say missing evidence
  for a record type or method that #90 does not know. The labels say deviation.
- **A phase with only a stranger's ruleset (case 058).** The rules say missing
  evidence, since nothing shows whether it protects. The labels say deviation.
- **A Worker read in part (case 112).** The rules still report a drift that was
  seen. The labels report only the missing evidence.
- **How much missing evidence is listed.** The rules also list what depends on the
  missing part, such as records that nobody approved. For Access they leave out
  an application that may be public (case 074), and the labels do not.

Apart from the zone, no rule was changed for any of these. A person has to decide
the open ones.

Versions 2 and 3 came from reviews of the code. One change of version 3, about skips
for some requests, also answers a difference in the new cases. They also changed the
corpus: a skip rule in a case now says what it skips, as the provider requires, two
exceptions name the current version, and eight labels of the author follow the new rules.

### Label the cases independently

1. Read `corpus/world.json` and `corpus/cases.json`, and the rule table above. Do
   not open `labels.author.json`, `evaluation.v1.json` or the rules' code.
2. Write `corpus/labels.<name>.json`:

   ```json
   { "by": "who, and what they had seen", "labels": { "case-001": [], "case-002": [["deviation", "critical", "tls-mode", "site"]] } }
   ```

   Each label is a classification, a severity (`not-rated` for missing evidence),
   a rule, a resource and, for firewall phases, grants, bindings and advisories, a
   subject. An empty list is a clean case. The names are:

   | Rule | Resource | Subject |
   | --- | --- | --- |
   | `tls-mode`, `tls-minimum` | The zone | None |
   | `dns-exposure`, `access-coverage`, `api-inventory` | The record, application or operation | None |
   | `waf-phase` | The zone | The phase |
   | `grant-excess` | The account or zone of the grant | Slot and permission, such as `read DNS Write` |
   | `binding-drift` | The Worker | The binding, or `type secret_text` for undeclared secrets |
   | `dependency-advisory` | The Worker that holds the packages | The advisory |
   | `worker-exposure` | The Worker | `workers.dev` or `version-urls` |
   | `storage-exposure` | The bucket | `r2.dev` or `custom-domains` |

   Where a whole reading is missing, the resource is `project` for grants, and for
   packages, without a subject.
   What a case can use:

   - The clock stands at `2026-01-01T00:00:00.000Z`. An exception approved later than
     that is not valid yet.
   - Assigned names are `www`, `api`, `mail`, `old` (records), `custom-rules`,
     `rate-limit`, `managed-rules` (rulesets), `admin`, `ops`, `docs` (applications),
     `create-project`, `list-projects`, `legacy` (operations), `api-worker`, `assets` (bucket), `site`
     and `main`. Of these, `old` and `legacy` are assigned and not approved. Another
     name in `otherDns`, `otherApi` or `otherRulesets` is a stranger's.
   - A binding has the `state` `matched`, `drifted`, `undeclared`, `absent` or
     `unknown`, and the `targetState` `assigned`, `not-assigned`, `unknown` or `none`.
3. Run `UPDATE_EXAMPLES=1 npm test -- tests/cloudflare/posture/findings/examples.test.ts`, then the
   tests of this folder. They hold every set of labels to the thresholds, except
   those that `corpus.test.ts` lists for version 1, with their score.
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

Remove the [pipeline](pipeline.md) first, which is the only module that imports this one. Then
revert the pull request. Nothing is stored outside the process.
