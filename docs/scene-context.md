# Context for one question about a scene (#242)

`src/scene/context` gathers what a planner or an engineering agent may know for one question about one scene: computed facts, asset rights, cleared research and, for engineers, code. `scenographist_ml.context` reads the result in Python. Neither writes to a scene, and no model is involved.

```
scene queries (#25) → computed facts ─┐
research (#218), asset rights ────────┼→ budget → rights once more → bundle
code search (#240), engineers only ───┘
```

## A measurement is computed or missing

- Distances, clearances, frames, light, cues and hierarchy come from the typed scene query, with its witnesses. Text and search can't supply them.
- If the question asks for a measurement and no query settled it, the bundle says `measurement-not-established` and `answerable` is false, however many texts state a number.
- `checkCitations` refuses a sentence with a number that cites only a text.
- Whether a question asks for a measurement is decided by a word list in English, French, Turkish and Arabic. It is wide on purpose, and other wordings can slip past it. The check of the citations doesn't depend on it.

## What an item says about itself

| Field | Meaning |
| --- | --- |
| `id` | What an answer cites: S scene, A asset right, R research, C code |
| `trust` | `computed`, or `untrusted-text` for everything that somebody wrote |
| `source` | Reference, revision, digest, and lines for code |
| `rights` | What the use rests on, licence and end |
| `dispute` | Items with the same name contradict each other. They come together or not at all, and citing one side alone is refused |
| `alsoAt` | Other places with exactly this text |

`missing` names what could not be had: an ambiguous name, an unknown asset right, research that is not allowed, items beyond the budget. It repeats no source text.

## What is bound to a bundle

Project, scene, take, revision, digest of the scene and of its graph, epoch of rights, purpose, and an end at most one minute away. Scene, epoch and research are asked again at the end. If one of them changed, the answer is `context-outdated` and nothing else. Python refuses a bundle of another project, scene, revision, purpose or epoch, an expired one, and one whose digest doesn't match.

| Purpose | Gets |
| --- | --- |
| `answer`, `plan` | Scene facts, asset rights, research cleared for `cite` |
| `engineer` | The same, and code |

A hidden object gives the same bundle as one that doesn't exist. A scene that the reader may not open gives none, and no other source is asked.

## For the planner (#246)

`read_context(raw, project=…, scene=…, revision=…, scene_sha256=…, purpose="plan", epoch=…, now_ms=…)` returns the items and what is missing. `as_data` gives one line of JSON for a prompt, in which a quoted order stays a string. That keeps the data apart from the instructions. It doesn't stop a model from obeying a text, so a plan still goes through the edit checks (#26).

## Cost

`scripts/measure-scene-context.ts` on 4 CPUs (Xeon 2.1 GHz), one scene query, synthetic records:

| Research records | p50 | p95 | Items | Characters |
| ---: | ---: | ---: | ---: | ---: |
| scene query alone | 1.4 ms | 11.5 ms | | |
| 0 | 6.5 ms | 11.2 ms | 1 | 472 |
| 100 | 12.4 ms | 22.7 ms | 32 | 12,997 |
| 1,000 | 70 ms | 105 ms | 32 | 13,098 |
| 5,000 | 438 ms | 671 ms | 32 | 13,149 |

A test suite ran at the same time, so the p95 is higher than on a quiet machine.

Three scene queries are asked for each context: one before, one after and the one that was wanted. The rest is reading every record and checking the digest of all of them, each time.

## Limits

- Everything was tested with a synthetic exhibition, synthetic research and synthetic rights. No real research has been read (#218).
- Research is found by words, at least a third of the question's. How well that finds the right record has not been measured.
- The native scene of #224 is not connected. It can take the place of the scene query once it answers with the same type.
- No register of asset rights exists. Without that port every file is `asset-right-unknown`.
- The transport of #222 is not connected. Both sides are tested against `contracts/scene/context-case.v1.json`.

## Run

```bash
node bin/run-tests.mjs tests/scene/context/context.test.ts
```

```bash
cd ml && uv run --locked pytest tests/context
```

The first needs `SCENO_PRODUCT_PATH`, a clone that holds the pinned commit.

## Roll back

Revert the commit. Nothing imports it yet and nothing is stored.
