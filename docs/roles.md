# Team roles

Eighteen functions sit on top of the product's nine domains. A function is a label and a limit on a shared model.
It never adds a tool, path or power to the product role that does the work.
The code is `src/orchestration`; the table below is generated from `functions.ts`, and a test holds the two together.

## Who may do a subtask

`qualify` lets the product check the plan and measure the roles, then settles what the product leaves to its caller.
A subtask is assigned only if all of these hold. Otherwise it goes to a person, with the reasons.

- One role owns every path and holds every action. No owner, or two roles within 0.02, means a person decides.
- The scores belong to the exact model that will run: name, digest and generation.
- At least 20 trials scored by somebody else, a Wilson 95% lower bound of at least 0.70, and the class bar. Every sealed run for that role, model and class has to pass, so a good run cannot hide a bad one.
- The scores were earned under the same budget the subtask gets.
- A person accepted the roles document, and the evaluations document was sealed. Both are named by digest.
- The function may work in that role's domain and take every action.
- The policy is the product's, or stricter. A looser one is refused.

No domain is written by `sensor-contracts`, `testing`, `independent-review` or any other reading function.
No function writes in `gpu`, `interop` or `security`, so changes there always go to a person.

## What a lease allows

`Supervisor` runs the product's `TeamStore`. A lease lasts at most one hour and has an epoch.
Every use checks the lease again: holder, epoch, expiry, clock, revocation, emergency stop, and whether the scores and the model still stand.
A subtask also has a wall-time budget from its first claim, which a takeover does not reset.
A lease that fails is halted: its signal aborts, its worktree is removed, and a new holder gets a new epoch.
A subtask has one writer in one worktree, in a synthetic repository. A repository that holds the product's pinned commit is refused, and so is one whose settings could run a program. Its hooks never run.
Only a subtask that may `propose_patch` gets a worktree or can hand one in.
Read-only roles use `read`: frozen files at the plan's base commit, never a worktree.

Revoking an agent aborts its work in this process and removes all its worktrees. Another process notices at its next call.
Whoever embeds `Supervisor` should call `sweep` on a timer, which also catches leases that ran out unused.

A patch is accepted only after the required reviewers approved exactly its bytes on its base, and a member of another role tried to break it.
The changed paths come from applying the patch to the base, not from its headers. The branch head must be one commit on the base with exactly that result.
If a writer committed and then lost the lease, the branch stays for a person to look at. Until they delete it, the subtask gets no new worktree.
An invalidated subtask keeps the budget it has used. Rework that needs more is a new run.
Reviewers must be on the roster in the role they claim, and are never the author.

## What is not possible today

- **Real work.** Admission v1 has no model subject (see [the admission gap](decisions/admission-gap.md)), so every real model is refused. The product's own scores are synthetic; they run only as a `rehearsal`, which qualifies nobody and can ask only for a simulated external action.
- **L3.** The owner has not set `maxInterventionRate`. Until then no role meets L3, whatever its scores.
- **Starting agents.** The pinned product has no session driver. `SESSION_DRIVER` says so.
- **Two hosts.** The state directory is local. A supervisor waits a quarter of a second for another one, then refuses with `supervisor-busy`. After a crash a leftover `supervisor.lock` or `team.lock` refuses everything until a person removes it.

## Functions

| Function | Writes in | Extra review by | Tools | Model class | Inputs and context | Output | Runs in | After | Decided by | Metric |
|---|---|---|---|---|---|---|---|---|---|---|
| `orchestrator`: triage and task order | – | – | read_repo, search_repo, read_receipt | none | task; pinned-commit | team plan | no-execution | – | supervisor | plans accepted without a conflict |
| `architect`: interfaces and path ownership | – | – | read_repo, search_repo, read_receipt | shared-text | task; pinned-commit | decomposition and interface owners | no-execution | orchestrator | human | subtasks that did not need a second split |
| `repository-intelligence`: code and history at the pinned commit | – | – | read_repo, search_repo, read_receipt | shared-text | task; pinned-commit | cited code context | no-execution | orchestrator | human | citations that resolve at the commit |
| `spatial-design-research`: spatial design literature | – | – | read_repo, search_repo, read_receipt | shared-text-image | task; admitted-research | cited design context | no-execution | orchestrator | human | citations that resolve in the admitted source |
| `scene-graph`: scene structure, transforms and identity | geometry | – | read_repo, search_repo, read_receipt, run_tests, propose_patch | shared-text | subtask, owned paths, cited context; pinned-commit | candidate patch and regression test | strict-sandbox | architect, repository-intelligence | independent-reviewer | verified patches over independent trials |
| `geometry`: units, bounds, meshes and tolerance | geometry | – | read_repo, search_repo, read_receipt, run_tests, propose_patch | shared-text | subtask, owned paths, cited context; pinned-commit | candidate patch and regression test | strict-sandbox | architect, repository-intelligence | independent-reviewer | verified patches over independent trials |
| `viewport`: interactive view and camera | frontend | rendering | read_repo, search_repo, read_receipt, run_tests, propose_patch | shared-text | subtask, owned paths, cited context; pinned-commit | candidate patch and regression test | strict-sandbox | architect, repository-intelligence | independent-reviewer | verified patches over independent trials |
| `offline-rendering`: offline image synthesis | rendering | gpu | read_repo, search_repo, read_receipt, run_tests, propose_patch | shared-text | subtask, owned paths, cited context; pinned-commit | candidate patch and regression test | strict-sandbox | architect, repository-intelligence | independent-reviewer | verified patches over independent trials |
| `cad-bim`: solids, parts and building exchange | cad | interop | read_repo, search_repo, read_receipt, run_tests, propose_patch | shared-text | subtask, owned paths, cited context; pinned-commit | candidate patch and regression test | strict-sandbox | architect, repository-intelligence | independent-reviewer | verified patches over independent trials |
| `simulation`: motion, collision and numerical stability | physics | – | read_repo, search_repo, read_receipt, run_tests, propose_patch | shared-text | subtask, owned paths, cited context; pinned-commit | candidate patch and regression test | strict-sandbox | architect, repository-intelligence | independent-reviewer | verified patches over independent trials |
| `lighting-acoustics`: light and room sound, one domain for each subtask | rendering, audio | – | read_repo, search_repo, read_receipt, run_tests, propose_patch | shared-text | subtask, owned paths, cited context; pinned-commit | candidate patch and regression test | strict-sandbox | architect, repository-intelligence | independent-reviewer | verified patches over independent trials |
| `cue-reasoning`: cue timing and order | audio | frontend | read_repo, search_repo, read_receipt, run_tests, propose_patch | shared-text | subtask, owned paths, cited context; pinned-commit | candidate patch and regression test | strict-sandbox | architect, repository-intelligence | independent-reviewer | verified patches over independent trials |
| `sensor-contracts`: sensor data formats and calibration | – | security, physics | read_repo, search_repo, read_receipt | shared-text | task; pinned-commit | contract proposal, without access to a device | no-execution | – | human | contract fields with a stated unit and source |
| `asset-rights`: licence and provenance records | – | – | read_repo, search_repo, read_receipt | shared-text | task; admitted-research | evidence for a person who decides | no-execution | – | human | assets with a complete record |
| `testing`: withheld references and negative controls | – | – | read_repo, search_repo, read_receipt, run_tests | none | task; receipts | test receipts | strict-sandbox | – | independent-reviewer | negative controls detected |
| `independent-review`: replay and challenge of a patch | – | – | read_repo, search_repo, read_receipt, run_tests | shared-text | task; patch-and-base | verdict bound to patch and base | strict-sandbox | testing | independent-reviewer | defects found before a person did |
| `infrastructure-security`: trust boundaries, isolation and dependencies | – | security | read_repo, search_repo, read_receipt | shared-text | task; pinned-commit | findings | no-execution | – | human | confirmed findings over reported findings |
| `documentation`: evidence records | – | – | read_repo, search_repo, read_receipt | none | task; receipts | redacted packet | no-execution | independent-review | human | claims with a receipt |
