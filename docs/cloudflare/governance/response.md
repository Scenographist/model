# From an incident to a GitHub packet (CF-G2)

This takes a scoped alert, compares possible causes, and writes a repair proposal with an issue and a draft pull request.
**It has no authority.** It cannot publish, approve, deploy or change anything. Everything here ran on made-up evidence.

## Steps

```ts
const response = new Response(evidencePort, now);
const incident = response.investigate({ alertRef, windowRef, releaseRef });
const { plan, packet } = response.propose(incident.id);
```

1. A person reads the packet and gives a permission at the `PublishingDesk`. The host keeps the desk; the workflow has no access to it.
2. The desk looks on GitHub for the marker, then creates only what is missing. A remembered issue or pull number prevents a duplicate. An existing item counts as up to date only when the desk reads back the packet body. If a different packet for the same incident is already being published, the desk reports `BUSY`. After a lost answer that GitHub does not show, it sends nothing again until a person says `absent`. The desk has no way to merge, approve or run.
3. A person carries out the plan with the connector's own approval, and gives a receipt. The workflow reads the state back through its port. A receipt that does not agree is `NOT_SEEN` and moves nothing.
4. `verify` closes the incident only with proof.

## States

| State | Next | What moves it |
|---|---|---|
| `open` | `proposed`, `escalated` | `propose` |
| `proposed` | `published`, `open` | The desk published it, or the plan expired |
| `escalated` | `published` | A named role has to decide. This does not expire |
| `published` | `executed`, `open` | A receipt from a person, or the plan expired |
| `executed` | `resolved`, `unresolved` | `verify` |
| `unresolved` | `resolved`, `proposed`, `escalated` | Later proof, or a new proposal |
| `resolved`, `false-alarm` | `open` | A new alert. It is counted as a recurrence |

The same environment, release and symptom is one incident. Without a release, the resource takes its place.
When a resolved incident comes back, its packet has a new marker and gets a new issue, which names the first one.

## Causes

| Cause | Needs | Proposal |
|---|---|---|
| Bad release | A release before the first bad value | The previous release. With a migration since that release, or anywhere in the window when its time is not known, a database owner or service owner decides |
| Schema mismatch | D1 schema errors in the log | Database owner decides |
| Configuration change | A change before the first bad value | The previous configuration |
| Stale publication | The published version stays behind | Publish the current version |
| Failed rollback | Bad values after a rollback | Service owner decides |
| Provider outage | A provider status report | Provider support |
| Traffic surge | At least three times the usual requests | Budget owner, because capacity costs money |
| False alarm | One bad value at most, then three good ones | Nothing to repair |
| Unknown | Always on the list | Service owner decides |

`high` needs two kinds of evidence, nothing against it and every source available. Anything against it makes it `low`, and a low cause is never repaired.
Good values between the change and the first bad one count against a bad release and a configuration change. A value that is more than half way from the usual one to the limit is the fault on its way and does not count as good. So a fault that starts slowly, after values that still looked normal, goes to a person.
These are correlations. A person has to confirm the root cause.

## When there is no step to propose

A return is proposed only when the live state is exactly what the blamed change left, and nothing changed the resource after it. A later change at the same moment counts as well. "Publish the current version" needs the state from before the release, and no later change. In every other case the plan is an escalation to the service owner that says why. `outdated(id)` asks the same again at any later moment.

## Age

| What | Limit |
|---|---|
| Alert | At most 24 hours old, and not from the future |
| Window | At most 24 hours long, and it ended at most 2 hours ago. One that is still open ends now |
| Newest value of the symptom, for a step | At most 2 hours old, or a person decides |
| Newest value that proves a repair | At most 15 minutes old |

## Which resources count

The resource of the alert, everything it uses and everything that uses it, as the services declare it. Values, log lines and changes of any other resource enter no table and no cause. The packet says how many were left out, without their names. Only a fault report of the provider counts from anywhere, and then as a cause alone.

## Proof that it is repaired

- The receipt is from a person, names the plan, is not older than it, starts from the planned state and shows a change.
- The live state is the one in the receipt, the one that the plan leads to, and no longer the one from the evidence. It is read when the receipt comes and again at each `verify`. After an escalation nobody knows the state to expect, so there it only has to agree and differ.
- For every resource that had an alert, three values in a row are within its limit, all after the moment when the repair was seen, not in the future, over at least two minutes, and the last one recent.
- The metric source is available. Silence is not proof.

Example of a success: a bad release, the previous release restored, and 0, 0, 0 errors gives `resolved`.
Example of a refusal: the same with two values gives `unresolved`, "too few values after the repair".

## What is in a packet

Issue title and body, draft pull request text, search query, reproduction fixture, regression test, and a checklist for closing.
Text of a log is reduced to a code and dropped. Packets hold only fixed words, checked references and numbers.
An entry with an unknown word, an odd name or no digest is left out, and `odd-entries` is listed as not available. That also lowers the confidence.
The draft pull request holds no code. Somebody has to write the repair and the test.

## Results of the rehearsal

`scenarios.json` has 13 paths. 12 reach checked recovery and one is a false alarm. The simulated time from alert to recovery is 19 to 44 minutes. That is the script of the test, **not a measure of real recovery**.

## Limits

- Two receipts of people can say the same. The workflow knows the state, and not who made it so.
- The limits of age are choices of this version. Nobody measured them on real incidents.
- Evidence comes through `EvidencePort`. Metrics (#92) and the ledger (#84) are connected through `ConnectedEvidence` ([supervised](supervised.md)). Logs (#93) and cost (#95) are not.
- Without `IncidentDocuments` ([supervised](supervised.md)) memory is in the process. Then a restart loses open incidents; the marker on GitHub still prevents a second issue, unless its search lags at that moment.
- One desk stops two publications at the same moment. Two desks in two processes could still make two issues.
- The fake GitHub was not compared with the real API.
- The incident text says who should decide, not who is on duty.

## Roll back

Remove the `governance/response` directories and this file.
