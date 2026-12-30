# Asset rights (#32)

`src/production/rights/` records where an asset came from, what its terms permit, and what was made from it. It answers "may this be used this way?" for synthetic records. It makes no legal determination: a grant is one person's reading of the terms, checked by a second person.

## Three separate questions

| Question | Answered by | Cannot replace |
| --- | --- | --- |
| Access: may this principal see the project? | Policy port (#5) | Permission |
| Permission: do the terms allow this use? | Grants on the asset and all its sources | Acceptance |
| Acceptance: did a reviewer accept this exact package? | An approval for one digest, revision, take, use, venue and recipient | Permission |

An export needs all three, and only a package can be exported.

## Rules

- **No action implies another.** Store, parse, index, retrieve, evaluate, preview, derive, train, commercial use, redistribute, export and third-party inference are granted one by one.
- **A license name decides nothing.** The label is kept for people to read.
- **Training is always refused**, whatever a grant says. A dataset's terms can still be recorded.
- **Everything must match.** Recipient, intended use, venue and territory are listed exactly. There is no wildcard, and two grants don't combine into a use neither of them covers.
- **Restrictions follow the asset** through crops, conversions, embeddings, generated output and packages. A changed copy also needs the right to derive.
- **A prohibition wins** over any permission it overlaps.
- **A grant counts for nothing** if it is unreviewed, expired, not yet started, or lacks verified client consent.

## When something is withdrawn

Revoking a grant, replacing terms, adding a prohibition or withdrawing a source ends only the approvals downstream whose own use is no longer permitted. A later grant restores the permission, but a reviewer has to accept the package again.

Reasons are codes such as `source:grant-revoked`. They never name the asset or its owner.

`RightsCache` stores results, not decisions. Every read asks the graph again, so a cache reloaded after a revocation returns nothing.
Each result also binds to the asset lineage and the grants and acceptance that covered it.
A replacement permission requires a fresh result. Older cache entries without this binding are rebuilt on demand.

## What was handed on

`Downstream` keeps handoffs, scene packages and reports with the assets they rest on, by exact bytes, use and take, and with the papers they were made from.

- **A handoff or scene package needs an accepted export.** A right to preview, derive, redistribute or ask a third party isn't enough, and a report made under one can't become a handoff.
- **One audience.** All uses and all source papers have the same recipient, purpose, venue and territory.
- **Every read asks the graph again, for the person who reads.** After a revocation, the papers on that asset and all papers made from them return nothing. Others stay as they were.
- It holds no decision, so a list saved before the revocation gives the same answer as the current one. Under restored rights, papers whose rights are newer than the backup fall too.
- Someone who may not see an asset it names is told `unknown-paper`, the same as for a paper that never existed. If only something further up is hidden, a revocation there shows as a code, without a name.

- **A paper names only files it rests on.** The caller says which files a value speaks of. One that isn't in the listed packages gives `file-not-listed`. What a file was made from isn't in the package either.
- **A paper is only for someone who may still see all it shows.** The caller answers that, because the rights graph knows files and nothing else.
- **`save` returns the list and a seal.** Keep the seal apart, with the newest denials. A list that was edited is refused. Someone who can write both can change both.

`recordHandoff` in `src/production/handoff/record.ts` builds a handoff (#33) this way:

- It asks the graph for each ruling itself, and each file must be in its own package.
- It needs a frozen take, approved as that take. A live scene is refused.
- One use covers the whole handoff, and the dossier states that use as its purpose. The recipient in it is a label: nothing compares it with the person who reads.
- If one file isn't cleared, or the reader may not name it, nothing is recorded.
- The dossier belongs to the person it was made for. Each read builds it again from the same take and compares, so it closes when that person loses sight of any part. One that quotes a receiver's report closes when they lose sight of anything in the scene, because the report could speak of it. A handoff also closes when its reader gains sight of something that was hidden before, or when the take is read under another product commit. It can be recorded again under a new ID.

`buildHandoff` still takes rulings that its caller hands in, for a dossier that shows what is missing. **No product route or command calls `recordHandoff` yet.** A handoff without files isn't recorded, and at most 256 packages fit in one. That a path stands for certain bytes is the caller's word: two files swapped within one package aren't noticed.

This can't recall a file that somebody already downloaded. `ruling` turns the decision about exporting the package that holds a file into the entry a handoff (#33) records. For any other use it answers `use-too-weak`.

A damaged saved list is refused as a whole. Within one project, someone may learn that an ID is taken.

## Restoring a backup

`load` needs the backup and the newest denials: revoked grants, withdrawn digests, prohibitions, refusals, replaced terms and the identity of every record. Keep the denials apart from the backups. Rights granted after the backup are missing, and so denied.

## Checks

```bash
npm test -- tests/production/rights/rights.test.ts tests/production/rights/downstream.test.ts tests/production/handoff/record.test.ts
```

## Limits

- All records are synthetic. No real asset, license or client consent has been reviewed.
- An asset is recognized by its exact bytes. A re-encoded copy that nobody links to its source looks like a new asset.
- The digests in saved files detect damage, not forgery. Whoever can write both files can change both.
- If the newest denials are lost, a backup can't be loaded safely, and older denials are only refused when they are older than the backup itself.
- `reviewer` and `recordedBy` are names. Proving who they are is the caller's job.
