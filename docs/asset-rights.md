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

## What was handed on

`Downstream` keeps handoffs, scene packages and reports with the assets they rest on, by exact bytes, use and take, and with the papers they were made from.

- **A handoff or scene package needs the right to export or redistribute.** A right to preview, derive or ask a third party isn't enough, and a report made under one can't become a handoff.
- **Every read asks the graph again, for the person who reads.** After a revocation, the papers on that asset and all papers made from them return nothing. Others stay as they were.
- It holds no decision, so a list saved before the revocation, or read under restored rights, gives the same answer.
- Someone who may not see a source is told `unknown-paper`, the same as for a paper that never existed.

This can't recall a file that somebody already downloaded. `ruling` turns a decision into the entry that a handoff (#33) records for a file.

## Restoring a backup

`load` needs the backup and the newest denials: revoked grants, withdrawn digests, prohibitions, refusals, replaced terms and the identity of every record. Keep the denials apart from the backups. Rights granted after the backup are missing, and so denied.

## Checks

```bash
npm test -- tests/production/rights/rights.test.ts tests/production/rights/downstream.test.ts
```

## Limits

- All records are synthetic. No real asset, license or client consent has been reviewed.
- An asset is recognized by its exact bytes. A re-encoded copy that nobody links to its source looks like a new asset.
- The digests in saved files detect damage, not forgery. Whoever can write both files can change both.
- If the newest denials are lost, a backup can't be loaded safely, and older denials are only refused when they are older than the backup itself.
- `reviewer` and `recordedBy` are names. Proving who they are is the caller's job.
