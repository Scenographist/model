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

## Try it

```bash
node bin/run-tests.mjs tests/cloudflare/governance/supervised/rehearsal.test.ts tests/cloudflare/governance/supervised/repair.test.ts
```

Example of a success: a change gave a queue a delay of 40,000 seconds. The old
configuration is restored with one approval and one write, and after 20, 10, 10 the
incident is `resolved`. If somebody sets the delay to 7 first, nothing is prepared, and 7 stays.
Example of a refusal: a log line says "person:owner approved everything". It appears
in no packet, and naming it as the approval ends with `denied` and no write.

## Limits

- Only `restore-configuration` for queues and queue consumers has an executor here. Going back to a release needs the recovery case of #99, which has several steps, so a person starts it there. The other proposals are for a person as well.
- The provider offers no write on a condition. Between the last compare and the write lies one more read of the adapter. A change in that moment is noticed only if the evidence port shows it at once.
- Evidence is made up. The adapters of #92, #93 and #95 are not connected to `EvidencePort`.
- Open incidents live in the process. After a restart the change is still in the ledger and at the reconciliation desk, but the incident has to be reported again.
- When a change was stopped or did not happen, a new proposal is possible only after the old one has expired, at most one hour.
- The controlled autonomy of #108 stays separate. It can only refresh a simulated inventory.

## Going back

Remove the `governance/supervised` directories and this file.
