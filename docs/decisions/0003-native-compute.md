# 0003: Native compute behind the control plane

Status: proposed. Issue #213, for #211. It takes effect when somebody other than its author has reviewed and merged it.

## Decision

- **TypeScript stays the control plane.** [0001](0001-workspace.md) still holds for it: Node, no build step, Node's test runner. From now on 0001 covers *only* the control plane. It no longer says in which language numeric work runs.
- **Numeric work may run in native processes**, each started and ended by the control plane. They get one request at a time through one internal protocol (#222), with no credentials and no network.
- **There is no rewrite.** A module moves only when a measurement shows that it is too slow for the sizes that are needed, or when a mature library already does the work.
- **There is no second service.** Everything native goes behind `src/service/` and the gateway. `contracts/model-service/contract.v1.json` stays byte for byte as it is.
- **The product stays in charge** of scenes, identity, billing, admission, approvals and undo. A native process returns a proposal or a measurement.

## Six systems that must not be mixed up

| System | What it is | What it is not |
| --- | --- | --- |
| Scene planner | The planner and ranker for scenes and cues that customers use | Not an engineering agent, and no image or 3D generator |
| Engineering agents | Agents that work on Scenographist's own source and research | They share no model identity, data or approval with the planner |
| Spatial engine | Deterministic geometry, constraints and time | It contains no model. Its answers are not a statement about safety on site |
| GPU execution | Rendering, simulation and GPU jobs | It decides nothing |
| Control plane, with the Cloudflare part beside it | Requests, authority, contracts, evidence, supervised changes | It computes nothing large |
| Independent evaluation | Oracles, hidden answers, benchmarks, gates | It shares no code with what it judges |

## Languages

| Language | Used for | Not used for |
| --- | --- | --- |
| TypeScript | Contracts, authority, orchestration, evidence, exact oracles for small inputs | Loops over millions of numbers |
| Python | Tensors, training, embeddings, image reading, model runtimes with a Python interface | Authority, schemas of the product |
| Rust | Geometry, spatial indexes, constraints, vector search, job workers, GPU dispatch through wgpu | Model training, a second scene schema |
| WGSL through wgpu | The first GPU kernels, because they run on every vendor's hardware | Anything without a CPU kernel to compare with |
| CUDA, Metal | A kernel, only after a profile shows that the WGSL one is the limit | A first version |
| C and C++ | Existing libraries only: llama.cpp, OCCT, IfcOpenShell, Blender. Each in its own process | New code of ours |
| MLX, vLLM | Existing runtimes for Apple and NVIDIA hardware | They are adapters, not our kernels |

Rust forbids `unsafe` in the workspace. An exception needs its own crate, a measured gain and a review.

## Who owns what

| Thing | Owner |
| --- | --- |
| Scene schema, live writes, preview, apply, undo | Product |
| Who may load which model and runtime | Product admission. `src/runtime/activation.ts` enforces it here, #219 extends it |
| Weights | Nobody yet. No file here is a weight, and none may be fetched without the recorded rights and approval |
| Capability schemas | `contracts/native-compute/capabilities/`, one file per capability, written by its owner |
| Job leases | Product. `src/production/compute/contract.ts` states what a worker must keep |
| Numbers | The native kernel. TypeScript checks shape, size, digest, profile and revision, and does not compute them again |

`docs/native-migration/module-map.json` gives every file of `src` to one part, and every part to one issue. A test compares it with the Git tree, and checks which part may import which. To see it:

```bash
node bin/run.mjs scripts/module-map.ts
```

| Class | Meaning | Parts today |
| --- | --- | --- |
| KEEP | Stays in TypeScript | 15 |
| BRIDGE | Stays as the front of a native process | 4 |
| PROFILE | Moves only if a measurement shows the need | 8 |
| MIGRATE | The need is measured and the move is decided | 0 |
| REPLACE WITH EXISTING NATIVE LIBRARY | OCCT and IfcOpenShell for CAD and BIM | 1 |
| RETIRE ONLY AFTER VERIFIED CUTOVER | Replaced, reviewed and in use elsewhere | 0 |

No part is in MIGRATE, because none has been measured at the sizes that matter. New kernels for large meshes are not a migration of files here: the geometry in this repository is an exact oracle for small inputs, and stays one.

## Process boundaries

```text
product ── signed request, contracts/model-service v1 ──> model service (TypeScript)
                                                             │ admission, budgets, prompt, evidence
                    ┌────────────────────────────────────────┼──────────────────────────────┐
                    │ contracts/native-compute v1            │                              │ the runtime's own interface
                    ▼                                        ▼                              ▼
          Python: planner, ranker,             Rust: geometry, constraints,      llama.cpp, MLX, vLLM
          embeddings, image reading            search, GPU jobs
                    └──── proposal, measurement, evidence ───┘
product <── signed answer ── model service.   The product validates, a person previews, applies and undoes.
```

Processes never talk to each other. The control plane carries results from one to the next, so that every step is checked and recorded.

## Stages of a move

| Stage | Done when | Back |
| --- | --- | --- |
| 1. Baseline | The TypeScript behaviour is frozen as cases, with its speed and memory | Nothing changed |
| 2. Shadow | The native part gets the same input. Its answer is recorded and never used | Switch the shadow off |
| 3. Difference | Every difference is explained by an independent oracle. No unexplained one is left | As before |
| 4. Performance | The gain is measured with start, transfer and checks counted, on the hardware it is claimed for | As before |
| 5. Supervised use | A person approved this capability at this revision. The old path still works | One setting, back to the old path |
| 6. Removal | A separate reviewed change, after use without a return | Revert that change |

Priority comes from two questions: how wrong can the present answer be, and how slow is it at the needed size? Language is not a reason.

## Decisions that only the owner can make

| Decision | Options | Without it |
| --- | --- | --- |
| Which model customers use: product issue #1183 | A small own ranker; an open model that is adapted; a hosted model; rules without a model | Everything runs with fixtures and rules. No weights are fetched or trained |
| Where it runs: product issue #1184 | On a customer's machine; on hardware of our own; on rented GPUs; a mixture | Local processes on a development machine. Nothing is deployed or rented |

The first own ranker (#243) stays useful with every option, because it is also the baseline that a larger model has to beat. The protocol (#222) does not depend on the place.

## Tested against

| | |
| --- | --- |
| Model | `42bf2e533b61aeea62765c919a43f06a724b6461` |
| Product pin | `0c3769060f444938eb1e9a7a3e7d8a85b444665f` |
| Product main | `fc301ba131ee00d04d3dac59795a188d61896a15`, for comparison only (#214) |

```bash
node bin/run-tests.mjs tests/native/module-map.test.ts
```

## Limits

- The map says who is responsible. It does not show that a native part exists. The entries under `planned` are plans.
- The import check reads import lines with a pattern. It does not see a path that is put together at run time.
- The class of a part is a judgement. It changes in a pull request, with the measurement that is the reason.

## Rollback

Delete this file, the map, `scripts/module-map.ts` and its test. No program reads them at run time.
