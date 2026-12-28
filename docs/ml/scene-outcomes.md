# Did the scene become what was asked for? (#344)

An edit can be valid, possible and ranked first, and still not be what somebody asked for. `ml/src/scenographist_ml/evaluation/scene_outcomes.py` judges only that. It applies the answer itself to a copy of the scene and measures the result against conditions that were written with the request.

**No planner has been judged yet.** The answers here are written by hand. All cases are shared, so no result qualifies anything: `qualifies` is always false.

## What it looks at

| Layer | Question | A code that ends there |
| --- | --- | --- |
| `input` | Is the answer about this revision, and did the request say enough to act? | `STALE`, `SHOULD_HAVE_ASKED` |
| `schema` | Can it be read, whole and strictly? | `FIELDS` |
| `applicable` | Would the product carry it out? | `NO_SUCH_OBJECT` |
| `constraints` | Are locked bodies, the room and everything nobody mentioned as they were? | `NOT_ASKED_FOR` |
| `intent` | Do the conditions hold? | `NOT_WHAT_WAS_ASKED` |

The verdict is `right`, `wrong` or `unmeasured`. What nobody can measure is never right. "Make it feel lighter" is such a case: people have to say that, and the report leaves it out and names it.

Several edits can be right. The judge says nothing about which one people prefer.

**Cues.** The product has no operation for a cue. So a change of cues is a note for a person, `handoff`, and its times are checked to the tick. The same change as an edit is refused.

## Files

| File in `contracts/evaluation/scene-outcomes` | What it is |
| --- | --- |
| `cases.v1.json` | 9 requests about a gallery, a forest and a stage, with the conditions |
| `frozen.v1.json` | The digest of the cases. With any other byte the judge refuses to start |
| `answers.v1.json` | 75 answers, each with the verdict and the numbers worked out by hand |
| `answers.second.v1.json` | 50 answers by an agent that saw the requests and scenes, and neither conditions nor judge |

`tasks()` gives out what a planner may see. Nothing outside `evaluation` may use the judge, and a test looks for that.

## Checked

- All 75 verdicts, with layer and code. They found one mistake in the judge: it had taken the two cues the wrong way round.
- All 50 verdicts of the second author.
- 58 changes of the conditions, each by one step. All are noticed: the answers find 55, and the reader of the cases refuses the other three. Those let a locked body change, which contradicts the scene. No answer can show that, because the judge keeps a locked body as it is anyway.
- 56 of the 75 answers against the pinned product: its own code applies them, and its own scorer finds the same faults. It has no words for a gap, a side, a height above the floor, a revision or a cue, so only this judge checks those.

## The report

Each family has its own numbers and there is no total. Every rate comes with its count:

- right of all tasks, and right of those with a proposal
- questions and refusals that were not needed
- edits where it should have asked or declined
- the right question, and the right refusal
- claims that are wrong or that nobody can check

A missing or late answer counts as none. Two arms are compared only on the same tasks with the same limits for time and tools. A learned arm is refused, because no model is admitted. `evidence/scene-outcomes.json` is an example with two made-up arms; its times and bytes are made up too.

## Run

```bash
cd ml && uv run --locked pytest tests/evaluation/test_scene_outcomes.py
```

```bash
SCENO_PRODUCT_PATH=<clone> node bin/run-tests.mjs tests/evaluation/scene-outcomes.test.ts
```

## For the reviewer

Somebody who wrote none of it should:

1. Read each request and write down the conditions before opening the cases. Do they agree?
2. Draw one scene of each family and check the sides. The entrance looks along +z, so its right is -x.
3. Decide about four debatable cases: asking about a locked oak instead of declining, asking about the load instead of declining, 3 without a unit in a file in metres, and what "lighter" means.
4. Write two answers of their own for each family and compare.
5. Sign with name and date in issue 344.

## Limits

- Bodies are boxes that may turn about the upright axis. A tilted one is unmeasured.
- One author wrote cases, judge and first answers. The second author is an agent. Neither is an independent person.
- 9 cases show that the judge works. They are too few to measure a planner.

**Rollback.** Revert the commit. Nothing uses it.
