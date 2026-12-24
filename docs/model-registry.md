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

**Total and active parameters are separate.** A mixture-of-experts model uses a few of its parameters for each token but has to store all of them. Memory is therefore checked against the total. An estimate below the size of the stored weights is refused as `MEMORY_IMPLAUSIBLE`.

**A build is not its model.** A conversion or quantization has its own maker, files, license, tokenizer, template, processor and runtime support. The license of the original does not cover it.

## Routing

A candidate must pass all of these, in this order:

1. **Authority.** It is admitted, still current, and allowed by a person for this role and class of data. A real registry stops here, because the product cannot admit a checkpoint. Hosted inference has no path at all.
2. **Fit.** Kind of model, context length, input types and tool-call parser.
3. **Integrity and rights.** Verified files, tokenizer, template and processor, and a license text that somebody reviewed.
4. **Device.** The runtime supports this build and every input type on this platform, and the memory fits after a 20% reserve.
5. **Results.** One sealed evaluation of this exact build in this role, scored by someone other than the runner. It needs at least 20 trials, a Wilson lower bound of at least 0.7 and more passes than the baseline on the same tasks. The comparison with a stronger model is recorded separately, or the reason why there is none.

A published benchmark score can be recorded and never qualifies a model.

Among those that pass, the one that needs the least memory is chosen. If two are equal and their results are within 0.02 of each other, routing abstains. The numbers are the product's defaults at the pin.

## Limits

- Results, reviewers and approvals are data without signatures. #6 and #7 own those contracts, and theirs should replace these.
- `Verified` records a claim by a named person. The code does not recompute digests of model files.
- The device check trusts the host description it is given.
