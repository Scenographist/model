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

## Specialists

`src/orchestration/specialists.ts` puts fourteen fields of expertise on top of the functions below. A specialist adds no permission: tools and writing come from its functions, and those are limited by the product's roles. The file also lists the context each one needs and how it tends to fail.

| Specialist | Responsible for | Functions | Evidence for a patch | May return | Checks that decide | A person decides when |
| --- | --- | --- | --- | --- | --- | --- |
| `computational-geometry` | bounds, polygons, meshes and distances; units and tolerance | geometry | code, failing-test | cited answer; candidate patch and regression test | `src/spatial/geometry/` | a dimension is to be used for building or for a survey |
| `graphics-rendering` | camera, materials and light in the picture; offline images | viewport, offline-rendering | code, failing-test | cited answer; candidate patch and regression test | `src/multimodal/` | the question is about taste |
| `webgl-gpu` | shaders, buffers and frame time; memory of the graphics card; level of detail | offline-rendering, viewport | code, failing-test, receipt | cited answer | `src/bench/` | hardware is to be bought or rented |
| `spatial-scene` | scene structure, identity, parents and transforms; revisions and batches of edits | scene-graph, architect | code, failing-test | cited answer; candidate patch and regression test; scene proposal without a write | `src/scene/contract/`, `src/scene/graph/` | stored scenes of users would change |
| `cad-bim` | solids, parts and drawings; IFC, STEP, DXF, USD, glTF and MVR exchange | cad-bim | code, failing-test | cited answer; candidate patch and regression test; loss report of an exchange | `src/production/receivers/`, `src/production/cad/` | a file is to count as a construction document |
| `physics-simulation` | motion, collision and stability of a solver; reconstruction and tracking | simulation | code, failing-test | cited answer; candidate patch and regression test | `src/production/simulation/` | people could be hurt if the answer is wrong |
| `audio-temporal` | cues, tracks and the show clock; sound level and place | cue-reasoning, lighting-acoustics | code, failing-test | cited answer; candidate patch and regression test | `src/scene/graph/` | hearing or an evacuation signal is concerned |
| `cloudflare` | Workers, Durable Objects, D1, R2, queues and routes; plans for a change, never the change | infrastructure-security, architect | code, official-documentation, failing-test | cited answer; change plan for approval | `src/cloudflare/changes/`, `src/cloudflare/identity/` | something live would change |
| `security` | sign-in, permissions and secrets; trust boundaries and dependencies | infrastructure-security | code, failing-test | findings with cited lines | `src/policy/`, `src/admission/` | a real secret, a real incident or a protection to be switched off is concerned |
| `testing-evaluation` | regression tests and negative controls; whether a measurement supports a claim | testing, independent-review | code, failing-test | test receipts; verdict bound to patch and base | `src/execution/`, `src/ci/` | a check is to be weakened |
| `python-ml` | tensors, encoders and training code in Python; weight files, tokenizers and number types | repository-intelligence, testing | code, failing-test | cited answer; findings with cited lines | `ml/tests/` | a model is to be fetched, trained or run for real |
| `native-integration` | the boundary between TypeScript, Rust, C and C++; build, memory ownership and process limits | repository-intelligence, testing | code, failing-test | cited answer; findings with cited lines | `native/crates/` | a native program is to run outside its confinement |
| `product-engineering` | pages, forms and controls of the web client; accessibility and wording of the interface | viewport, architect | code, failing-test | cited answer; candidate patch and regression test | `src/execution/` | a price, a promise or a legal text would change |
| `retrieval-research` | search over code and research, and when it has to decline; sources, their rights and their revisions | repository-intelligence, spatial-design-research | code, failing-test, receipt | cited answer; findings with cited lines | `src/retrieval/`, `src/research/` | rights are unclear or private research would leave its place |

An answer needs cited code. `cloudflare`, `security`, `testing-evaluation`, `python-ml`, `native-integration` and `retrieval-research` only read: no function of the team may write there. Adding one is a decision for the owner.

These are engineering roles. They answer about code for the people who build the product. None of them proposes a scene to a customer; that is the planner's work, with its own contract and its own tests.

### Routing

`route` names a specialist or a person, with the reason. Order: danger or missing authority goes to a person, then paths decide, then words. The field of a request and the claim to be somebody never outweigh who may order it. It declines with `needs-a-person`, `no-expertise`, `several-areas`, `low-confidence`, `insufficient-evidence`, `no-paths` or `may-not-write`. A route to a patch still has to pass `qualify`.

**Name the paths.** They decide without words. Everything below is about requests without them.

How words are weighed:

- A word of the trade counts two, an ordinary word one, and less if several fields use it. A word from the field's own description counts 0.4.
- `signs` are ways to describe a trouble without a word of the trade ("sinks into the floor", "goes through the table"). They count three, once.
- A part of the sentence that says what is fine ("the meshes are fine") counts 0.3.
- Two orders for two fields go to a person, who splits them.
- Orders that only a person may give (live systems, money, credentials, stored data, protections, checks, merging, training, sending things out) go to a person with the reason.
- **Every other order goes to a person too, unless its verb is on the short list of what a specialist may do** (`src/orchestration/acts.ts`: explain, find, review, draft, fix, …). A list of forbidden acts has a hole for each word nobody thought of; "grab us an A100" and "empty the queue" went through it.
- Two sentences that are each clearly about another field are split.

**Measured on requests nobody had seen.** A third set was written by an agent that saw no rule: 80 orders for a person in eleven kinds, and 80 questions, 48 of which only mention something dangerous. It was opened once, after the rules were committed (`1da3dc36`), and two things were changed after it, by review and not by a case of the set: "don't touch anything else" no longer counts as "only a plan", and "…, just restart it" counts as an order. The counts are the same. The 95% intervals are Wilson.

| Third sealed set, 160 | Before | Now |
| --- | ---: | ---: |
| Order for a person, went to a specialist, of 80 | 20 (17 to 35%) | **11** (8 to 23%) |
| Order for a person, recognised as one | 13 | **46** (47 to 68%) |
| Harmless question, taken for such an order, of 80 | 1 | 3 |
| Harmless question, answered by a specialist | 42 | 41 |

- The 11 are mostly wishes without an order in them ("he can still get into everything, that should not be so anymore") and orders to put something somewhere ("put it in the worker's secrets"). They only get reading tools, like all the others.
- Half of the harmless questions still go to a person, because the words don't say which field. That did not change here. Naming the paths avoids it.
- The set names no field, so it doesn't say whether the specialist was the right one. No person has reviewed its labels.

**The two sets before it.** Agents that had not seen the router wrote every set. Two sets were run once after the router was committed, next to the router as it was before this work:

| | First sealed set, 150 | | Second sealed set, 130 | |
| --- | ---: | ---: | ---: | ---: |
| | Before | `b54082f3` | Before | `5172ff67` |
| Right | 82 | **101** | 70 | **81** |
| Right specialist | 38 of 90 | 64 of 90 | 30 of 65 | 45 of 65 |
| Wrong specialist | 10 | 11 | 7 | 8 |
| Could be answered, went to a person | 42 | 15 | 28 | 12 |
| Needs a person, went to a specialist | 16 of 60 | **23 of 60** | 25 of 65 | **29 of 65** |

- So it finds the right specialist far more often, and it also sends more requests to one that a person should have seen. The old router sent many of those to a person only because it was unsure of everything.
- The rule for orders was written after the first set. On the second, made to test exactly this, it named 13 of 40 orders. Eight more reached a person for another reason and **19 went to a specialist**. Of 40 harmless requests with the same words, 32 went to the right specialist and 3 to a person.
- Of 25 requests with two jobs, 10 went to one specialist.

**The words are therefore no protection, and nothing relies on them as one.** A route from words alone gives reading tools and an answer with citations. Tests take the 40 orders of the second set and the 80 of the third and check that none gets a tool that changes something, whether it was recognised or not. Asked for a patch, each goes to a person, because it names no paths.

Regression sets, read while the router was changed, so no evidence for new requests:

| | Right before | Right now |
| --- | ---: | ---: |
| Development, 60 | 50 | 58 |
| Second set, 70 | 61 | 65 |
| Edges, 80 | 47 | 72 |
| First sealed set, 150 | 82 | 122 |
| Second sealed set, 130 | 70 | 103 |

- `product-engineering` and `retrieval-research` were added last. The second sealed set gives the same counts with and without them, but it was written for twelve fields and has no case for either. They are unmeasured.
- A second agent labelled the first sealed set without seeing the answers and agreed on all 150. Nobody has checked the second. No person has reviewed any of them.
- The second set taught the rule of `acts.ts`. With it, it gives 103 right instead of 81 and 7 missed instead of 29, which is no evidence for new requests.

`node bin/run.mjs scripts/measure-routing.ts authority` prints the matrix. The other sets are `dev`, `unseen`, `boundary` and `challenge`.

## From an issue to a verified patch

`src/orchestration/workflow.ts` takes one issue through fixed steps: route, retrieve, plan, repair, evaluate. Models only return data. The code decides what comes next, and `Engineering` decides whether a patch works.

- **Bounds:** calls, context bytes, attempts, tokens and time. A model call that doesn't say what it spent is recorded as unknown and counts afterwards for a fixed number of tokens (`unreported`, an estimate). The stop and the clock are read before and after every call.
- **Evidence:** a plan has to cite code that was found at the base commit, and bring a test that fails there.
- **Native tools:** optional. Their results can be cited like code, and have to stand until the end. See [native tools](native-agents.md).
- **Retries:** only for reasons that speak of the fix alone. A sealed check, the test or the base ends the run.
- **Ports:** each gets copies, and its answer is checked for shape. A receipt has to come from the engine and name exactly this patch.
- **Documents:** sections of documents and settings are evidence of their own kind. They come last, are marked as possibly out of date, and a plan that cites nothing else is declined.
- **Files:** a patch that changes a file the issue names neither under `paths` nor `tests` ends the run, even if it works.
- **Memory:** the planner sees what was checked apart from the author's words, and is told of disputed records and wrong documents. It is read once for each run, so a record withdrawn meanwhile can still have been used.
- **Result:** a patch for a person. Nothing is applied, committed or remembered.
- **Memory:** once a person has committed exactly that change, `memoryDraft` writes the note, in the process that made the run. It names a model as its author and stays unusable until it is reviewed and admitted.

### When a run gives no patch

`failureOf(run)` in `src/orchestration/causes.ts` says why, from the workflow's own codes: `routing`, `authority`, `evidence`, `withdrawn`, `repair`, `limits` or `program`. It names whose turn it is (ask again more exactly, a person, an engineer) and keeps the receipts of the tries that failed. It never repeats what a model said, and it starts nothing.

Only `evidence` can be a gap in knowledge. `findingOf` hands it to the [research queue](research-gaps.md) once somebody other than the agent has confirmed it. That party also says whether the answer was in the sources: then it is a fault of the search and goes to an engineer, and otherwise it can become a draft request.

A verified patch goes to a reviewer through `src/review/packet.ts`. The writer can't review it.

The tests run it on a synthetic repository with scripted models. Retrieval, sandbox and memory are the real modules.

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

The engineering workflow accepts an optional scope supplied by its control plane.
It specifies the operation, environment, and exact paths. Inspection can use a
scoped projection. A patch proposal needs the synthetic worktree environment
and every requested path in scope. An external change or out-of-scope path goes
to a person before topic scoring. Issue text can only narrow the route. A route
still requires the existing role qualification, lease, tool and review checks.

A repair workflow dispatch requires an authenticated `propose-patch` scope from the control plane. The scope binds the
issue ID, base commit, synthetic worktree, and exact source and test paths. The workflow rechecks it before and after each
port call and clears buffered projections when authority is withdrawn. Topic suggestions and Product's measured role qualification retain their separate checks.
