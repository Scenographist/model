# Context of a long conversation

`ml/src/scenographist_ml/context/session_compaction.py` decides what a planner is given of an earlier conversation (#328). It is off: nothing calls it, and the product doesn't send the document yet.

## How it works

There is no summary, and nothing is kept from one turn to the next. The product sends what is true now, and the context is made anew from it. So there is no second store of sessions, and nothing old can hide in a paraphrase.

1. `read_session` takes the whole document or refuses it. Project, session, epoch and scene come from the signed-in caller, not from the document alone.
2. `compact` puts in what binds the answer: everything in force, its sources, both sides of each dispute it touches, and open questions. If that doesn't fit, it refuses. It never drops a constraint.
3. Then come earlier turns and further sources, the nearest to the question first, until the budget for history is used.
4. `check` is asked about the sources before the work and again before the context leaves. It has to raise when a right ended.

## What is left out

- **A withdrawn source**, every decision taken from it, and every answer that saw either. The context says that a decision has to be made again, and neither which text it was nor how many.
- **A corrected fact**, the message it came from, and every answer that repeats it.
- **An answer about an older state of the scene.** What the person said stays.
- **What nobody can vouch for.** An answer that names something unknown is treated as withdrawn.

A deleted object is named with the one that replaced it. A measurement keeps its number and unit as they are in the source. It is `verified` only when a person confirmed it and the source states it or a calibration gave it. An estimate never is.

## What the product has to send

`contracts/evaluation/session-context/projection-case.v1.json` is a made-up example. The names follow the product's sessions, ledger, pins and memory.

- `holds`: locks, refusals, rights, pins and **accepted** memory. A proposal of a model isn't one. Prices and approvals aren't taken.
- `supersededBy`: the entry that corrected this one. Without it, both count as in force.
- `rests`: with each answer, the list `Compacted.rests` that was returned when it was made, and `turn:N` for the question it answers. These are ids without text. With a message of a person, the sources it was taken from.
- `witnesses`: only what may be used now. A withdrawn one is simply not there.

## Result

The rule is in `rule.v1.json`. It, the code and the conversations were committed before the held-out ones ran, and those ran once. 200 made-up conversations for each length:

| | Turns | Full replay | This | No history |
| --- | ---: | ---: | ---: | ---: |
| Tokens, mean | 5 | 1,227 | 905 | 214 |
| | 20 | 4,522 | 1,598 | 692 |
| | 50 | 11,424 | 1,789 | 1,656 |
| Withdrawn, corrected or outdated facts shown | all | 4,412 | **0** | 0 |
| Constraints lost | all | 0 | **0** | 2,776 |
| Open questions lost, of 300 | all | 0 | **0** | 300 |

The rule asks for 30% fewer tokens than full replay at 20 and 50 turns. It is 65% and 84%. Middle time: 4, 14 and 33 ms.

"No history" gets every source and no constraint. This gets every constraint and only the sources that matter, so the two can be of similar size.

## Limits

- **It forgets most earlier answers.** In 40 other conversations of 50 turns, about 17 messages of the person and 2 answers were shown. One withdrawal or one edit of the scene ends every answer that could have repeated it.
- The conversations are made up, and the assistant in them repeats all it sees. This shows what is let through. It says nothing about how well a model answers, or about its time to the first token.
- Tokens are estimated at three bytes each. An admitted tokenizer can be given as `count`.
- If a person repeats a withdrawn text in their own words and the product doesn't record where it came from, nothing here can know.
- A fact that was corrected without an entry in `holds` isn't noticed.

## Run it

From `ml/`:

```bash
uv run --locked pytest tests/context
```

```bash
PYTHONPATH=src uv run --locked python -m tests.context.session.measure 1000 1199
```

The second takes about a minute on 4 cores. To go back, revert the commits. Nothing depends on them.
