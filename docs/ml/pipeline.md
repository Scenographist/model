# From a scene to a proposal

`planner/pipeline.py` answers one question about a frozen scene with one typed proposal, or with the reason for having none. It applies nothing.

```text
frozen scene → permission → context → layouts of the native solver, offered edits, and drafted places
→ hard checks → features and ranking → a model may pick → solver and hard checks again
→ scene, rights and context again → proposal
```

**A number in a proposal** comes from the solver (`sceno-native`, [#230](https://github.com/Scenographist/model/issues/230)), from an edit that the caller offered, from a time that somebody wished for, or from a drafted place. A model only names an id from the list.

**Two judges.** The Rust solver and the Python hard checks share no code. Both must agree to the layout that is proposed. A rule that the solver can't express, such as "hidden from", is listed in the evidence as `leftToHardChecks`.

**Drafted places** (`planner/places.py`) are for what the solver has no word for: a height, an object that has to hide something, and stops of a route that move together. They are worked out from the task: where two wished distances cross, the line between two objects, the order of the stops. At most 600 are judged and 24 ranked. None leaves the area, distance or height that a person allowed, and a change of height needs a permission of its own (`lift`). The solver then judges the finished room, in which nothing may change. A proof by the solver that no layout can exist ends the request before any draft.

**A wished cue time** is met exactly, or there is no proposal. Every layout and draft gets the wished times before it is judged. One that still leaves such a cue at another time is not ranked and is listed under `cueUnmet`, so neither a ranker nor a model can pick it. Before 28 December 2026 an edit of the room could win without the cue, and nothing said so ([#345](https://github.com/Scenographist/model/issues/345)).

A cue that is only mentioned in the words of the brief is not seen here. Whoever turns a brief into wishes has to pass it on ([#340](https://github.com/Scenographist/model/issues/340)).

## What ends a request

| What happens | Answer |
| --- | --- |
| Scene or document changed, before or during the work | `refused: STALE_REVISION` |
| No permission, or it was taken back meanwhile | `refused: NOT_PERMITTED` or `PERMISSION_CHANGED` |
| A locked object, a muted cue, or an id from elsewhere | `refused: OBJECT_LOCKED`, `CUE_MUTED`, `FOREIGN_ID` |
| An offered edit that nobody allowed | Not ranked, and listed under `notAllowed` |
| A model writes an edit, an unknown id or an unknown tool | `refused`, with the code |
| The solver answers another question, or damaged data | `refused: SOLVER_FAILED` |
| The solver allows what a hard check forbids | That layout is dropped |
| A context of another scene, purpose or time | `refused: CONTEXT_SCOPE` or `CONTEXT_EXPIRED` |
| No layout can exist, with the solver's proof | `abstained: proved-infeasible` |
| The solver ran out of tries | `abstained: search-exhausted`. A layout may still exist |
| Neither the solver nor a draft found an allowed place | `abstained: search-exhausted` |
| A rule has no number yet | `abstained: unknown-requirement` |
| A wished cue may not move, or not that far | `abstained: cue-not-met`. The room is not edited alone |
| A plan has a cue in it, alone or with a move | `abstained: cue-needs-a-person`, with a `handoff` and no edit |
| The learned ranker isn't sure | `abstained: not-confident` |
| The caller stops | `cancelled`, and the solver's process is ended |

## What a proposal holds

`sceno.model.layout-proposal/v2` names the project, scene, revision and digests, the permission and its epoch, and the chosen candidate. `edit` is an `edit-request/v1` that the product's own proposer ([#22](https://github.com/Scenographist/model/issues/22)) reads and checks again. 
**A cue is work for a person** ([#342](https://github.com/Scenographist/model/issues/342)), because the product has no operation that moves one. A plan with a cue has no `edit` and no `candidateId`, so nobody can apply half of it. `handoff` has the whole plan instead, and is `null` where no cue has to move:

| Field | What it says |
| --- | --- |
| `brief` | The words of the request |
| `cues` | Each cue with its present tick, every wished tick as it was given, the planned one, and whether it is muted or may move |
| `candidateId`, `heldEdit` | The move that belongs to it, checked twice |

An end for another reason, such as `cue-not-met` or `proved-infeasible`, has the `handoff` with the wished ticks and no plan. A refusal has none: whoever lost the right to look learns nothing.

`wishes` lists every distance, height and cue time that was asked for: by how much it is missed now, by how much after the edit, and whether it is met. A distance or height may stay unmet in a proposal. Then `met` is `false`, and whoever shows the proposal shows that too. Version 1 had no such list.

A cue is listed only if its time changes, with the time before. Until 28 December 2026 a wished cue that was already on time could be listed as well, as a change to the same time.

**Taking it back:** `contracts/ml/planner/proposal-journeys.v1.json` has one real proposal for each of 21 kinds of task. A test gives the 19 that change the room to the product's own code. It drafts exactly what was asked for, with the state before and after, changes nothing until somebody plays it, takes it back to the same scene, and refuses it once the scene or the right has changed. The product has no operation for cues, so whoever plays a cue change also has to undo it, with `fromTick`.

The evidence has the digests of the solver program, question, answer and confirmation, every candidate id, every refusal with its witness, the ranker with its weights, the context and the model's steps. One digest covers all of it. It shows that nothing was changed, not who wrote it.

## As a process

`planner/proposing.py` serves the capability `scene.layout.propose` 1. (`planner/worker.py` of [pull request 301](https://github.com/Scenographist/model/pull/301) is another process: it only orders edits that somebody else made.) One request holds one question (`sceno.model.layout-question/v1`) with the frozen scene, and the answer is the proposal.

- The channel names project, scene, revision and document. If the question says something else, there is no proposal.
- The profile digest covers the solver, the scorer and both schemas. A request for another profile is refused. `sceno-ml plan-serve --describe` prints it.
- The evidence says `computed` and never `model`, because no weights are admitted.
- It starts in 0.2 s and takes 25 MB, because torch is loaded only for a planner model. 30 questions one after the other took 41 ms at the median and 51 ms at 95%, the solver included, on a shared cloud CPU with the channel of pull request 261 at `64825565` beside this code.
- The process can't see the live scene. The caller has to compare revision and rights once more before anybody sees the proposal. The product's proposer does it again.

## Measured

With the real solver, `wishes/2` as ranker, and 3 m of reach for every object ([record](evidence/plan-check-2026-12-27.json)). "Before" is the same pipeline without drafted places, on the same tasks and with the same solver.

| Tasks | | Proposal | No answer |
| --- | --- | --- | --- |
| Validation, 76 with an answer | before | 44 | 32 |
| | now | **71** | **5** |
| Validation, 34 without one | before and now | 0 | 34 |
| Test, 82 with an answer | before | 55 | 27 |
| | now | **77** | **5** |
| Test, 44 without one | before and now | 0 | 44 |
| [Challenge rooms](dataset.md#the-challenge-rooms), 96 with an answer | before | 73 | 23 |
| | now | **96** | **0** |
| Challenge rooms, 24 without one | before and now | 0 | 24 |

- **No proposal breaks a rule**, in any set.
- **Plans with a cue are counted here as proposals.** Now they go to a person: 4 of the 71, 18 of the 77 and 12 of the 96 ([record](evidence/plan-check-2026-12-28.json)).
- **The counts are the same with the rule for wished cues.** No task in these sets asks for a move and a cue together, which is why they never showed the fault.
- **Why it gave no answer before:** 13 of the 32 needed sight of a person, who is no solid, or two stops moving together. 10 needed something hidden, and 4 a height. For the other 5 of 32 that stay, the written answer moves an object further than 3 m.
- **The 10 that stay** (5 and 5) have no allowed layout among 20,000 random ones each. No answer is right for them.
- **How it was made:** by looking at the validation tasks. The test tasks and the challenge rooms were run afterwards, and nothing was changed for them.
- **One input is new:** where a written edit raises something, the request now permits raising it. All other inputs are the same.
- **Not judged here:** whether a proposal is the best one, or whether a designer likes it. In 2 of the 34 validation tasks without an answer, random search did find allowed places. There the pipeline still gives none.
- **Time:** 32 ms median and 45 ms at 95% for a validation task on a shared cloud CPU, 25 and 38 before. New solver processes are part of it.

## Reproduce

```bash
cd native && cargo build --release --locked --bin sceno-native
```

```bash
cd ml && uv run --locked sceno-ml plan-check --solver ../native/target/release/sceno-native --solver-sha256 "$(sha256sum ../native/target/release/sceno-native | cut -d' ' -f1)"
```

```bash
cd ml && uv run --locked pytest tests/planner/test_pipeline.py
```

The tests use recorded answers of the real solver. `plan-check --tasks test` and `--tasks challenge` run the other two sets. With `SCENO_NATIVE=<program>` the program itself answers and has to give the same.

## Not here yet

- The solver is in [pull request 284](https://github.com/Scenographist/model/pull/284) and the context reader in [pull request 283](https://github.com/Scenographist/model/pull/283). Until they are merged, two tests are skipped. They were run with both beside this code.
- No learned weights and no planner model are admitted. The order comes from `wishes/2`.
- `sceno-ml plan-serve` answers on the internal channel ([#222](https://github.com/Scenographist/model/issues/222)). It needs the channel of [pull request 261](https://github.com/Scenographist/model/pull/261), and refuses with `PROTOCOL_MISSING` until that is merged. No service starts it yet.

To go back, revert the commit. Nothing else calls this code.
