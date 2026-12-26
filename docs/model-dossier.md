# Model dossier and withdrawals

`src/models/dossier.ts` describes what a reviewer would need before anyone could decide about a checkpoint. It finds gaps. **It cannot approve anything**: `authorizes` is `false` in every document and every answer, and admission/v1 has no subject for a checkpoint. Issue #6. The registry is in [model-registry.md](model-registry.md), and what admission covers is in [admission-gap.md](decisions/admission-gap.md).

No model was downloaded, converted or evaluated for this. Every dossier in the tests is made up, and every real registry entry is `incomplete`.

## Where each fact lives

| Fact | Place |
| --- | --- |
| Identity, revision, source | Registry |
| Hashes of weights, tokenizer, template and processor | Registry |
| License name, digest of its text, who read it | Registry |
| Restrictions, obligations, compatible uses | Dossier, `terms` |
| Runtime support | Registry, `runtimes` |
| How a build was converted | Dossier, `conversion` |
| Evaluation receipts, with an end date | Dossier, `receipts` |
| Measured memory and disk needs, per runtime and context | Dossier, `needs` |
| Withdrawals | A separate list |

A dossier names the digest of its registry entry. If a revision, hash, license or runtime changes there, the dossier is refused as `DOSSIER_STALE`.

A conversion names its input build by digest, the converter by source revision and binary digest, the arguments, the calibration data and the output files. Somebody other than the converter should have repeated it.

## Answers

`assess` returns `withdrawn`, `incomplete` or `described`, with a code for each gap. `described` means that no gap was found. It is not an approval, and the router does not read it.

## Withdrawals

A list can withdraw a candidate, a build, one file, a license text, a converter, a receipt or a reviewer. `reviewer` stands for anybody who made, converted, repeated, read, ran, scored or measured something. It reaches everything converted from it, however many steps away. That needs the dossier of each step between. If one is missing or does not say how the step was made, the answer is `incomplete` with `PARENT_CONVERSION_UNDOCUMENTED`, and never `described`. Each new list keeps all entries of the one before it and raises the epoch by one, or it is refused.

`route` takes the list as its last argument and leaves out what it names. The router has no dossiers, so it sees withdrawals of a build and its own files, license and license reviewer, and not those of its parents. Whoever keeps a list has to pass it.

`withdrawnBuilds` gives the digests of all builds that a list reaches. Withdraw each one as an asset of the policy engine: its `DerivedCache` then drops whatever was made with that build, and what was made from that. This works for entries that were stored with the build digest among their assets. A conversion that can't be traced back to an original is in the list as soon as anything at all was withdrawn.

## Types of artifact

`safetensors`, `gguf` and `mlx` can be described. Pickle, Torch checkpoints, ONNX, adapters, merged models, compiled engines, custom code, hosted endpoints and the others in `UNSUPPORTED_ARTIFACTS` are refused with a reason. A type that nobody has looked at is refused too.

## Limits

- Nothing is signed. The product owns signatures, and #6 allows no second format here.
- Digests are compared with each other. No code here reads a model file, and a file type is checked by name.
- No list of withdrawals is stored in the repository, because nothing is admitted yet.
- A registry that calls itself synthetic may only cite `.invalid` addresses, so that a real model cannot be routed as a made-up one. Somebody who also invents the sources can still get past this. The result is a name, and nothing can load it.
