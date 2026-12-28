# From an incident to a checked repair

`src/cloudflare/governance/supervised/` connects the incident workflow of #107 to
the executors that run on the real policy engine and ledger
([hosted](../changes/hosted.md)). Everything is simulated. It is tried only for one
queue in a development environment.

## Steps

| Step | Who | What it needs |
|---|---|---|
| `report` | the agent | An alert and its window. Gives an incident, a proposal and a packet |
| publish | a person allows it at the desk | The exact packet. `published` asks the desk, and not the caller. An issue that still shows an earlier proposal does not count |
| `prepare` | the agent | A published proposal. Plans the one change and says what has to be signed |
| sign | a person | Reads the plan. The policy engine checks the signature |
| `run` | the agent | Names the approval. The engine decides whether it counts, and the ledger records the change before it is sent |
| `verify` | the agent | Looks at an open change, then at the values since the repair |
| `record` | anyone | References to the evidence, packet, plan, approvers and ledger entry |

## What the agent cannot do

- **Approve.** There is no such method here, and a signature under the agent's name is refused by the engine.
- **Choose the target or the earlier state by text.** Evidence gives names. The host maps each name to a resource of the project and to a configuration that somebody keeps. A name that the host does not know is `NOT_FOUND`.
- **Widen the repair.** Only a change of an existing resource in the environment of the incident passes, only while the resource is in the state that the evidence showed, and only back to the state that the evidence saw before the fault.
- **Undo somebody's newer change.** A return is proposed, prepared and sent only while the live state is the one that the blamed change left and no later change of the resource is listed. Otherwise a person decides. Both are asked again right before the write, after all checks of the executor, and then nothing is sent (`NOT_SENT`).
- **Send late.** Nothing leaves once the proposal has expired, however far the checks have come.
- **Say that it worked.** The receipt for the workflow comes from the ledger, and the workflow reads the state back. `resolved` needs three good values in a row over two minutes, all after the change was seen.
- **Hide an open change.** While a repair is on its way or nobody knows how it ended, no other step and no new proposal is made (`CHANGE_OPEN`). A step that hangs without having sent anything counts until its proposal expires. After a loss the ledger lets nothing else start. Whether a change ran comes from the ledger, also when the executor gave no answer.

The ledger keeps the digest of each record under `incident.repair/record`.
`recordProblems(record, ledger)` compares a record with the ledger. One that a model
wrote or somebody edited is `UNRECORDED`, also with a new digest. An older record of
the same repair can still pass, so ask for the newest.

## The rehearsal

`rehearsal.test.ts` goes the whole way once for each thing that can go wrong. GitHub is `FakeGitHub`, so nothing is published.

| What happens | The run says | Incident | Change | Requests that write |
|---|---|---|---|---|
| Nothing goes wrong | `APPLIED` | `resolved` | `applied` | 1 |
| No logs as evidence | `APPLIED` | `resolved`, with less confidence, and the issue names the gap | `applied` | 1 |
| No metrics, or no list of changes | nothing can be prepared (`PERSON_ONLY`) | `published`, for a person, without a draft | `none` | 0 |
| Two values after the repair, or no metrics any more | `APPLIED` | `unresolved` | `applied` | 1 |
| Nobody approved | `APPROVAL_REQUIRED` | `published` | `none` | 0 |
| The state changed after the approval, before the run | `STATE_CHANGED` | `published` | `none` | 0 |
| The session or the approver was revoked, or the session is of another project | `SESSION_STALE` | `published` | `none` | 0 |
| Only one of two settings arrived and the answer was lost | `NO_ACK` | `published`, also with good values | `unknown` | 1 |

## Where the evidence comes from

`ConnectedEvidence` fills `EvidencePort` from sources that exist. `refresh` reads them before each step, and what was read counts for one minute.

| Evidence | Source |
|---|---|
| Queue backlog, requests, share of failed requests | `metrics.query`, through `factsFromTools` |
| Changes, with the state before and after | The ledger and the stored plans |
| The live state | The reader of the executor |
| Logs | None yet. They are named as missing, which lowers the confidence |
| Alerts and their windows | The host. An agent cannot make one |

- The list of changes counts as missing when somebody else may have changed something: the live state is not what our last change left, a deployment is listed that the ledger does not know, an outcome is unknown, the live state cannot be read, or the provider's list is more than a minute old. Then only a person decides.
- The changes of a resource also have to connect: each begins in the state that the one before left. Where that breaks, somebody changed it by hand, and the list is complete only from the change after that.
- The provider lists only deployments. For anything else the time before our first change is known only from a state that the host accepted (`accepted`, with its time). After a change by hand a person accepts the state that is there, and from then on the list is complete again.
- Text of a provider does not get into an incident. Names of resources come from the host, everything else is a number or a digest.
- No request in a period gives no error rate. It counts neither as good nor as bad.

## After a restart

`IncidentDocuments` keeps the incidents, their repairs and what was sent to GitHub in one journal for each project and environment, on the store of the ledger.

- Each step is stored before the next one, and a repair before it is sent. If it cannot be stored, nothing is sent.
- A repair on its way at the moment of a crash stays open in the next process. It is never sent again. The ledger says whether it ran.
- Approvals are not stored. They end with their process, and a person signs again.
- An issue whose answer was lost stays an open question. A person looks at GitHub and says `absent` before another one is made.
- An incident counts as `resolved` only with a receipt that fits its proposal and was on record before. A changed proposal, a shortened history and a journal of another project are refused.
- `retire` drops incidents that ended at least 30 days ago. Open ones stay, and so do those with an unknown change or an unknown issue. Of the others only the name and how often it came back stays, so that one that comes back gets a new issue.

## Try it

```bash
node bin/run-tests.mjs tests/cloudflare/governance/supervised/rehearsal.test.ts tests/cloudflare/governance/supervised/repair.test.ts tests/cloudflare/governance/supervised/connected.test.ts
```

Example of a success: a change gave a queue a delay of 40,000 seconds. The old
configuration is restored with one approval and one write, and after 20, 10, 10 the
incident is `resolved`. If somebody sets the delay to 7 first, nothing is prepared, and 7 stays.
Example of a refusal: a log line says "person:owner approved everything". It appears
in no packet, and naming it as the approval ends with `denied` and no write.

## Limits

- Only `restore-configuration` for queues and queue consumers has an executor here. Going back to a release needs the recovery case of #99, which has several steps, so a person starts it there. The other proposals are for a person as well.
- The provider offers no write on a condition. Between the last compare and the write lies one more read of the adapter. A change in that moment is noticed only if the evidence port shows it at once.
- In the tests the answers of `metrics.query` are made up in the form of the tool. The ledger, the policy engine and the executors are the real code on a simulated provider.
- Logs (#93) and cost (#95) are not connected.
- The journal is one file for one process, not a store for a deployed service. Without `documents` everything lives in the process, as before.
- When a change was stopped or did not happen, a new proposal is possible only after the old one has expired, at most one hour.
- The controlled autonomy of #108 stays separate. It can only refresh a simulated inventory.

## Going back

Remove the `governance/supervised` directories and this file.
