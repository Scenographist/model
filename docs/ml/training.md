# The first training run

**It can't run today.** `REVIEWED_AUTHORITY` in `ml/src/scenographist_ml/ranker/authority.py` is `None`, and no option or variable changes that. This page is what an operator does once the owner has approved an authority.

What it would prove: that training, stopping, going on and measuring work. The labels are a formula, so the result says nothing about design and can't be promoted.

## 1. Data

```bash
cd ml && uv sync --locked && uv run --locked sceno-ml dataset --out ../../scene-cue-data
```

It prints `manifestSha256`. It has to be the one in `contracts/ml/scene-cue/manifest.v2.json`.

## 2. What has to be signed

On the machine that will train, from a clean checkout:

```bash
cd ml && uv run --locked sceno-ml request configs/compact-set.v1.json --data ../../scene-cue-data --revision "$(git rev-parse HEAD)" --run ranker-run-1 > ../../training-request.json
```

The file names the run, recipe, data, code, machine and budget. `--run` is the name of the folder that step 4 writes: a permission is for that one run. Six fields are `null`, because people decide them: `requestedBy`, `approvedBy`, `dataRights.reviewedBy`, `epoch`, `notBefore` and `expiresAt` (milliseconds, 90 days apart at most). Whoever asks can neither approve nor review.

## 3. The signature

The authority signs with Ed25519, outside of this repository. The bytes are the line `sceno.model.training-grant/v1`, a line feed, and the document as canonical JSON. The result is:

```json
{"schema": "sceno.model.signed-training-grant/v1", "keyId": "SHA-256 of the public key as SPKI in DER", "grant": {}, "signature": "base64"}
```

`contracts/ml/training/grant-case.v1.json` is a made-up example that Node signed and that both Node and Python check. A native grant (`native-grant/v1`) can't stand in for it: that one is for running a model, and its first line differs.

## 4. The run

```bash
cd ml && uv run --locked sceno-ml train configs/compact-set.v1.json --data ../../scene-cue-data --revision "$(git rev-parse HEAD)" --grant ../../training-grant.json --out ../../ranker-run-1
```

- It takes at most 2,000 steps or 5 minutes, on the CPU, without the network. Reading the data counts, so a large set needs more seconds in its recipe and its permission. So does every attempt after a pause: `run.jsonl` keeps the time used. A pause that goes on in another folder needs a permission for that name, and starts with what its first folder used. Only an attempt that is killed, or that fails while it reads, may leave its last seconds out.
- It reads one row at a time and keeps the features in an unnamed temporary file, about 1.3 KB for each list. What that costs: [streaming](streaming.md).
- Ctrl+C cancels it at the next step, and `kill` pauses it after the epoch. The last two finished epochs stay, as `epoch-0007` and so on, and there is no `best`. `state` says how it ended, and `ranker-run-1/run.jsonl` has every step on the way.
- A run that is out of time gives no ranker either.
- When the permission is withdrawn, the run ends at the next step and its files are removed.
- To go on, make a new request with `--resume-sha256` (the `sha256` in that folder's manifest), have it signed, and add `--resume FOLDER --resume-sha256 DIGEST`. In the same output folder it has to be the last epoch. In a new one the run has a new name.
- At the end it prints the digest of the checkpoint in `ranker-run-1/best`.

## 5. After it

```bash
cd ml && uv run --locked sceno-ml calibrate ../../ranker-run-1/best CHECKPOINT_SHA256 --data ../../scene-cue-data
```

```bash
cd ml && uv run --locked sceno-ml measure ../../ranker-run-1/best CHECKPOINT_SHA256 --data ../../scene-cue-data
```

`measure` opens the test split. It reports NDCG against every baseline, abstentions, size, memory, speed and what stands against its order, which is advice and no release. Run it once for each run: choosing between runs by their test results would spend that split.

## What the owner has to add first

1. A reviewed change of `REVIEWED_AUTHORITY`: the public keys, and where the epoch, the approvals and the kill switch are read.
2. ~~A decision that synthetic data may be used for training.~~ The owner decided on 28 December 2026 that it may. This covers the made-up scenes and cues of this repository and nothing else. The samples themselves still say `not-granted`, and stay so: a permission is in a grant, for one run. **It starts nothing: 1 is still open, and so is a signed grant.**

## Going back

Delete the output folder. Nothing else changes, and no checkpoint is loaded anywhere by default.
