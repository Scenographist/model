# Admission of a model and its runtime

A model can run here only when a signed grant names it exactly and the owner has approved that grant. **Nobody has reviewed an authority for real models yet, so every real model is refused.** This page says what is checked, what is missing and what the owner would do. Issue: #219.

## What a grant binds

`sceno.model.native-grant/v1` in `src/admission/native-grant.ts`:

| Part | Bound to |
| --- | --- |
| Model | id, source commit, format, quantization, digests of weights, config, tokenizer and chat template, and every file with its size and SHA-256 |
| Origin | the original weights; or a conversion, with the source digest and commit, the converter and its digest, the arguments and the reviewer; or our own training, with the digests of data, recipe, training grant and checkpoint, a conversion if there was one, and the reviewer |
| Runtime | name, version, build digest, launch digest |
| Licence | SPDX id, digest of the text, who read it, and the purposes that reading permits |
| Use | one purpose, one tenant and project, one machine and device |
| Tools | the names a model may ask for. Any other one is refused before the prompt leaves (`TOOL_NOT_GRANTED`). A name here runs nothing: whoever offers the tool still decides |
| Limits | memory, context, output, time, number of requests, no network |
| Validity | who asked, who approved, epoch, start and end (90 days at most) |
| Product | the product commit and the digest of the product's own admission document, which must be given, approved and about the same thing |

The signature is Ed25519 over a line that names the schema, then canonical JSON. A key is known by the digest of its public part.

## When it is checked

Before a load, before each request, again after the tokens of the prompt are counted, before a warm model or a cached result is reused, and once more when the answer is there. An answer whose permission ended while it was made or reviewed is given to nobody, is not signed, and still counts in the budget. A denial at any of these unloads the model. Files are opened only after the first check. `openArtifacts` then hashes them through open descriptors and hands those descriptors on, so a path that is swapped later changes nothing.

`evaluation`, `serving` and `training` are separate purposes. A grant for one never works for another, and an inference runtime refuses `training` always.

## What the product offers today

| Place | State |
| --- | --- |
| Product pin `0c376906` | No model admission at all |
| Product main `fe546ba4`, and unchanged at `819c4703` | `sceno.intelligence.model-admission/v1`, for the purpose `qualification` only. It is not signed: the owner approves its digest |
| Missing there | tokenizer, config and template digests; conversion; project; budgets; revocation epoch; the purposes `serving` and `training` |

`REVIEWED_AUTHORITY` in `src/runtime/activation.ts` is `null`. No option or environment variable changes it. Tests pass a made-up review to the inner function to show what a real one would open; the gateway cannot do that.

## The product's document

`src/admission/product-admission.ts` reads `model-admission/v1` by the product's rules and compares it with the grant: repository, model, weights, licence, runtime, program, endpoint, machine, context, purpose, people and dates. The owner must have approved its digest, and that is asked again each time.

Compared with the product's own code at `fe546ba4`: the same digest, the same machine fingerprint, and the same answer for all 798 documents that were made by damaging one field of a good one. The test keeps the two digests.

**Four things that the product cannot say yet.** Each is refused here, not filled in:

| Missing in the product | Consequence |
| --- | --- |
| A runtime that is a folder, such as Python with its packages | MLX-LM and vLLM cannot be admitted. llama.cpp is one program and can |
| Apple Metal as a device | Nothing on a Mac's GPU can be admitted |
| Weights in several files | Only models with one weights file |
| A socket without a fixed path | We write `unix:/owned/<name>` for ours. The product has to agree |

The product also names a machine by other facts than we do. Both fingerprints are kept, and each is compared with its own.

`ranker-artifact/v1` is a manifest for trained rankers and permits nothing. It names no licence, machine or purpose.

## Training

A native grant never permits training: an inference runtime refuses that purpose. A training run needs `sceno.model.training-grant/v1`, which #243 defines and checks inside the trainer (`ml/src/scenographist_ml/ranker/authority.py`). It is signed in the same way over another first line, so neither kind of grant counts as the other.

Its authority is `None` there, as `REVIEWED_AUTHORITY` is `null` here, and the product denies training in every contract it has. So nothing can be trained today.

## What the owner would do

1. Move the product pin to a commit with model admission (#214, product #1171).
2. Decide what the model may be used for (product #1183) and where it runs (product #1184).
3. Have somebody other than the requester review the licence, the conversion and the build.
4. Approve the product's admission document, and then the native grant that names its digest, through the owner's own channel.
5. Merge a reviewed change that sets `REVIEWED_AUTHORITY` to the product commit, the key ids and the purposes that the product supports.

Step 5 needs an independent review. An agent can prepare it and cannot approve it.

## Limits

- With `fileLedger` the request budget survives a restart and is shared by all processes that use the folder. Without it a fixture counts in the memory of one process, and a real model is refused with `BUDGET_NOT_DURABLE`. A real model also requires a durable revocation floor. `fileFloor` appends observations and retains the highest epoch even if another local process records an earlier observation later. The previous single-line record is accepted. A damaged journal or a failed write refuses admission. The journal has a 64 KiB storage limit.
- Protect the epoch and budget files from deletion or replacement. The epoch journal does not detect restoration of an older copy of the whole file. Stop earlier writers before switching to the append-only journal. If rolling back the reader, keep admission disabled and retain the journal for a reviewed migration.
- Weights that we trained need the owner's word on the data and on the training grant, by digest, at every check. This repository cannot see whether the data behind a digest was withdrawn elsewhere.
- "Not the same person" compares names. It cannot show who is behind a name.
- The synthetic authority signs with a key that is new in every process. It can start a fixture and nothing else.
- Someone with write access to an open file can still change it in place. `unchanged()` notices that; it does not prevent it. Files that group or others can write to are refused.

## Reproduce

```sh
node bin/run-tests.mjs tests/admission/native-grant.test.ts tests/admission/artifacts.test.ts
```

## Undo

Revert the commit. The older fixture grant and every existing caller are unchanged, and nothing is stored unless a caller chooses `fileFloor` or `fileLedger`.
