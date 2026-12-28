# Context over many turns of one session (#328)

`compact` in `scenographist_ml.context.session_compaction` picks what one new question needs to know of the earlier turns of a design session. It returns a short text for a model and a report of what was left out. No model writes any of it.

**Live use is blocked.** The product owns sessions and offers no projection of them yet. The input here, `sceno.model.session-projection/offline-1`, is a shape for offline tests and not a proposal for the product's schema. Nothing is stored, so there is no second session store.

```python
made = compact(raw, State(project, session, branch, revision, scene_sha256, epoch, now_ms, withdrawn),
               Ask("How wide is the aisle now?", ("aisle.width",)), Budget(total=8000, answer=3000, tools=1000))
made.require_current(state)   # before the text goes to a model, and again before the answer leaves
```

## What holds

- **Corrections.** The last correction that nobody took back holds. Taking it back restores the one before, and a take-back can be taken back too. The kept entry names the ids of what it replaced.
- **Contradictions.** Two values for one subject from the same authority both appear, marked `dispute`. The later one doesn't win by being later. A wish and a measurement may differ.
- **Scene.** A computed fact holds only for the present revision and digest, and only while everything it rests on holds. What a user said survives, with `saidAtRevision`.
- **Withdrawal.** A withdrawn source, permission or witness removes everything that rests on it. All that remains is the flag `withheld`, with no id and no count. If the present value of a subject is withdrawn, the older one doesn't come back: the subject appears under `unsettled`.
- **Summaries** that a model wrote are always left out. A projection in which anything but another summary rests on one is refused.
- **Refused as a whole:** another project, session or branch, another epoch, an expired or altered projection, more than 2,000 turns or 2 MiB.

## What is never cut

Locks and their corrections, the latest correction of each subject, open questions, every side of a dispute with one of these, and the exact request. They keep the user's wording. If they don't fit, `compact` refuses with `SESSION_BUDGET` and says how many tokens are missing.

The rest goes in while there is room: first what bears on the question, by the subjects the caller names or by a shared word of four letters or more. Equal facts merge. Small talk stays only if it bears on the question or is among the last four turns.

`loss` lists what is missing by reason and kind, with ids and tokens. `complete` is false when something that bears on the question was cut or has expired, when a subject is unsettled, or when anything was withdrawn.

## Tokens

The caller hands over a counter with the name and digest of its tokenizer. None is admitted yet, so UTF-8 bytes stand in. That is an upper bound for a tokenizer over bytes, usually several times too high, and not an estimate. It leaves out what a chat template adds. No context goes over 64,000 tokens, 512 entries or 256 KiB, whatever the budget says.

## Results

75 held-out sessions: 5 templates and 5 seeds, each at three lengths. No seed, subject or sentence is shared with the 45 development sessions. The targets were committed first, and the set ran once, at `e5c0e102`. All targets were met. The receipt is `contracts/evaluation/session-context/heldout-result.json`.

| Turns | Right: full replay | Right: compacted | Right: no history | Tokens (bytes), replay → compacted | Saved | Build p50 / p95 | Peak memory |
| ---: | --- | --- | --- | --- | ---: | --- | ---: |
| 5 | 25 of 25 (87–100%) | 25 of 25 (87–100%) | 3 of 25 (4–30%) | 876 → 736 | 16% | 0.6 / 0.8 ms | 18 KiB |
| 20 | 23 of 25 (75–98%) | 25 of 25 (87–100%) | 0 of 25 (0–13%) | 3,250 → 1,860 | 43% | 1.8 / 2.1 ms | 49 KiB |
| 50 | 22 of 25 (70–96%) | 25 of 25 (87–100%) | 0 of 25 (0–13%) | 8,546 → 3,441 | 60% | 4.3 / 4.6 ms | 107 KiB |

No text named a foreign or stale turn, and nothing named a withdrawn one. The intervals are Wilson 95% and treat sessions as independent, which those of one template aren't.

- "Right" means that a small program finds every lock, every open question and the values, measurement and sources that were asked about, from the text alone. It looks up fields and understands nothing.
- One author wrote the rules, the sessions and the expected answers. The result shows that they agree, not that a model answers better.
- All five failures of the replay are sessions with a withdrawal. The replay leaves withdrawn turns out without a mark, so a value that had been corrected looks valid again. Without withdrawals the replay is always right.
- How much is saved follows from how much small talk, correction and repetition the made-up sessions hold. In a session of 5 turns the text can be 10% longer than the replay.
- 35 of the 75 contexts call themselves incomplete. The flag is cautious: any withdrawal sets it.
- At 50 turns every replay was over the 4,000 tokens the budget left. It was judged in full all the same.

About 1,900 turns (640 KB) took 140 ms and 3.6 MiB. Times are from a shared machine with 4 cores. Time to first token, tokens of a real tokenizer and the quality of a model's answers are **not measured**.

## Limits

- The product has to say what kind a turn is and which turn it corrects. A constraint that arrives as small talk can be dropped. It is then in `loss`.
- Units aren't converted. `1 m` and `100 cm` count as a dispute.
- Contradictions are found between values. Two sentences without a value stand side by side unmarked.
- A merged statement keeps its id, not its wording. Two wordings of a lock both stay.
- A correction of a lock counts as locked, even if the lock itself is taken back later.
- The digest finds changes. It doesn't prove who made the projection.

## Run

```bash
cd ml && uv run --locked pytest tests/context/session
cd ml && uv run --locked python -m scenographist_ml.context.session_evaluate --set dev
```

`--set heldout` repeats the held-out run. After a change of the rules it is no longer held out.

## Roll back

Revert the commits with `(#328)`. Nothing imports the module and nothing is stored.
