# When nobody knows whether a change happened

`src/cloudflare/changes/reconcile` is the operator's view of changes with an unknown outcome, and the only comfortable way to end them. It belongs to issues #99 and #100 and works on the audit ledger (#84). Everything here is offline and simulated.

It adds no state of its own. In the ledger a write is `unknown` until it is `reconciled`, and while one is `unknown` no other change of the project may start.

## Rules

- **Nothing is unlocked silently.** Time alone ends no case. Each look and each refusal is a record in the ledger.
- **A case ends on evidence.** Either a look shows the planned state, or shows the old state late enough. Or a person says how it ended, and then the statement has to name the newest look that has read the target. A person's word without a look, or against what the look shows, is refused.
- **A look says that nothing happened only when nothing can arrive any more.** The desk waits 15 minutes after the loss, or longer where the host says so. The jobs of #100 wait as long. Another part of a host that calls `AuditedPolicy.reconcile` itself has to wait as long too: the default of #84 is one minute.
- **A clock that somebody sets changes nothing.** Ages come from the time that the ledger has counted since the loss. For a look of another process the records count too, and then the reading that says less.
- **One after the other.** A statement waits for a look at the same case that is under way, also for that of a job or of another desk on the same ledger. A look that has not ended after a minute is given up. If it still writes its line later, that line counts from when the look began. While one hangs, no other line counts as newer than it, because nobody can tell their lines apart. If it never ends, start the process again before you say `not-applied`. The reads of the policy engine always end.
- **Whoever asked for a change does not say how it ended.** Another person has to.
- **Without the signature of a person the answer says nothing about the case,** not even whether it exists.
- **Nothing is sent.** The desk can read a target and write to the ledger. It has no way to send or repeat a change.
- **It is no tool for an agent.** No operation of the catalogue leads here. A statement needs an operator key that belongs to a person.

## The board

`desk.board()` reads only what is recorded, and works right after a restart.

| Field | Meaning |
|---|---|
| `blocksAllChanges` | There is an open case, so no change may start |
| `cases[].unknownDigest` | Names the loss. A statement has to repeat it |
| `cases[].mayLandUntil` | Until then the change can still arrive, whatever a look shows. `null` when nobody knows how long |
| `cases[].lastLook` | `seen` is `before`, `after`, `other`, `same` (the plan changes nothing that is visible) or `unreadable`. `evidenceRef` names the record |
| `cases[].next` | `look`, `wait`, `restore-read-access` or `person` |
| `cases[].accepted` | The provider said that it took the change. While the old state shows, only a person can settle it |
| `cases[].outcomes` | What a person could say now. Empty means that no look supports anything yet |
| `strays` | Jobs that were sent, while the ledger has no start of it. The ledger is an older copy: put the newer file back. Nothing here can settle them |

## Ending a case

1. `desk.look(session, auditId)` reads the target once more. If that settles the case, it returns the receipt.
2. Otherwise a person looks at the provider, and signs a statement (`sceno.cloudflare.audit-resolution/v2`) that names `auditId`, `unknownDigest`, the outcome, and the `evidenceRef` of the last look.
3. `desk.resolve(document)` checks the signature and the evidence, and then the ledger checks all of the statement. Waiting jobs end the same way.

| Refusal | Why |
|---|---|
| `CASE_NOT_OPEN` | Unknown id, or already settled |
| `EVIDENCE_MISSING` | The reference names no look of this case after the loss |
| `EVIDENCE_OLD` | There is a newer look, or it is older than 15 minutes |
| `EVIDENCE_UNREADABLE` | The look could not read the target. Restore the read access first |
| `EVIDENCE_CONTRADICTS` | The look shows the opposite |
| `EVIDENCE_EARLY` | "Not applied" needs a look that was recorded at least 15 and a half minutes after the loss: the waiting time, and the longest time that a read may take |
| `OWN_CHANGE` | The same person asked for this change |
| `RESOLUTION_INVALID`, `SIGNATURE_UNTRUSTED`, `ENVELOPE_INVALID` | From the ledger: wrong loss, wrong project, no person, or no trusted key |

The receipt (`contracts/cloudflare/changes/reconcile/reconciliation-receipt.schema.json`) is made from the ledger alone. It is the same whoever asks, however often, and after a restart. It holds digests and references, no provider content.

## Example

This runs offline and shows a success and three refusals:

```bash
node bin/run.mjs src/cloudflare/changes/reconcile/drill.ts
```

**Success:** the answer is lost, somebody else changes the target, the operator looks after 15 and a half minutes, a person signs `not-applied` with that look. The receipt says `settledBy: "person"`, and the change was sent once.

**Refusal:** the same statement with evidence that nobody recorded ends with `EVIDENCE_MISSING`, and the case stays open.

## Limits

- `AuditedPolicy.resolve` (#84) also takes a signed statement directly and does not look at the evidence. Hosts should offer operators only the desk.
- A target that was deleted cannot be told from one that may not be read. The case stays open until a look can read something, or until the owner of the ledger uses `AuditedPolicy.resolve`.
- Old records go with `retireBoth` (`src/cloudflare/mcp/jobs/retention.ts`), never those of an open case and never before 30 days. After that there is no receipt any more, so export the ledger first.
- Release cases of #99 keep their own settlements (`settleCase` in [recovery](recovery.md)). They work on the planner's ledger port.

## Going back

Revert the commit. The ledger keeps its records, and their form did not change.
