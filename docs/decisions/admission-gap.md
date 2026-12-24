# Admission: what v1 covers and what it does not

Product pin `0c3769060f444938eb1e9a7a3e7d8a85b444665f`. Status: proposal. It enables nothing.

## Decision

Admission/v1 stays the only authority. `src/admission` loads the product's `admission.mjs`, `authority.mjs`, `generation-sync.mjs` and `schemas.mjs` from the pin and adds refusals. It has no validator, signature or decision format of its own.

| Subject | Admission/v1 | Here |
| --- | --- | --- |
| test-events, browser-receipt, manifest, domain-receipt, repair | Supported | Usable for the granted purpose |
| research-claim, dataset-split, checkpoint, conversion-lineage, runtime-binary, tokenizer | No such kind | `unsupported-subject` |
| Anything, for training | Always denied | `training-denied` |

A supported record that names a weights, tokenizer, native library or document file is `disguised-subject`, even with a valid approval. The check reads names. It does not catch a renamed file, but no code here loads the bytes a record names.

It also refuses a CI manifest that lists a real PDF export. That is the safe error. Narrowing it needs a review.

## Interface

| Class | For | Answers |
| --- | --- | --- |
| `KnowledgeReader` | Agents and retrieval | `read`, `check`, `epoch`, `restore` |
| `DecisionReader` | Reports and review tools | `check`, `checkRecord`: has this record a valid current decision? |
| `AdmittedCache` | Derived results | `put`, `get`. Every `get` checks all sources again. |

Authority matrix rule R-12 lets a local agent read generations and nothing else. An approval outside the active generation is therefore not enough for an agent.

Checks added on top of the product:

- An engaged or unknown kill switch also stops reads. In the product, prohibition P-05 covers post, sign, install and consume.
- Every record must have the requested revision (`mixed-revision`). The product binds each record to its own decision and the generation to one revision, and accepts a mix.
- A principal that holds a reviewer key cannot be the consumer.
- The highest epoch and time seen can be carried over a restart (`floor`).

## Proposed extension

Namespace `sceno.model.proposal/admission-extension/v0`. The definition is `src/admission/extension-proposal.ts`.

| Kind | A decision would bind | Operations |
| --- | --- | --- |
| research-claim | source, claim, rights record | cite, index |
| dataset-split | members, split manifest, rights record, overlap report | evaluate-with |
| checkpoint | weights, config, tokenizer, license record | load, convert |
| conversion-lineage | input checkpoint, converter, arguments, output checkpoint | load |
| runtime-binary | binary, source revision, build record, license record | execute |
| tokenizer | vocabulary, config, license record | tokenize |

- **Artifacts.** Each binding is a SHA-256. A name or version is not enough.
- **Purposes.** The v1 list without training. Rights to read are not rights to load: operations are granted one by one.
- **Withdrawal.** Uses the product revocation epoch and ends everything derived: conversions, indexes, cached answers.
- **Compatibility.** A new schema version, not new values in v1. A v1 reader must refuse it.

What the product would have to do first: add the kinds and their record schemas, extend the authority matrix, and have an independent reviewer approve both. Until then a proposal has `authorizes: false`, product validators refuse it, and the tests show that a signed one enables neither loading nor indexing.

## Open points

- Product PR 936 was open when this was written, as far as its git refs show. Its state could not be read through the API. Nothing here depends on it.
- The Drive research listed in the issue was not readable from this environment and is not reflected here.
- All decisions in the tests are synthetic, signed with fixed test keys.

## Run the tests

```bash
SCENO_PRODUCT_PATH=/path/to/scenographist npm test -- tests/admission/*.test.ts
```
