# Commissioning a first local model

**Status: BLOCKED.** No real checkpoint may run at the current product pin. This page lists what is missing, how to rehearse with fakes, and the procedure that would follow. Issue #42.

## See what is missing

```bash
npm run --silent cli -- commissioning --offline --product ../scenographist
```

With a product checkout that has the pinned commit, this always exits with code 2 and `BLOCKED`. For each item it names what is needed, who decides, who checks, how to undo it and what proves that it was undone.

Four items need software first:

| Item | Why it is missing |
| --- | --- |
| `contract-subject` | The product's admission/v1 can be about test events, receipts, a manifest or a repair. It cannot name a checkpoint or runtime. |
| `contract-real-run` | The product runner accepts fixture models only. |
| `contract-activation` | This repository's gateway refuses every real format and every live backend. |
| `contract-signatures` | Nothing here can verify who signed an approval. |

Seven items need a person: rights, retrieval, model installation, hardware use, inference, benchmark and retention. Each is a separate decision, for one checkpoint, one machine and one purpose, with an end date. The person who decides, the one who produces the evidence and the one who checks it must be three different people. Approving one checkpoint does not qualify a specialist.

Nothing passed to the live preflight can change its answer. An approval that is handed in is `UNVERIFIABLE`.

## Rehearse

```bash
npm run --silent cli -- commissioning --offline --fixture
```

This runs 19 scenarios against a fake llama.cpp server with made-up approvals. One goes well and 18 go wrong. Each goes through these stages:

1. **Preflight.** All seven approvals must be complete, current and about this exact profile, registry, smoke suite and product pin.
2. **Health check.** The [adapter's handshake](llama-cpp.md), before any prompt.
3. **Smoke cases**, one at a time: a question about the pinned commit that must cite its source, a question the source cannot answer that must be declined, and a typed preview of moving a chair. The preview is never applied.
4. **Promotion**, in the simulation only.
5. **Rollback, uninstall and purge**, whether it went well or not.

Approvals are checked again before each case and before the promotion. A rehearsal never leaves its candidate in service, also after an unexpected error. Its report holds digests instead of prompts and outputs. For each approval it names who checked it, with the digests of the evidence and of the rollback evidence.

A rehearsal shows that the steps and the stops work. It says nothing about any model, and it does not count towards a qualification level.

## Stop and roll back

| Trigger | Found by | Afterwards |
| --- | --- | --- |
| Missing approval | Preflight | Nothing was loaded |
| Digest mismatch | Handshake | Previous generation or disabled. Candidate quarantined |
| Memory pressure | Memory check | Previous generation or disabled |
| Unsafe output | Output check | Previous generation or disabled. Candidate quarantined |
| Revoked rights | Epoch check before each request | Previous generation, if its rights still hold. Candidate quarantined |
| Degraded accuracy | Smoke cases | Previous generation or disabled. Candidate quarantined |
| Runtime failure | Handshake or a timeout | Previous generation or disabled |
| Containment failure | Network guard | Disabled, with no fallback |

`stop-plan.ts` adds what to record and who may allow another attempt. A previous generation that was revoked is never used again. An uninstall that was interrupted continues from its journal, and the candidate stays quarantined. Nothing serves while the candidate is loaded. If the runtime does not confirm its release, or a connection was attempted at any time, everything stays disabled. No later run can undo that.

## Live procedure: not executed

Nobody has carried this out. It may start only after a new version of the live preflight, reviewed and backed by real signatures, reports every item as satisfied.

1. The owner names the checkpoint, conversion, machine, purpose and end date.
2. Someone who did not fetch the files computes their digests and compares them with the approval.
3. The operator records the free memory and disconnects the machine from the network.
4. The operator starts the approved runtime on loopback with one slot, no prompt cache on disk and the approved arguments.
5. The operator runs the health check, then the three smoke cases, one at a time.
6. Someone who did not run the model scores the outputs.
7. Any trigger in the table stops the run. The operator follows its row and records the evidence.
8. The operator ends the session, stops the runtime and removes the files if the approval covers one run only. Another person checks that nothing is left.
9. The owner decides whether the generation may stay. The default is disabled.

## Limits

- The rehearsal's generations, caches and approvals are in memory. No real file is installed or removed.
- The purge covers what this repository stored. A real server keeps its own prompt caches, which only its operator can clear.
- "At this pin the product cannot do this" was read from the product source at `0c376906` and is tied to that pin. A test fails when the pin changes, so that it is read again.
- Names in a rehearsal approval are compared, not authenticated.
