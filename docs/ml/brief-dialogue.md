# Brief follow-ups and draft corrections

`scenographist_ml.brief.dialogue.resolve` is the offline proposal interface for #397. It uses the merged brief reader and Product-format compactor. A Product adapter supplies authorized user-message links, the current binding and the evidence rights check. The Model resolver writes no state. The same proposal-side reading can be passed to `brief.request` after checking the returned binding against current Product state.

## Authority and provenance

- The binding covers the project, session, generation, actor, locale, selection, protected targets and evidence digests. The world digest binds the scene revision, locks, permissions, names, clock and viewpoints.
- Each link carries the digest of the complete Product user line and identifies its explicit predecessor. An answer also carries the digest of the question it answers, which covers the original intent and unanswered slot. The adapter supplies the link classification and current authority. The resolver uses Product transcript messages whose role and trust identify a person.
- Input documents pass through the compactor. Every used ancestor must survive rights, correction and budget checks. An absent anchor prompts for context. If the required chain is cut by the compressed history budget, the resolver refuses with `SESSION_BUDGET`.
- A correction changes one identified slot in a single draft operation and the incumbent re-reads the result. The selected pair establishes “the other” only when there is exactly one authorized alternative. A targeted reply can supply a typed slot value or an offered choice. Unsupported phrasing and contradictory corrections ask for clarification. An explicit draft undo returns restored wording for review. Product owns any actual undo.
- Each step records the exact turn digest and half-open offsets into the source text and preceding draft. A canonical reference inserted from authorized selection is recorded as an insertion. Authority and evidence are checked again before the reading or restored wording is returned.

The supported Product pin is `0c3769060f444938eb1e9a7a3e7d8a85b444665f`. The session projection was inspected separately at Product #1630 head `18e1506e62c7fd997f684520e13711f63dac26e6`. The exact #397 Model base is `e0468a31979646708df6bd526796991e26bd75fd`. The typed metadata stays within this interface. The live Product adapter, end-to-end proposal admission under #387 and independently reviewed language labels remain open.

## Public development replay

The fixture at `contracts/evaluation/design-dialogue/development.v1.json` has SHA-256 `5aade1d800f6353809ce801f65aaba4084a95de5fe9399d48366b2adc45ad9ac`. There are 75 authored conversations across three synthetic gallery, stage and film scenes, in English and French. Each conversation has two or three linked user turns and 18 unrelated history lines. The labels specify status, exact object, quantity, protected targets and the required clarification where applicable. No cases were excluded from the three context modes.

| Metric | Full authorized context | Compressed | Last turn |
| --- | ---: | ---: | ---: |
| Exact decisions and slots | 75/75 | 75/75 | 12/75 |
| Exact object | 27/27 | 27/27 | 0/27 |
| Exact quantity or cue time | 27/27 | 27/27 | 0/27 |
| Incorrect edits | 0 | 0 | 0 |
| Necessary questions | 30 | 30 | 30 |
| Unnecessary questions on editable cases | 0 | 0 | 27 |
| Other questions after loss of context | 0 | 0 | 15 |
| Edits completed in two / three turns | 24 / 3 | 24 / 3 | 0 / 0 |
| Estimated mean input tokens | 1664 | 423 | 99 |
| p50 / p95 milliseconds | 2.46 / 3.94 | 2.14 / 3.41 | 1.00 / 1.51 |

Full and compressed each returned 27 proceeds, 30 questions, 15 refusals and three restored drafts. Last-turn returned 72 questions and three refusals. The mean estimates include three withdrawals refused before forming any projection in each mode. Peak replay process RSS was 22.6 MiB on shared x86-64 Linux, Python 3.13.5. These are CPU replay timings, not Model time to first token.

As a separate one-turn comparison, #369 replayed the same 27 authorized, resolved proposal texts and matched the primary target and quantity in all 27. Nine proposals include separately checked author protections. The alternate reader was measured only at the reading boundary. Its results are neither a dialogue benchmark nor authority for edits.

From `ml/`:

```sh
uv run --locked pytest tests/brief/test_dialogue.py tests/context
uv run --locked python -m tests.brief.dialogue_replay --offline
```

Reverting the #397 commit removes this offline entry point. Product has no migration associated with it.
