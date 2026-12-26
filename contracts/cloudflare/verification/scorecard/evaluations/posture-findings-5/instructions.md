# Posture rules, as documented

## Rules

Versions: `tls-mode` 1, `tls-minimum` 1, `dns-exposure` 3, `waf-phase` 3, `access-coverage` 3, `api-inventory` 2, `grant-excess` 2, `binding-drift` 3, `dependency-advisory` 3, `worker-exposure` 1, `storage-exposure` 2.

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
`public-bucket-not-in-baseline`. That is no finding, since nobody has said what is right for it.

Version 2 of `storage-exposure` no longer passes a domain in a zone that is not assigned when the
provider does not say whether it is on. It also gives each set of public domains a condition of its own,
`domains-…`, so an exception for one domain does not cover the next.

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



# How to write a case and a label

A case is `{"id": "set5-001", "area": "tls", "change": {"/path/in/world": value}}`. The world is `world.json`: one healthy project. A change sets
one path (JSON pointer). `"(removed)"` removes the key. A path that ends in `/-` appends to a list. A word such as `DENIED`, `TIMEOUT`, `PROVIDER` or `THROTTLED` in
place of a whole provider answer means that the provider gave no answer. `null` for `worker`, `grants` or `dependencies` means that nobody read it.
Strings that start with `@` name resources of the project.

Public addresses: `/provider/subdomain` is `{"enabled", "previews_enabled"}` of the Worker `api-worker`. `/provider/developmentUrl` is `{"enabled"}` of the bucket `assets`.
`/provider/bucketDomains` is a list of `{"enabled": bool, "zone": "@here" | "@elsewhere"}`, where `@here` is the project's zone `site`, `@elsewhere` is a zone that is not assigned, and a missing key means
that the provider did not say it. `/baseline/workers` and `/baseline/buckets` say what is allowed.

Labels: `{"by": "...", "labels": {"set5-001": [["deviation","critical","tls-mode","site"]], "set5-002": []}}`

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


More about the format, since earlier authors stumbled over it:

- `/exceptions/-` appends an entry `{"id", "rule", "version", "targetRef": "@site", "subject": null, "conditions": ["mode-flexible"], "reason", "requestedBy": "person:x", "approvedBy": "person:y", "approvedAt", "expiresAt"}`.
  `rule` and `version` stand for the reference to the rule. An entry can be wrong on purpose. The conditions of the plain cases are `mode-<mode>` for `tls-mode`, `minimum-1-0` or `minimum-1-1` for `tls-minimum`, `not-proxied` for `dns-exposure` and `public-address-not-approved` for `worker-exposure` and for `r2.dev`.
- An accepted deviation is neither a deviation nor missing evidence, so it gets no label.
- The reading of a Worker never names an undeclared secret or variable. They stand in `/worker/others` as `{"type", "count"}`. In `/worker/bindings` a binding with a name is a resource.
- Do not make a whole document of the world invalid, for example a baseline without a required key. An invalid entry inside `/exceptions` is fine.
