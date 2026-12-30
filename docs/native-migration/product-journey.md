# One request through the product's own database

[The design replay](design-replay.md) applies an edit to a copy in memory. This one sends the same request through the product's route, with a signed-in account, the product's D1 tables, its scene store and its credit tables, against the real service process ([#345](https://github.com/Scenographist/model/issues/345)).

```bash
node scripts/replay-product-journey.mjs --offline --product <commit> --clone <product clone> --modules <folder with that commit's node_modules>
```

It needs `SCENO_ML_PYTHON`, the native program, and an install from the lockfile of exactly that commit. Something missing is `blocked` (exit code 3), never a pass. One run takes about 90 seconds.

**It qualifies no model.** The model is a script that knows one sentence.

| Part | What it is here |
| --- | --- |
| Service, planner, ranker, solver, confirmation | real processes |
| The product's client, route, sign-in, checks, apply, undo, scene history | the product's code in its test Worker |
| Database, scene store, credit tables | the product's own, local, thrown away |
| Accounts, scene, permission, reference | made up |
| Model | a script |
| Payment, providers, queue consumer, production | not part of it. The paid case stops at a queue that sends nothing |

## What is checked

26 cases: the whole way; the same yes five times, and undo twice at once; a paid row beside the move, charged once; a lost reply; the service process killed at four places and started again; permission gone, reference withdrawn, old scene, unknown sentence; another account and an ended session; the scene moved, locked or emptied between preview and yes; a later edit before the undo; and the product stopped at seven statements while it applies or takes back.

After each one the test counts edits, receipts, takes, jobs, credit holds and published packages, and measures the gap in the stored scene itself.

The JSON receipt includes the model commit, product commit and tree, and input digests. The replay fails if its inputs change during the run, or if the Worker report omits, skips or repeats a case.

## Results, 28 December 2026

| Product | Result |
| --- | --- |
| Pin `0c376906` | blocked: it has no client of the service yet |
| Main `1aa05fee` | 25 of 26. An undo that stopped after its claim never happened, and every later one said "already undone" |
| `f122fe0d`, the repair of that | 26 of 26 |
| Main `eb51dfd4`, which has the repair | 26 of 26 |

## Limits

- If the product stops between the receipt and the take, the take never comes. The edit and its undo are whole. The cases expect this, so a repair will show.
- The product makes a new request id for every question. Asking again after a lost reply therefore runs the planner again. Nothing is charged for it today, but nothing could be settled from it either.
- No take, package or picture is published on this way, so "no second publication" is only a count that stays 0.
- The clock of the client stands still while it asks, because that of the service process does.
- CI does not run it: the pin has no client. It can join `product-tests.yml` when the pin has one.

Going back: delete the script and `tests/integration/design-request/journey*`. Nothing else uses them.
