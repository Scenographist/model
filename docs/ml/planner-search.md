# Several dependent steps, and planning again (#329)

`planner/search/` chooses one edit for each of several steps that depend on each other. It checks every hard rule after every edit. When something changes, it plans again only the steps that rest on it. It proposes, and applies nothing.

**It is off.** `Outside(enabled=False)` is the default, and `plan` then answers `refused: SEARCH_DISABLED`. Nothing in this repository turns it on.

**It is no plan format.** The product owns that: its generation plan is in the open pull request Scenographist/scenographist#1480, which is not merged. That plan says which outputs are made in which order. This search works on the edits of one frozen scene, below a single step of such a plan. Nothing here reads or writes the product's format, and `sceno.model.planner-search/v1` is a receipt for whoever checks a proposal.

## What it is given

| Part | What it says |
| --- | --- |
| Scene | One frozen revision, with document digest and rights epoch |
| Step | Its id, the steps it needs, the ids of its allowed edits or a generator, its hard rules, open questions, and the outside facts that each edit rests on |
| Rules | Those of the task hold after every step. Those of a step hold from that step on |
| Wishes | They only decide the order in which states are tried |
| Permission | Which fields of which objects, and which cues, may change |

A generator works out edits from the scene that earlier steps leave. It sees the scene only through the four read-only tools. Each call is counted, and what it read goes into the receipt.

## How it searches

A state is the scene after some of the steps. A layer holds the states with equally many steps done, so the order of the steps is searched as well. From each layer the best 4 states are expanded. What is left out waits, and a later sweep takes it up. The first sweep with a finished state ends the search, once the native solver has agreed to that scene. Rules that the solver has no word for are listed under `leftToHardChecks`.

Scores come from `wishes/2`. Another scorer can be put in its place (`StepScorer`). It sees only what passed the rules. None that learned is admitted.

| Answer | When |
| --- | --- |
| `planned` | Every step has an edit, every rule holds after each one, and scene and rights are still the same |
| `blocked` | A cycle, a missing step, an unknown edit or name, or a withdrawn fact. Before any search |
| `asked` | An open question of a step, or a rule without its number. Before any search |
| `refused` | Stale scene, changed or missing right, locked object, a tool that is not on the list, or the solver disagrees |
| `exhausted` | A limit was reached: `BREADTH`, `DEPTH`, `NODES`, `TOOL_CALLS`, `TOKENS`, `COST`, `TIME`. A plan may still exist |
| `infeasible` | Everything was tried, nothing was left out, and nothing is allowed |
| `cancelled` | The caller stopped it. It is asked before every node and every call |

The same problem gives the same bytes, in whatever order its steps, edits and rules arrive. Only `TIME` depends on the clock.

## Planning again

A receipt names the objects, cues, rules and outside facts that its step was judged on. `replan` plans a step again when one of them changed, when its definition changed, when it needs such a step, or when it read something that such a step had written before it. All other steps are tried once more on the new scene. They stay, byte for byte, if they are still allowed.

If no plan exists with the kept steps, the answer is `blocked: KEPT_STEPS_IN_THE_WAY`. Whether to give up a good step is for the caller: `plan` starts from nothing.

## Run the comparison

```bash
cd native && cargo build --release --locked --bin sceno-native
```

```bash
cd ml && uv run --locked python -m scenographist_ml.planner.search.bench --set dev --solver ../native/target/release/sceno-native
```

```bash
cd ml && uv run --locked pytest tests/planner/search
```

`--set heldout` runs the other set. The command ends with 0 if the [target](../../contracts/evaluation/planner-search/target.v1.json) is met and with 2 if not, or if there is no solver to judge it with.

## Results

Every arm had the same limits: 200 nodes, 100 tool calls, cost 40,000. **Greedy** follows the best state once. **Backtracking** does the same and goes back when it is stuck. **Beam** is the search above. **Solver only** asks the native solver for finished rooms with 200 tries for each of its two methods, and takes the nearest allowed edits.

What can be solved was found by trying every edit in every order, with the same hard checks and none of the search. The rooms are original: the forest of [#295](request-plan.md), galleries, floor plans, stages and film sets. The held-out rooms have other templates and seeds. Target and tasks were committed before the run, and the set ran once, at `6b1a8567` ([record](evidence/planner-search-2026-12-28.json)).

| Held-out tasks that can be solved | Greedy | Backtracking | Beam |
| --- | ---: | ---: | ---: |
| Chosen by kind, 35 | 17 (33 to 64%) | 29 (67 to 92%) | **29** (67 to 92%) |
| As drawn, 51 | 38 (61 to 84%) | 50 (90 to 99.7%) | **50** (90 to 99.7%) |
| Mean missed wishes above the best, chosen / drawn | 1.01 / 0.75 | 0.76 / 0.71 | 0.44 / 0.52 |
| Cost of all tasks, chosen / drawn | 172,100 / 248,200 | 484,500 / 439,700 | 649,800 / 782,100 |
| Time, median and 95%, chosen | 19, 51 ms | 34, 116 ms | 41, 122 ms |
| Most memory | 2.5 MiB | 2.5 MiB | 2.6 MiB |

- **Broken rules in accepted plans: 0** in every arm. **Called infeasible although solvable: 0** for all three.
- **Beam against greedy:** 34 points more on the chosen tasks (95% interval 23 to 43, by template) and 24 more on the drawn ones (14 to 38). In both sets 12 tasks were solved only by beam and none only by greedy, p = 0.0005. The target asked for 15 points, an interval above zero and p below 0.05. It is met.
- **The gain comes from going back, not from the breadth.** Backtracking solves exactly the same tasks for less. What the breadth buys is plans that miss the wishes less.
- **Beam's 7 failures** all ran out of nodes: 6 of the chosen tasks and 1 of the drawn. Most edits were kept out by sight, distance, overlap or order.
- **Impossible tasks, 8 and 9:** beam showed 2 of each to be infeasible. The other 13 ended as `exhausted`.
- **By kind, chosen set:** where the best first step is a trap, greedy solved 0 of 15 and beam 11. "Trap" is defined by that step, so greedy can't solve them. That is why the set as drawn is there too.

**Solver only** solved 4 of 35 and 5 of 51 in that run, and called 6 solvable tasks infeasible. That was a fault of the comparison and not of the solver: it was given a rectangle around the middle of each object, and it keeps the whole object inside. Put right afterwards, it solves 6 of 35 and 7 of 51 and claims nothing false. For 50 of the 86 tasks that can be solved it was not asked at all, because more than 4 things change at once. Otherwise its places are mostly not on the list. So this shows how badly a free layout fits a list of edits, and not how good the solver is.

Development, chosen and drawn: greedy 16 of 32 and 13 of 19, backtracking 32 and 19, beam 31 and 19.

## What this allows

A trial behind the switch, by somebody who decides that. It does not show that a designer likes the plans.

- The author of the search also wrote the rooms, and knew how many of each kind the held-out set has. No person outside has judged it.
- 5 templates in each set are few, so the intervals by template are rough.
- The search and the count of what is possible share the hard checks. A mistake in those would show in neither. The solver is the only separate judge.
- Problems are small: 3 to 5 steps with 2 to 5 edits each. Larger ones need more nodes.
- No tokens were used in the comparison, because the written scorer has none. That limit is only tested.
- A generator is code of the caller. It has to give the same answer to the same scene, and it can be stopped only at its tool calls.
- If the first steps have been applied, the scene has a new revision, and those steps count as changed. Take them out of the problem first.
- A changed wish revises nothing.

## Taking it back

Leave the switch off. Nothing else imports the package, so reverting the change removes it, and no stored data has to be converted.

## Replan scope

A prior receipt can be reused only within the same project and scene. Replanning accepts later revisions and authority epochs because it verifies retained operations against current state. A receipt issued in a later revision or authority epoch is refused when the state has rolled back. Scope refusals release neither earlier steps nor the earlier plan digest.

These checks apply to in-process proposal receipts. Product still owns idempotent execution, persistence and acceptance of a worker's result. The supported pin remains `0c3769060f444938eb1e9a7a3e7d8a85b444665f`. See [the Product rehearsal](plan-revision-replay.md) for what is available at that pin.

Rollback is a revert of this isolated change. The existing disabled-by-default search flag and persisted Product contracts are unaffected.
