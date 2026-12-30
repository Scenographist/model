# From the present path to a native one

Nothing native answers a user today. `contracts/native-compute/stages.v1.json` says how far each operation may go, and all of them are in `shadow`. The product starts neither.

## The chain

1. The product sends a signed request to the model service (`contracts/model-service`, unchanged).
2. The gateway decides whether a model may run. At present that means fixtures only.
3. The proposal goes to a review before it is signed. The review can stop a proposal with a code. It cannot change one.
   - `src/service/mesh-review.ts` checks every mesh. A proposal without one is refused, unless the service is set up to allow that.
   - `src/service/layout-review.ts` checks chosen layouts against every hard limit. The question comes from the product's frozen request and never from the model. A limit that nobody can decide counts as broken.
4. The review asks its questions through `src/native/route.ts`, which picks the TypeScript or the native path.
5. The product verifies the signature, checks the proposal with its own code, shows a preview, and commits only after a person agrees.

The service has no way to write to a scene, an account or a bill. Without the `review` option it behaves as before.

## What is connected

| Part | How the service reaches it | What was tried |
| --- | --- | --- |
| Meshes and boxes in Rust | `src/native-operations/mesh.ts` and `boxes.ts`, through the route | Same answers as the exact reference |
| The solver of layouts in Rust | `layout.ts`, through the route | From the search to the signed answer, in all four stages, with a stand-in for the model |
| The Python planner | `planner.ts` starts `scenographist_ml.planner.ranking_worker`. An approval names the interpreter and every source file | It orders only edits that the labels call possible. Its order reaches nobody |
| The planner that uses the solver | `src/service/edit-planner.ts` asks it for one edit of a frozen scene. `edit-review.ts` compares the proposal with that edit word for word, and has every limit checked again through the route | `tests/integration/edit-chain.test.ts`, below. Nothing starts it outside of tests |
| The context of a scene | It goes along with the question to the planner, with the project, revision and rights it has to belong to | An old, changed or foreign one ends the request |
| A model runtime | The gateway, as before. The supervisor starts the process | Fixtures only |
| Jobs on a worker | Not through this service. The product's own agent takes them from its queue | `gpu/worker` passes 10 of 10 tests inside the agent of product commit `fe546ba4`. The pin has no such agent |
| A learned ranker | Not connected. `planner.ts` refuses an answer that says it was learned | Needs approved weights |

`tests/native/operations.test.ts` and `tests/service/native-chain.test.ts` hold these.

## One edit, from the request to the preview

`tests/integration/edit-chain.test.ts` runs the parts together with the real programs: the product's scene and rules at the pin, the verified context with a research source, the solver in Rust, the planner in Python, the second check, the signature, the proposal and the product's `previewPlan`. A case stands half a metre from a locked pillar and needs one metre. The preview moves it by half a metre, can be undone, and is applied by nobody.

| What goes wrong | What stops it |
| --- | --- |
| The scene has another revision or other content, before the plan | `STALE_REVISION` |
| The scene changes after the answer was signed | `stale-revision` from the proposal |
| Another project, a withdrawn source, changed or missing rights | `CONTEXT_SCOPE`, `CONTEXT_WITHDRAWN`, `PERMISSION_CHANGED`, `NOT_PERMITTED` |
| A distance is not set, or cannot be reached | `unknown-requirement`, `search-exhausted` |
| The model changes an operation, even harmlessly, or names another plan | `EDIT_CHANGED`, `EDIT_NOT_OFFERED` |
| One byte of the answer changes | The signature |
| The planner is killed | `WORKER_ENDED`. A new one gives the same plan |

Run it with `SCENO_ML_PYTHON=<python with ml/uv.lock> SCENO_PRODUCT_PATH=<checkout at the pin> npm test -- tests/integration/edit-chain.test.ts`, after `cargo build --release` in `native/`.

The model is a script that names the plan, and the scene is made up. So this shows that the parts fit and what stops an edit, and nothing about how good an edit is. Only floor moves can be checked a second time. Every other operation, and every change of a cue, is refused.

The first run found a break that no single branch could show: the planner still sent the solver's old frames. Its own tests use recorded answers and passed.

## The stages

| Stage | Who answers | What else runs |
| --- | --- | --- |
| off | present path | nothing |
| shadow | present path | the native one, afterwards. Its answer is compared and thrown away |
| canary | the native path for a share of the projects, if both agree | the present path, each time |
| active | native path | the present path when the native one fails |

- `canary` and `active` need an approval: a person, a date, the digest of one program and the digest of the receipt they looked at. A new build of the program falls back to `shadow`. The file is read again at each start, and another file than the named one does not start. Between that reading and the start there is a short gap, so the service must not be able to write to the file.
- What the present path refuses as input is refused on every path. A native answer has to have the exact form, and its counts have to fit each other and the mesh.
- Each capability moves on its own. There is no switch for everything.
- One difference switches a capability off, and so do three failures in a row. It stays off until the service is started again, so look at the log first. A comparison or a log that breaks never changes the answer.
- An operation with a known fault cannot leave `shadow`, whatever the approval says.

## Where each operation stands

| Operation | Correct | Fast enough | Next |
| --- | --- | --- | --- |
| `mesh.topology` | Agrees with every counted case | No. For 10,000 faces it takes twice the time of the TypeScript baseline, and for 100,000 about the same. The limits were 1 and 3 times faster | Keep TypeScript. A faster version of the present reference helps more than a move |
| `mesh.solid` | Yes, on every case that was tried. Both once accepted surfaces that cross exactly along their sides. Since the repair in #255 both refuse them, also on 2,500 meshes built from tetrahedra (`scripts/mesh-oracle.ts`), whose right answer comes from the building and not from either program. 86 of those cross | Within its limit: about half a second for 100,000 faces. The TypeScript check stops at 632 faces | A person approves the canary |
| `layout.confirm` | Yes, on every case that was tried. It says yes or no for the whole list | Not measured here | A person approves the canary |
| `boxes.ask` | Yes, on every case that was tried | Measured in `docs/native/spatial.md`, not under these limits | Nothing in the service asks it yet |
| `planner.rank` in Python | It loses no edit and invents none. **Whether its order is good, nobody knows:** TypeScript has no planner to compare with | Not measured | Designers judge the order. Until then the stages file blocks it |
| a learned ranker | Only a fixture exists | Not measured | Needs approved weights, and the runtime of the pull requests about admission and supervision |
| GPU kernels | Tested on a software renderer only | Not measured | Needs a machine with a GPU |

The exact TypeScript check of `mesh.solid` compares every pair of faces and stops at 200,000 pairs. So a mesh with more than 632 faces is refused with `MESH_TOO_LARGE` when the review is on, and `shadow` gives no evidence for it: the log says `PRESENT_REFUSED`. For larger meshes the only independent check so far is the one mesh of the benchmark, whose volume is known from a formula.

The baseline answers fewer questions than the Rust kernel: it does not count vertices at equal positions or faces with three corners in line. So the kernel does more work in its time. The receipts are in `benchmarks/native/receipts`; the newest one is `2026-12-27-geometry-solid-repaired.json`.

## Going back

1. Set the capability to `off` in the stages file and start the service again. `NativeRoute.switchOff` does the same at once inside a running service.
2. Requests without a stored answer are sent again under their old id. The product keeps the request, debits once for each id and commits once for each id.
3. If the fault is in the service itself, start the last approved version. The contract has not changed, so the product needs no change.

`tests/service/native.test.ts` rehearses this with a stand-in for the product: the answer is lost, the native path is switched off, a new service answers the stored request, and there is one debit and one commit. It was not rehearsed with the real product or on a deployed service.

The TypeScript path stays until a later pull request removes it, after an independent review of an active native path.

## Where it runs

| Choice | For it | Against it |
| --- | --- | --- |
| On the user's own machine | Scenes stay there, and there is no hosting bill | Every kind of machine has to be supported |
| One machine that the owner runs | One known environment | Somebody has to run it, and the product reaches it over a network |
| A hosted service | No machine to look after | Cost, access rights and a contract about the data |

The internal channel works inside one machine only, over the pipes of a process. The service listens on a socket or on this machine's own address.

## What the owner has to decide

- [ ] Which model may run, by exact revision and licence: product issue 1183.
- [ ] Where it runs: product issue 1184.
- [ ] Who approves a stage, and who reviews independently of the author.
- [ ] The share of projects for a first canary, and how long it lasts.
- [ ] Whether a stopped native path falls back to TypeScript, as it does now, or refuses.
- [ ] A machine with a GPU for the measurements that are blocked.
