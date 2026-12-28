# relational-set/1

Issue #330. A prototype with random weights. **It has learned nothing, nothing offers it, and the decision for now is no:
`compact-set/1` stays.**

Code: `ml/src/scenographist_ml/relational/`. Limits, committed before the network was measured:
`contracts/ml/relational/gate.v1.json`. Numbers: `docs/ml/evidence/relational-2026-12-28.json`.

## What it is

One small graph for each edit that passed the hard rules. Its nodes are the things and cues that a rule, a wish or the edit
names, their parents, and up to 4 solid neighbours within 3 m of what the edit touches. At most 32 nodes, and what is left
out is counted. Its edges are measured by `data/scene.py`, so there is no second meaning of a scene:

| Edge | What it holds |
| --- | --- |
| parent, near | distance before and after the edit |
| clearance, zone, route | the same, what is asked for, and by how much it is met |
| sight, hidden, hides | who looks at whom, and the two things nearest to that line |
| gap | seconds between two cues |
| wish | a wished distance, height or time |

Nodes hold kind, group, size, height, lock, clear material and the angle of a light. Where a thing stands in the room is not
among them. A number that nobody gave has a flag that says so. Light and sound levels don't exist in the scene contract, so
they are not here.

Two rounds of messages, each the mean over a thing's neighbours, then a score. 5,521 parameters; `compact-set/1` has 5,857.

## What is tested

- The order of things, rules and edits, the place of a room and which way it faces don't change anything. Twice the size
  gives twice every length and no other time.
- A forbidden edit has no graph and gets minus infinity, and no other score hears of it.
- Scores agree with a second implementation in NumPy within 1e-10, and slopes with differences by hand.
- The same seed gives the same bits forward and backward, and every process builds the same graph. A pause in the shared training loop does too, on made-up numbers.
- Nobody can train or load it by name: the recipe and the checkpoint reader refuse it.

## What it costs

One list, one thread, from the scene to the scores, with the hard rules:

| | 4 things, p50 and p95 | 72 things, p50 and p95 | Kept for the way back |
| --- | --- | --- | --- |
| rules and `wishes/2`, no network | 1.2 and 2.2 ms | 18 and 21 ms | |
| `pairwise-linear/1`, 8 parameters | 0.9 and 1.6 ms | 13 and 20 ms | 2 KB |
| `compact-set/1` | 1.1 and 1.7 ms | 13 and 15 ms | 39 KB |
| `relational-set/1` | 1.2 and **2.3 ms** | 10 and 13 ms | 230 KB |

**It misses one limit:** in small rooms its p95 may be 1.25 times that of `compact-set/1` and is 1.4 times. Two earlier
runs gave 1.6 and 1.8 times. The limit stays.

With C edits, F features, width W, N nodes and E edges for each edit, `compact-set/1` grows with C·F·W, and this one with
C·(N + E)·W². N stops at 32. E grows with the number of rules, and was at most 19.

## What it could be better at

Two edits that look the same to a ranker get the same score, whatever it learns. That can be counted without training. 144
lists of the curriculum's learning split hold 515 pairs that are ranked differently:

| | Pairs that look the same | Choices that look the same and have two answers |
| --- | --- | --- |
| `pairwise-linear/1` | 72 | 24 |
| `compact-set/1` | **0** | **0** |
| `relational-set/1` | 0 | 0 |
| without wishes | 0 | 24 |
| without any relation | 0 | 24 |

**So these data can't show a need for it.** `compact-set/1` can already tell apart all that is ranked differently here. No
surprise: the labels come from a formula, and its features measure the terms of that formula. Without the wishes it is as blind for whole choices as
the linear one. Leaving out any other single relation changes nothing, so nothing here says that sight, zones or neighbours are worth their cost. This is a limit
of what can be learned, and no quality: who can tell two edits apart may still order them wrongly.

What `compact-set/1` can't see at all is what a thing is made of, which other things there are around the edit, and which
rule is just met. Whether that matters to a designer is a question for answers of people, and there are none.

## Before anybody asks again

| Needed | State |
| --- | --- |
| rankings by people in which two edits look the same to `compact-set/1` and are not | none; `sceno-ml expert-pairs` can take them |
| a permission to train | no authority is named, #219 |
| quality, confidence by field, unknown rooms, ablations of a trained network | blocked by both |
| p95 in small rooms within the limit | missed |

```bash
cd ml && uv run --locked sceno-ml relational --root ..
```

It takes about a minute.
