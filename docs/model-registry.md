# Model registry and routing

`contracts/model-candidate/registry.json` lists the models this project follows, as metadata. `src/models/router.ts` decides whether one of them may do a task. Today it never says yes for a real model. Issue #12.

```bash
npm run --silent cli -- models --offline
```

```bash
npm run --silent cli -- models --offline --fixture
```

The first resolves all eight roles against the real registry. Every role abstains and says why, candidate by candidate. The second shows a made-up model being chosen, and refused once its evaluation is taken away.

## Facts

Each fact is `published`, `verified` or `unknown`.

- **Published** means that the publisher says so. It names a source: the address, the day it was read and the digest of what was read.
- **Verified** means that somebody checked it against the bytes here. No real entry has a verified fact, because no file has been downloaded.
- **Unknown** gives a reason. Routing treats it as a refusal.

The published facts were read on 24 December 2026 from the publishers' cards, configuration files and file lists, each at a pinned revision. Only small text files were downloaded. Weights and tokenizers were not.

| Model | Stored parameters | Active | Context | Weights as published |
| --- | --- | --- | --- | --- |
| Qwen3.5-9B | 9.65 B | all | 262,144 | 19.3 GB |
| Qwen3.8-27B | 27.8 B | all | 262,144 | 55.6 GB |
| Qwen3.6-35B-A3B | 36.0 B | 3 B | 262,144 | 71.9 GB |
| Qwen3-Coder-Next | 79.7 B | 3 B | 262,144 | 159.4 GB |
| Qwen3-Coder-30B-A3B-Instruct (historical) | 30.5 B | 3.3 B | 262,144 | 61.1 GB |
| DeepSeek-V4-Flash | 290.9 B | 13 B | 1,048,576 | 159.6 GB |
| Qwen3-VL-8B-Instruct | 8.77 B | all | 262,144 | 17.5 GB |
| Qwen3-Embedding-0.6B | 0.60 B | all | 32,768 | 1.2 GB |
| Qwen3-Reranker-0.6B | 0.60 B | all | 32,768 | 1.2 GB |

Things to know about these numbers:

- **Stored parameters** come from the file index, so they include vision encoders and helper tensors. They can be higher than the number on the card, such as 284 B for DeepSeek-V4-Flash.
- **Bits per weight** are calculated from the published file sizes and the stored parameters.
- **Four repositories hold no license text**: Qwen3-Coder-Next, Qwen3-VL-8B-Instruct, Qwen3-Embedding-0.6B and Qwen3-Reranker-0.6B. They only name Apache-2.0. The five conversions listed here have none either. Nobody has reviewed any license yet.
- **Memory in use is unknown** for all of them, because nothing was run. The reason gives the size of the weights alone.
- **The reranker's** card says 32k and its configuration says 40,960. The lower one is recorded.
- **Newer DeepSeek releases exist**, among them V4.1-Flash. This registry keeps the model that the issue names.

**Total and active parameters are separate.** A mixture-of-experts model uses a few of its parameters for each token but has to store all of them. Memory is therefore checked against the total. An estimate below the size of the stored weights is refused as `MEMORY_IMPLAUSIBLE`.

**A build is not its model.** A conversion or quantization has its own maker, files, license, tokenizer, template, processor and runtime support. The license of the original does not cover it.

## Models that make things

A candidate can also be an `image`, `video`, `3d`, `upscaler`, `audio` or `speech` model. The entry has the same facts as any other, and a fact that does not apply, such as a tool-call parser, is `unknown` with that reason. These entries are metadata. No role asks for such a model, routing refuses each one as `GENERATOR_NOT_ADMITTED`, and a registry that marks one as approved is invalid, even a made-up one. That changes when an evaluation for its kind exists. No real entry has been added yet, because each published fact needs the page that was read and its digest.

## Routing

A candidate must pass all of these. Every check runs, so a refusal lists everything that is missing:

1. **Authority.** It is admitted, not superseded, not on the list of [withdrawals](model-dossier.md#withdrawals) if one is given, and allowed by a person for this role and class of data. A real registry can never pass this, because the product cannot admit a checkpoint. Hosted inference has no path at all.
2. **Fit.** Kind of model, context length, input types and tool-call parser.
3. **Integrity and rights.** Verified files, tokenizer, template and processor, and a license text that somebody reviewed.
4. **Device.** Verified support in this runtime for this build and every input type on this platform, and a verified memory need that fits after a 20% reserve.
5. **Results.** One sealed evaluation of this exact build in this role and class of work, on the same runtime and platform, within the task's time budget, and scored by someone other than the runner. It needs at least 20 trials, a Wilson lower bound of at least 0.7, the pass rate of its class and more passes than the baseline on the same tasks. The comparison with a stronger model is recorded separately, or the reason why there is none. A decision repeats both comparisons and the digest of the result.

A published benchmark score can be recorded and never qualifies a model.

Among those that pass, provided they were measured with the same suite, the one that needs the least memory is chosen. If two are equal and their results are within 0.02 of each other, routing abstains. The numbers and the pass rates per class are the product's defaults at the pin. One rule is stricter: where the product takes the worst of several results, this refuses them as conflicting.

## Limits

- Results, reviewers and approvals are data without signatures. The product has no signed record for a checkpoint. What a review would need is in [model-dossier.md](model-dossier.md).
- `Verified` records a claim by a named person. The code does not recompute digests of model files.
- The device check trusts the host description it is given.
