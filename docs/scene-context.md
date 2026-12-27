# Context for one question about a scene (#242)

`src/scene/context` gathers what a planner or an engineering agent may know for one question about one scene: computed facts, asset rights, cleared research and, for engineers, code. `scenographist_ml.context` reads the result in Python. Neither writes to a scene, and no model is involved.

```
scene queries (#25) → computed facts ─┐
research (#218), asset rights ────────┼→ budget → rights once more → bundle
code search (#240), engineers only ───┘
```

## A measurement is computed or missing

- Distances, clearances, frames, light, cues and hierarchy come from the typed scene query, with its witnesses. Text and search can't supply them.
- A question is settled when the scene query answers it, or when every typed query of the caller is answered and one of them measures something. Whether those queries fit the question is the caller's word.
- Where the scene understood a question and refused it ("Is this safe?"), nothing else makes up for that.
- Otherwise a question that asks for a measurement gives `measurement-not-established` and `answerable` false, however many texts state a number. A word list in English, French, Turkish and Arabic decides which questions those are. It is wide on purpose, and other wordings can slip past it.
- A fact that says "unknown", null or an empty list gives `fact-left-open` and `answerable` false. An empty list can also mean that something is hidden from this reader, so "nothing found" never counts as an answer.
- `checkCitations` refuses a sentence that the caller marks as measured and that cites only a text. It doesn't read the sentence itself.

## What an item says about itself

| Field | Meaning |
| --- | --- |
| `id` | What an answer cites: S scene, A asset right, R research, C code |
| `trust` | `computed`, or `untrusted-text` for research and code |
| `text` | For a fact: query, values, ids, algorithm and witnesses. An id or a reference without a space stays as it is. Every other text that a person wrote stands here as `given:1` |
| `wording` | The scene query's sentences, and what each `given:1` stands for. They repeat names that people gave, so they are read as text and not as a fact. For an asset right: the file and its licence |
| `source` | Reference, revision, digest, and lines for code |
| `rights` | What the use rests on, licence and end |
| `dispute` | Items with the same name contradict each other. They come together or not at all, and an answer has to cite all of them. If `project()` held back any side, none comes: `dispute-incomplete`. The caller hands over which disputes those are (`openDisputes`) |
| `alsoAt` | Other places with exactly this text, ten at most. More of them give `more-places` |

`missing` names what could not be had: an ambiguous name, an unknown asset right, research that is not allowed, items beyond the budget. It repeats no source text, names a file by its digest, and lists at most ten choices. The budget counts texts, wordings, references and other places, not this list. A record with a field that Python would refuse stays behind as `out-of-bounds`.

## What is bound to a bundle

Project, scene, take, revision, digest of the scene and of its graph, epoch of rights, purpose, and an end at most one minute away. Scene, epoch and research are asked again at the end. If one of them changed, the answer is `context-outdated` and nothing else. Python refuses a bundle of another project, scene, revision, purpose or epoch, an expired one, one that lives longer than a minute, and one whose digest doesn't match. The digest finds changes. It doesn't prove who made the bundle.

| Purpose | Gets |
| --- | --- |
| `answer`, `plan` | Scene facts, asset rights, research cleared for `cite` |
| `engineer` | The same, and code |

Asked about directly, a hidden object gives the same bundle as one that doesn't exist. If a visible object refers to a hidden one, the scene query says `evidence-withheld`, as #25 decided: that tells that something is there, and not what. A scene that the reader may not open gives none, and no other source is asked.

## For the planner (#246)

`read_context(raw, project=…, scene=…, revision=…, scene_sha256=…, purpose="plan", epoch=…, now_ms=…)` returns the items and what is missing. `as_data` gives one line of JSON for a prompt, in which a quoted order stays a string. That keeps the data apart from the instructions. It doesn't stop a model from obeying a text, so a plan still goes through the edit checks (#26).

## Cost

`scripts/measure-scene-context.ts` on 4 CPUs (Xeon 2.1 GHz), one scene query, synthetic records:

| Research records | p50 | p95 | Items | Characters |
| ---: | ---: | ---: | ---: | ---: |
| scene query alone | 1.5 ms | 4.2 ms | | |
| 0 | 6.3 ms | 7.4 ms | 1 | 691 |
| 100 | 12.2 ms | 12.9 ms | 32 | 13,681 |
| 1,000 | 66.4 ms | 102.6 ms | 32 | 13,782 |
| 5,000 | 425 ms | 476 ms | 32 | 13,833 |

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
