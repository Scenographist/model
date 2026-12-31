# Handing a package over, and what a later event takes away

Issue Scenographist/model#425. The question: is a downloaded package enough to say that somebody may use it commercially?

**Answer: no.** A receipt proves which files were handed over. Product main can record the issuer's stated rights and dates. The licence for an individual mesh and the commercial terms still need an authoritative decision.

## Where things are

| What | Where |
|---|---|
| What the product does after each event | product `worker/test/commercial-handoff.test.ts` (Scenographist/scenographist#1657) |
| The recorded run | `docs/evidence/commercial-handoff.json` |
| The rules for a commercial handoff, and the check of the record | `tests/commercial/handoff.test.ts` |

The rules are a contract in a test. The product does not apply them yet.

## What still works after each event (measured)

One take with one stored mesh was packaged, issued a receipt, downloaded and shared on a guest link. Then one thing happened.

| Event | Old receipt | Download again | Issue again | New export | Guest: take | Guest: mesh file |
|---|---|---|---|---|---|---|
| Nothing | current | yes | yes | yes | yes | yes |
| Plan lapses | current | yes | yes | yes | yes | yes |
| Owner's sessions end | sign in first | sign in first | sign in first | sign in first | **yes** | **yes** |
| Guest link revoked | current | yes | yes | yes | no | no |
| Guest link expires | current | yes | yes | yes | no | no |
| Project gets a new revision | current | yes | yes | yes, the same take | yes | yes |
| A packaged file is no longer stored | held | breaks off | refused | yes | yes | yes |
| The source mesh is no longer stored | current | yes | yes | yes, as a box | yes | no |
| Scene or project deleted | not found | not found | not found | not found | no | no |

In every row the copy downloaded earlier still matches its receipt. The product cannot reach that copy and does not claim to.

This table is what happens today, not what was decided. Three rows need an owner's decision:

1. After a plan lapses, everything stays available.
2. Guest links outlive the owner's sessions.
3. Removing a source mesh does not hold packages that already contain a copy of it.

## What goes in, and what stops it

| Dependency | In the package | Stops a commercial handoff when |
|---|---|---|
| Any file | listed with its hash and units | missing, changed, not listed, or units unknown |
| Generated | and its model version | the model version is unknown |
| Referenced by another file | listed and present | the file it needs is absent or listed as omitted |
| Any file's rights | version, uses, recipients, sharing, end date | unknown, ended, superseded, withdrawn, or for another use or recipient |
| Restricted | left out by a named decision | it is delivered, or seen in a thumbnail, signed link, cached review or support bundle |
| Left out but critical | an approved replacement in the same package | there is no replacement |

A replacement must be present in the package, and every delivered file that referred to the omitted dependency must point at the replacement. The contract refuses restricted bytes included in the archive even when the file's rights fields are populated.

Reading an old receipt, downloading, issuing again, sharing, and using an earlier copy are answered separately. When rights end, the earlier copy is reported as "exists, permission not established", never as deleted.

## A fault this found

`engine/manifest.json` named `models/<id>.glb` for a generated object whose mesh was gone, while the package left that file out. The product PR above fixes it: the manifest says `null`, and the receipt already lists the omission. Without the fix one test fails; with it all 12 pass.

## Main, candidates and the supported pin

- **Recorded run** (`docs/evidence/commercial-handoff.json`): 12 passed, 0 skipped before the fix and related changes landed on Product main.
- **Product main** `c321d2432691969a93db709d6ace8d8f31f91091` includes Scenographist/scenographist#1657, Scenographist/scenographist#1647 and Scenographist/scenographist#1650. The local Worker replay ran `npm run test:worker -- worker/test/commercial-handoff.test.ts worker/test/export-receipts.test.ts` in a network namespace with only loopback. All 26 passed. The receipt can now record the issuer's statements for named files and dates, subject to the receipt's existing checks.
- **Supported pin** `0c3769060f444938eb1e9a7a3e7d8a85b444665f`: blocked, not passed. It has packages but no receipts. Its manifest writer has the fault above.

## Size and open time

The recorded synthetic ZIP is 5,695 bytes, with four files. The original Worker test took 15.9 s. Its largest process used 481 MiB.

A separate clean-room replay captured the same synthetic format from current Product main. The reopened 5,695-byte ZIP matched the receipt's SHA-256 and length for all four entries. Godot 4.7.2, build `ed1daf0bf001b61586d9930840f2f1394092c079`, imported the scene and collision files in three fresh projects. The scene kept the deck identifier. The collision shape measured 2 × 1 × 2 m in world coordinates at the expected position. Import and readback took 4.76 s p50 and 5.57 s p95 with 693,128 KiB peak RSS for the largest child process. The ZIP digest is `fede2eed902a64c060e7772f566994e1c0d8bb057e0d228ca293c1ee4cba885d`. This is a technical result for the synthetic engine package. It does not settle launch scope, permissions or any professional acceptance.

## If it fails

- **`files` or `mesh` differ in the product test:** a package names something it does not carry. Do not hand it over.
- **A guest row changes from no to yes:** a revoked or expired link gives access again. Treat it as an incident.
- **`rights unknown`:** ask who decided. Do not fill it in.

## Open

- Real receivers: the synthetic engine package was reopened in Godot. Qualification for each advertised launch format awaits the launch scope (Scenographist/scenographist#1351), exact receivers and professional decisions.
- Rights terms, and who decides them.
- Account closure: main has no route that closes an account, so the nearest event measured is ended sessions.
- Thumbnails and support bundles: the rule is tested on a synthetic list. Main has no "restricted" mark to test against.

## Rollback

Delete the three files listed above that are in this repository and the entry in `contracts/testing/skips.v1.json`. Nothing imports them.
