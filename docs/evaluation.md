# Evaluation contracts

`src/evaluation/contracts/` defines how a task is registered, kept hidden, run and scored. It decides whether a result may be compared. It never decides that a model is qualified.

## Who does what

| Role | Holds | Must not be |
| --- | --- | --- |
| Author | Writes the expected answer and a negative control | The producer |
| Custodian | The vault: answers, salts and the canary, outside every Git working tree | The producer |
| Producer | Runs the system under test. Sees prompts, inputs and budgets | The scorer |
| Scorer | Scores a run against the vault | The producer |

A manifest is safe to publish. It holds salted commitments, so it reveals neither the answer nor whether the right response is a refusal. `loadVault` refuses a vault stored inside a Git working tree.

These roles are names in a document. The code checks that they differ. It cannot prove who is behind a name, so a person must.

## Life of a task

1. `register` turns drafts into manifests, prompts and a vault. It refuses a task whose negative control would pass.
2. `assignSplits` groups tasks by source family, issue, patch, parent, and exact or near duplicate prompts. It needs the prompts for the last part. A split made without them says so and cannot support qualification. A whole group goes to one split: `public-smoke`, `development`, `sealed` or `holdout`. Anything public, or related to something public, is `public-smoke`.
3. A `TrialPlan` freezes the tasks, start commit, model, runtime, prompt profile, seed, order, attempts, corpus and arms.
4. Each arm (`baseline`, `retrieval`, `tools`) runs the same plan. Only the arm may differ.
5. `scoreArm` scores one arm. `compareArms` compares them per class and per family, never pooled.
6. `qualificationBlockers` lists why a score cannot support qualification. An empty list only means nothing here rules it out.

## Outcomes

`pass`, `fail`, `refusal`, `timeout`, `blocked`, `skipped` and `contaminated` are kept apart. The denominator is always every assigned task. A human decision or image metric that the producer recorded about its own output does not count. A missing attempt, an extra attempt, an edited split lock, a changed budget or pin, an unauthorized tool, a stale oracle or a leaked answer makes the run not comparable. The per-task outcomes are still kept.

## Relation to the product scorer

`exact` and `set` answers can be converted to the product's `sealed-eval/v1` with `toProductDocuments`, and its scorer agrees on them. Numeric intervals, geometric invariants, perceptual checks, human decisions, refusals and timeouts have no form there. The conversion lists each one as a loss.

## Evidence

| | |
| --- | --- |
| Command | `npm run check`, then `SCENO_PRODUCT_PATH=<product clone> npm test` |
| Product pin | `src/product/pin.ts` |
| Input | 14 public synthetic tasks in `smoke-suite.ts` with mock producers |
| Product comparison | Reads the pin from Git objects. Without `SCENO_PRODUCT_PATH` it shows as skipped, as it does in CI |

## Regression set

Sixty public cases with written answers and references are in [regression-set.md](regression-set.md). They show a system getting worse, never that it is good.

## Limits

- Everything here ran on synthetic data. No model has been run or measured.
- No sealed or holdout task exists yet. People outside this work have to write them: see [holdout-handoff.md](holdout-handoff.md).
- Duplicate detection compares text. It misses the same task reworded or translated.
- Leak detection finds literal answers and encoded canaries. Answers under 12 characters are listed as unchecked and need a recorded manual check.
- The leak check covers only the text the scorer was given. A prompt or corpus that does not match its digest is refused. A scoped file that was not supplied blocks qualification, but the code cannot tell whether a supplied file is the right one.
- The research folder on Google Drive could not be read, so nothing here is taken from it.

## Undo

Revert the commit. Nothing else stores this format.

An opening for one candidate spends the other known members of that lineage
in the assessed holdout cohort. Each task still needs its own opening record
for the current candidate. This check uses the preregistered manifests supplied
to the evaluator. The custodian still records relationships across cohorts and
keeps prompts, sealed answers and opening evidence outside the repository.
