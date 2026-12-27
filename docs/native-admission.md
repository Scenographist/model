# Admission of a model and its runtime

A model can run here only when a signed grant names it exactly and the owner has approved that grant. **Nobody has reviewed an authority for real models yet, so every real model is refused.** This page says what is checked, what is missing and what the owner would do. Issue: #219.

## What a grant binds

`sceno.model.native-grant/v1` in `src/admission/native-grant.ts`:

| Part | Bound to |
| --- | --- |
| Model | id, source commit, format, quantization, digests of weights, config, tokenizer and chat template, and every file with its size and SHA-256 |
| Conversion | none, or the source digest and commit, the converter and its digest, the arguments, and who reviewed it |
| Runtime | name, version, build digest, launch digest |
| Licence | SPDX id, digest of the text, who read it, and the purposes that reading permits |
| Use | one purpose, one tenant and project, one machine and device |
| Limits | memory, context, output, time, number of requests, no network |
| Validity | who asked, who approved, epoch, start and end (90 days at most) |
| Product | the product commit and the digest of the product's own admission document |

The signature is Ed25519 over a line that names the schema, then canonical JSON. A key is known by the digest of its public part.

## When it is checked

Before a load, before each request, again after the tokens of the prompt are counted, and before a warm model or a cached result is reused. A denial at any of these unloads the model. Files are opened only after the first check. `openArtifacts` then hashes them through open descriptors and hands those descriptors on, so a path that is swapped later changes nothing.

`evaluation`, `serving` and `training` are separate purposes. A grant for one never works for another, and an inference runtime refuses `training` always.

## What the product offers today

| Place | State |
| --- | --- |
| Product pin `0c376906` | No model admission at all |
| Product main `fc301ba1` | `sceno.intelligence.model-admission/v1`, for the purpose `qualification` only |
| Missing there | tokenizer, config and template digests; conversion; project; budgets; revocation epoch; the purposes `serving` and `training` |

`REVIEWED_AUTHORITY` in `src/runtime/activation.ts` is `null`. No option or environment variable changes it. Tests pass a made-up review to the inner function to show what a real one would open; the gateway cannot do that.

## What the owner would do

1. Move the product pin to a commit with model admission (#214, product #1171).
2. Decide what the model may be used for (product #1183) and where it runs (product #1184).
3. Have somebody other than the requester review the licence, the conversion and the build.
4. Approve the product's admission document, and then the native grant that names its digest, through the owner's own channel.
5. Merge a reviewed change that sets `REVIEWED_AUTHORITY` to the product commit, the key ids and the purposes that the product supports.

Step 5 needs an independent review. An agent can prepare it and cannot approve it.

## Limits

- The request budget is counted for each grant in the memory of one process, however many objects hold the grant. A restart or a second process starts it again; the epoch does not go back, when `fileFloor` is used.
- "Not the same person" compares names. It cannot show who is behind a name.
- The synthetic authority signs with a key that is new in every process. It can start a fixture and nothing else.
- Someone with write access to an open file can still change it in place. `unchanged()` notices that; it does not prevent it. Files that group or others can write to are refused.

## Reproduce

```sh
node bin/run-tests.mjs tests/admission/native-grant.test.ts tests/admission/artifacts.test.ts
```

## Undo

Revert the commit. The older fixture grant and every existing caller are unchanged, and nothing is stored unless a caller chooses `fileFloor`.
