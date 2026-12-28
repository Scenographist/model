# A project's own evidence as input

`src/research/project-knowledge.ts` takes what a product project knows, its sources and confirmed statements, to the gate that every other text passes: `project()` (#218, `docs/ml/ingest.md`). It is off: nothing calls it.

The product owns all of it: files, versions, statements, approvals and disputes (`shared/project-evidence.ts`, Scenographist/scenographist#1614). Nothing is stored here.

## The way of a statement

1. The caller asks the product's `findEvidence` **with a use**: purpose, audience and venue. A search without one is for the owner's screen and holds suggestions, so it is refused.
2. `projectKnowledge` reads the answer, or refuses all of it when a field is new or broken.
3. For each statement it asks the product again whether it stands (`KnowledgePort`). `standingOf` works that out from the product's citation and source.
4. `project()` asks for admission, policy and a use record, as for any text.
5. `ProjectionGate` asks all of it again before the text goes out and whenever a result is to be used.

A citation of the product stays `current` when only the approval was withdrawn. So the source with its approvals has to be read too.

## What gets through

| | |
| --- | --- |
| Confirmed, in the current version, file there, source approved for exactly this use | Yes |
| Suggested, dismissed, to be looked at again | No: `not-confirmed` |
| Read in an older version, or corrected | No: `outdated`, `corrected` |
| File deleted or withdrawn | No: `file-gone` |
| Size from a photo, or without a scale | No: `no-scale` |
| Citation that doesn't fit its statement | No: `contradictory` |

`held` and its reasons are private. They are for an operator, never for a model.

## Sizes

A size comes with its number in metres, the number as the drawing states it, the scale, the page and place, the version, and that a person confirmed the reading. The text ends with "It is not a measurement of the scene or the venue." Its `verification` stays `unverified`. Only a scene query measures.

## Permissions

| Here | Needs |
| --- | --- |
| Cite | The product's approval for `planning`, and a use record |
| Index, embed | The same, and a licence. The product records none, so an operator has to |
| Evaluate | The same, and a use record for it. The product has no such purpose |
| Train, export | Not possible, whatever anybody recorded |

An approval for display, adaptation, handoff or training leads nowhere here. An approval grants nothing by itself, and a use record lasts no longer than the approval.

## Disputes

All statements that disagree share one name. If a side isn't here, the name is in `partly`, and an answer may not settle on the other side. The hidden side's id isn't shown.

**A gap:** with a use, the product compares only confirmed statements of approved sources. If a confirmed size disagrees with a suggestion, or with a source that isn't approved, its answer doesn't say so, and nothing here can know.

## Example

`contracts/research/product-evidence.v1.json` was written by the product's own code at `94814864`, run on made-up data in its test database. It has one search and seven changes, each with the answers before and after. The pinned product doesn't contain this contract yet. When the pin moves, compare the two.

## Run it

```bash
node --test tests/research/project-knowledge.test.ts
```

The seven changes also run through the real embedding process, each while that process is working. After a change that ends the statement, the running request, the next one and a new process give nothing of it. Set `SCENO_EMBED_PYTHON` and `SCENO_EMBED_NUMPY` as in [the embedding worker](embedding-worker.md#reproduce). `npm test` doesn't run this file.

```bash
node --test tests/retrieval/project-knowledge.integration.ts
```

To go back, revert the commits. Nothing depends on them.
