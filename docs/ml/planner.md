# The planner around a language model

The whole way from a scene to a proposal is in [pipeline.md](pipeline.md). `propose` lets a planner model pick one edit, with the [deterministic planner](baseline.md) as judge and as fallback. No model is admitted, so it runs today with scripted answers and with a random network, both marked `fixture`.

The model can do three things: ask one of four read-only questions about the scene, choose an edit from the list, or abstain. It never writes an edit, so it can't invent a dimension.

| Risk | What stops it |
| --- | --- |
| Invented ids, numbers or tools | A local network gets minus infinity for every byte that leaves the closed list of answers. Answers from elsewhere are parsed strictly, and anything else ends the request |
| A refused edit | It isn't in the prompt, isn't in the list, and the gate runs again after the choice |
| Instructions in names or briefs | They are JSON strings under `data`. Hidden characters are removed from the whole prompt, tool answers included, notes are left out, and no text can add a tool or an edit |
| A scene that changes meanwhile | The revision is asked for again before the answer leaves |
| An edit somebody declined | It isn't offered again |
| Endless work | Limits on turns, tool calls, tokens and time. The caller can cancel |
| Held-out examples in a prompt | The data set's manifest has to list each example, by digest, as training. The check runs whenever a prompt is built |

Without a model the answer is `unavailable`, with the baseline's order still in it. The four questions give the exact answers in `contracts/model-service/cases.v1.json`, which the TypeScript service runs too.

A closed list of answers grows with the square of the number of objects. Above 8,192 answers, roughly 125 objects, the request is refused.

## Adaptation

`adaptation/lora.py` has the arithmetic of LoRA: frozen base, low-rank update, merging, and a check that an adapter meets the base it was made for. It is tested on random numbers and has trained nothing. QLoRA is blocked, because it needs 4-bit kernels on CUDA.

`may_start` in `adaptation/study.py` names what stands against a study. Today that is all three: no preferences of people to measure a gap with, no gap worth closing on synthetic data, and no permission to train.

```bash
cd ml && uv run --locked pytest tests/planner tests/models tests/adaptation
```
