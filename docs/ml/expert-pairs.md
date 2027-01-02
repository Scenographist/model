# From an expert's edit to a preference

Issue #337. Code: `ml/src/scenographist_ml/data/expert_pairs.py`. Contract: `contracts/ml/expert-pairs/`.

This turns edits that an expert accepted into lists that a ranker could be trained on. It has only ever run on
made-up edits. **No real edit, no customer record and no judgment of a person is in this repository, and nothing was
trained with it.** `sceno-ml train` doesn't read what it writes.

## In which order things happen

1. **The intake is read.** It holds names, digests, purposes, a digest of the consent and the lineage of each source,
   and nothing of a scene. Its own digest comes from the owner, separately.
2. **What belongs together is found.** Sources that share a project, world, family, asset origin, scene revision, declared near-copy component or originating
   contributor form one group, including indirect links. Real intake requires opaque contributor and project IDs. The rights
   holder may represent multiple contributors, so its ID does not define the split.
3. **Who may be read.** A sealed source, one without the purpose `training`, and every source in a group with one of
   those are never opened and never asked for. A permission preflight excludes the whole group if any otherwise
   eligible member lacks a training grant. The authority is asked again immediately before opening each source.
4. **The bytes** have to be those that were cleared.
5. **The edit is replayed** on a copy of the scene before. The result has to be the approved scene in every field, and
   the cue times those of the approved state. A difference where the edit changed nothing has a refusal of its own:
   somebody approved more than this edit.
6. **The pairs are made** (next section).
7. **Groups are joined** whose admitted rooms are near copies of each other, even when a room supplies no preference list. Each group goes to
   training or validation as a whole. There is no test split: what is held out is sealed and never comes here.
8. **Each permission contributing to a published group is asked again**, including for sources that yielded no list, and only then the folder gets its name. A withdrawal at any moment before that
   leaves nothing behind.

## What counts as said

| The expert | Pairs |
| --- | --- |
| accepted one edit and rejected others by name | the accepted one over each rejected one |
| accepted two or more as equally good | each of them over each rejected one, none among themselves |
| rejected everything | none. Rejected edits have no order among themselves |
| said nothing, or nobody knows | none |
| accepted an edit that was not among those shown | it joins the list as a candidate and is recorded as not shown |
| did not mention an edit that was shown | that edit is in no pair. It is listed under `unsaid` |

Two ways to write one edit count as one edit when they leave the same scene and cues. Whoever accepts one of them and
rejects the other contradicts themselves, and the source is refused. A forbidden edit is in no pair,
because the rules decide about it and not a preference. That is an edit that breaks a rule, leaves a requirement open
or gives one thing two values. An accepted edit that breaks a rule of its own task refuses the
whole source.

A record that can't be read refuses its own source, and the others go on.

**Generated alternatives** follow the product's recipe (4 for each accepted edit, seed 7). No person saw them. An open requirement disqualifies a generated alternative. The remaining controls
stand in `generated` and not in `said`, are counted apart, and take part in a loss only when a caller asks for them.

Contradictory directions within a record cause refusal. Different designers can disagree across records, and those records keep their individual directions while sharing one split.

In a batch an edit that nobody judged has the grade −1. The ranker scores it like the others, and the loss leaves it
out, so its score gets no gradient.

## Numbers of the made-up set

`contracts/ml/expert-pairs/receipt.v1.json`, 16 sources with one way of ending each:

| | |
| --- | --- |
| lists | 6 |
| pairs that somebody decided | 12 |
| generated pairs | 24 |
| shown edits that nobody spoke about | 34 |
| accepted edits that were not shown | 3 |
| refused | 10, each for another reason |
| domains by lists | the largest has 33 %, as if there were 4.5 equal ones |

The receipt has counts and fixed words only: no name of a source, scene, person or studio.

```bash
uv run --locked sceno-ml expert-pairs --root .. --check
```

## When somebody withdraws

`read_lists` checks the manifest's `groupPermissions` before opening a shard. The reader also rejects a group that crosses partitions in the named manifest. These bindings cover the whole group, including unjudged or rejected-all sources that supply no training rows. Checkpoint eligibility uses the same bindings. An authority epoch change
invalidates cached checks. The reader rechecks each list's source and verifies that the named manifest still exists
before returning a list.

`withdraw` resolves source IDs to groups, invalidates the dataset digest and removes every shard containing a list
from any affected group. The manifest includes digests of related source IDs whose own edits yielded no list, so
those IDs can also identify the group. Older manifests support removal through the source and group fields already
present on published lists. Legacy manifests that name a related source without an authority binding require re-export before training use. Unrelated lists that shared a removed shard can be exported again if eligible.
The previous dataset digest and checkpoints referring to it lose eligibility. Contributor IDs and group membership
stay in intake and manifest metadata, outside ranker inputs.

What this can't do: remove the influence of a source from weights that already learned from it. Such a checkpoint is
no longer eligible and has to be replaced by one that never saw the source.

## What the owner has to supply for real edits

Nothing of this goes into Git, neither the files nor the intake.

1. **Written permission** of each holder that names training. Consent to a review, to evaluation or to retrieval is
   another purpose. Answers of a blind review have another shape and are refused here.
2. **An implementation of `Rights`** that asks the authority of issue #219, and a reviewed change that puts it in.
   Today the only one outside the tests is `NoRights`, which permits nothing.
3. **A folder** with one file for each source (`<id>.json`) and `intake.json`, in the form of
   `intake.v1.json` and of `read_edit`. Ids are opaque: letters, digits, `-`, `_` and `.`.
4. **The digest of the intake**, sent on another way than the file.
5. **Every edit with what was shown**, at the revision at which it was shown, and with what the expert rejected by
   name. A log that holds only the final scene can give generated pairs and no pair that a person decided.
6. **Sealed cases marked as sealed**, with their projects, asset origins and worlds. The custodian can link private near copies via opaque `nearCopyGroup` values before intake. Their scene bytes stay outside the compiler.

Someone other than the implementer has to review 1, 2 and 6 before a first compilation of real edits.

The updated synthetic fixture manifest is `fdfc9f476f918817ed00e1dad395ccd5da8d36b1be0379a24db53e59a667462b` on Model base `a45a6c4cb31b1f1bc0378f46db27598a70ca2650`. The updated receipt changes the manifest digest and preserves all six lists, 12 decided pairs and 24 generated controls. Revert the isolated change and its fixture metadata to roll back. New exports should be compiled again by the current reader after any rollback or reinstatement.
