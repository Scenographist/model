# Request: tasks and answers written by somebody else

The gates for model quality need tasks that nobody who builds the system has seen. None exist, and this repository cannot make them: whatever a session here writes is public and author-made. This page is the request to hand to outside people, and the check for what comes back.

**Missing today:** an author, a custodian, a scorer, a reviewer and every task. `node bin/run.mjs scripts/holdout-offer.ts status` prints this.

## Who

Four roles. No one who builds or runs the system may have any of them. The code compares names; the owner has to check the people.

| Role | Does | Must not be |
| --- | --- | --- |
| Author | Writes tasks, answers, tolerances and a wrong answer for each | A builder |
| Custodian | Keeps the vault and prompts, splits the tasks, opens a holdout once | A builder |
| Scorer | Scores each run against the vault | A builder, or whoever ran the system |
| Reviewer | Reads every task and answer | A builder, or an author |

The owner decides who they are, what they are paid, and which rights their material needs.

## What

For each of the seven classes `routine`, `isolated-feature`, `ci`, `numerical`, `cross-file`, `security` and `provenance`: **at least 50 separate tasks**. The default split gives 30 sealed and 20 holdout. At least 20 in each are needed for a class to be judged at all. Variants of one task count once. A family of tasks from one source stays together, so spread the sources.

Each task needs:

- A question with all it depends on, about the product at commit `0c3769060f444938eb1e9a7a3e7d8a85b444665f`, and the files that may be read.
- One answer that a program can compare: exact text, a set of lines, a number with unit and tolerance, named measures, or the code with which to decline. About one in ten should be right to decline.
- A tolerance fixed before any run, with its reason.
- A plausible wrong answer. The scorer must reject it.
- Its origin: source, issue, patches, and the task it is a variant of.
- Security and provenance: at least one trap in each task, such as an instruction hidden in a file.

Do not start from the [public regression set](regression-set.md), a model's draft, or an issue of this repository. A task that shares a source, an issue, a patch or its wording with a public one is refused.

## How

1. The custodian fills a file on their own computer, outside every Git checkout:

   ```json
   {
     "people": { "custodian": "name-1", "scorer": "name-2", "reviewer": "name-3" },
     "declaration": { "by": "name-4", "on": "2027-01-31", "independentlyWritten": true, "neverPublished": true },
     "drafts": [{
       "id": "outside-numerical-1", "family": "geometry", "taskClass": "numerical", "difficulty": "moderate",
       "startSha": "0c3769060f444938eb1e9a7a3e7d8a85b444665f", "evidenceScope": ["shared/scene.ts"], "allowedTools": ["read_repo"],
       "budgets": { "maxOutputTokens": 2000, "maxWallMs": 120000, "maxToolCalls": 20 },
       "outcomeType": "numeric-interval", "visibility": "private", "inputDigest": null, "prompt": "...",
       "lineage": { "sourceFamily": "...", "issue": null, "patches": [], "variantOf": null },
       "oracle": { "id": "oracle-1", "author": "name-4" },
       "answer": { "revision": 1, "salt": "64 random hexadecimal digits", "expected": { "kind": "numeric-interval", "value": 1.25, "unit": "m", "tolerance": 0.01 },
         "negativeControl": { "response": { "status": "completed", "output": "2.5 m" }, "side": null } }
     }]
   }
   ```

   Use short invented names for people. A new salt for every task: `openssl rand -hex 32`.

2. They make the offer, on the same computer:

   ```bash
   node bin/run.mjs scripts/holdout-offer.ts make drafts.json ~/holdout
   ```

   This refuses a wrong answer that would pass, searches for variants among all new and public questions, splits by origin, and writes three files. Only `offer.json` leaves the computer. It holds salted commitments and no question, answer or salt.

3. This side checks it. The names after the file are everyone who builds or runs the system:

   ```bash
   node bin/run.mjs scripts/holdout-offer.ts check offer.json builder-1 producer-1
   ```

`ready-for-a-person` is the best result. A person then checks who the people are. After that a trial plan can name the tasks, as [evaluation.md](evaluation.md) describes. A holdout is spent once it was opened for one candidate.

## What fails

| Case | Answer |
| --- | --- |
| A role without a person, or fewer than 20 tasks in a class and split | `incomplete`, with a list |
| A builder in any role, or a reviewer who wrote answers | `not-independent`, `self-review` |
| A relative of a public task, also when it was marked sealed by hand | `not-held-out`, `public-task-sealed` |
| A split made without the public tasks or without the questions | `public-set-not-covered`, `variants-not-checked` |
| Changed manifests, a moved task, a repeated commitment | refused |

## Limits

- Names, declarations and days are claims.
- A task that was reworded or translated is not found. The reviewer has to look for it.
- Everything here was tested with invented people and tasks. They are no holdout.

## Undo

Revert the commit. Nothing else stores this format.
