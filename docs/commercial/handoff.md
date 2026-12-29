# Handing a package over, and what a later event takes away

Issue Scenographist/model#425. The question: is a downloaded package enough to say that somebody may use it commercially?

**Answer: no.** A receipt proves which files were handed over. The product's main records no licence, intended use or expiry for a mesh, so nothing in a package gives permission. Commercial handoff stays blocked until that exists and somebody decides the terms.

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
| Referenced by another file | listed too | the file it needs is not listed |
| Any file's rights | version, uses, recipients, sharing, end date | unknown, ended, superseded, withdrawn, or for another use or recipient |
| Restricted | left out by a named decision | it is delivered, or seen in a thumbnail, signed link, cached review or support bundle |
| Left out but critical | an approved replacement in the same package | there is no replacement |

Reading an old receipt, downloading, issuing again, sharing, and using an earlier copy are answered separately. When rights end, the earlier copy is reported as "exists, permission not established", never as deleted.

## A fault this found

`engine/manifest.json` named `models/<id>.glb` for a generated object whose mesh was gone, while the package left that file out. The product PR above fixes it: the manifest says `null`, and the receipt already lists the omission. Without the fix one test fails; with it all 12 pass.

## Main, candidates and the supported pin

- **Main plus the fix** (`docs/evidence/commercial-handoff.json`): 12 passed, 0 skipped.
- **With Scenographist/scenographist#1647** at `37db03067` (holds a file that needs one the package does not have): 12 passed.
- **With Scenographist/scenographist#1650** at `8b5b1ab6e` (records stated media rights on a receipt): 12 passed. Its merge has one conflict in a document, none in code. It records what the issuer says, and says itself that nobody checked it.
- **Supported pin** `0c3769060f444938eb1e9a7a3e7d8a85b444665f`: blocked, not passed. It has packages but no receipts. Its manifest writer has the fault above.

## Size and open time

The synthetic ZIP is 5,695 bytes, with 4 files: `engine/scene.glb` 2,136, `engine/collision.glb` 1,780, `engine/manifest.json` 1,199 and a 48-byte stand-in mesh. The test took 15.9 s; its largest process used 481 MiB. No receiving application was run, so there is no receiver version and no open time.

## If it fails

- **`files` or `mesh` differ in the product test:** a package names something it does not carry. Do not hand it over.
- **A guest row changes from no to yes:** a revoked or expired link gives access again. Treat it as an incident.
- **`rights unknown`:** ask who decided. Do not fill it in.

## Open

- Real receivers: one clean opening for each launch format, with application, version and time. Blocked on the launch scope (Scenographist/scenographist#1351) and on tools that are not available here.
- Rights terms, and who decides them.
- Account closure: main has no route that closes an account, so the nearest event measured is ended sessions.
- Thumbnails and support bundles: the rule is tested on a synthetic list. Main has no "restricted" mark to test against.

## Rollback

Delete the three files listed above that are in this repository and the entry in `contracts/testing/skips.v1.json`. Nothing imports them.
