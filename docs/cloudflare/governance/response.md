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
2. The desk looks on GitHub for the marker, then creates only what is missing. `upToDate: false` means that an item was there already and shows an earlier plan. After a lost answer that GitHub does not show, it sends nothing again until a person says `absent`. It has no way to merge, approve or run.
3. A person carries out the plan with the connector's own approval, and gives a receipt.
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
These are correlations. A person has to confirm the root cause.

## Proof that it is repaired

- The receipt is from a person, names the plan, is not older than it, starts from the planned state and shows a change.
- For every resource that had an alert, three values in a row are within its limit, all after the receipt, not in the future, and over at least two minutes.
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

- Evidence comes through `EvidencePort`. The adapters for metrics, logs, releases and cost (#92, #93, #95, #99) are not connected yet.
- Memory is in the process. A restart loses open incidents; the marker on GitHub still prevents a second issue, unless its search lags at that moment.
- One desk stops two publications at the same moment. Two desks in two processes could still make two issues.
- The fake GitHub was not compared with the real API.
- The incident text says who should decide, not who is on duty.

## Roll back

Remove the `governance/response` directories and this file.
