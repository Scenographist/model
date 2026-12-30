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

The fixture at `contracts/evaluation/design-dialogue/development.v1.json` has SHA-256 `8a385a7276f9e384e162b504df00d1de5bd8e40dc17d849103be220de700552d`. It includes 37 distinct authored scripts and 87 conversations across three synthetic gallery, stage and film scenes, in English and French. Each conversation has two to five linked user turns and 18 unrelated history lines. The labels specify status, exact object, quantity, protected targets and the required clarification where applicable. No cases were excluded from the three context modes.

| Metric | Full authorized context | Compressed | Last turn |
| --- | ---: | ---: | ---: |
| Exact decisions and slots | 87/87 | 87/87 | 12/87 |
| Exact object | 33/33 | 33/33 | 0/33 |
| Exact quantity or cue time | 33/33 | 33/33 | 0/33 |
| Incorrect edits | 0 | 0 | 0 |
| Necessary questions | 34 | 34 | 34 |
| Unnecessary questions on editable cases | 0 | 0 | 33 |
| Other questions after loss of context | 0 | 0 | 17 |
| Edits completed in two / three / five turns | 29 / 3 / 1 | 29 / 3 / 1 | 0 / 0 / 0 |
| Estimated mean input tokens | 1677 | 427 | 100 |
| p50 / p95 milliseconds | 2.38 / 3.32 | 2.13 / 3.02 | 0.86 / 0.97 |

Both full and compressed context returned 33 proceeds, 34 questions, 16 refusals and four restored drafts. Last-turn returned 84 questions and three refusals. The mean estimates include three withdrawals refused before forming any projection in each mode. Peak replay process RSS was 23.2 MiB on shared x86-64 Linux, Python 3.13.5. These timings measure the offline resolver. Time to first token requires live inference.

For the #369 comparison, the same authorized user chains replay independently from original text against its reader and native question and prior-target interfaces. It produced three exact targets and quantities of the 33 expected edits, 20 questions and 64 refusals across the 87 conversations, with zero incorrect proceeds. A separate one-turn comparison on the 33 resolved texts matched the primary target and quantity in every case. Nine of those proposals include author protections checked by the selected adapter. The comparison results are offline evidence and grant no edit authority.

From `ml/`:

```sh
uv run --locked pytest tests/brief/test_dialogue.py tests/context
uv run --locked python -m tests.brief.dialogue_replay --offline
```

Reverting the #397 commit removes this offline entry point. Product has no migration associated with it.
