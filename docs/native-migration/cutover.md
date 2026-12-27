# From the present path to a native one

Nothing native answers a user today. `contracts/native-compute/stages.v1.json` says how far each operation may go, and both are in `shadow`. The product starts neither.

## The chain

1. The product sends a signed request to the model service (`contracts/model-service`, unchanged).
2. The gateway decides whether a model may run. At present that means fixtures only.
3. The proposal goes to a review before it is signed (`src/service/mesh-review.ts`). The review can stop a proposal with a code. It cannot change one.
4. The review asks its questions through `src/native/route.ts`, which picks the TypeScript or the native path.
5. The product verifies the signature, checks the proposal with its own code, shows a preview, and commits only after a person agrees.

The service has no way to write to a scene, an account or a bill. Without the `review` option it behaves as before.

## The stages

| Stage | Who answers | What else runs |
| --- | --- | --- |
| off | present path | nothing |
| shadow | present path | the native one, afterwards. Its answer is compared and thrown away |
| canary | the native path for a share of the projects, if both agree | the present path, each time |
| active | native path | the present path when the native one fails |

- `canary` and `active` need an approval: a person, a date, the digest of one program and the digest of the receipt they looked at. A new build of the program falls back to `shadow`.
- Each capability moves on its own. There is no switch for everything.
- One difference switches a capability off, and so do three failures in a row. It stays off until the service is started again, so look at the log first.
- An operation with a known fault cannot leave `shadow`, whatever the approval says.

## Where each operation stands

| Operation | Correct | Fast enough | Next |
| --- | --- | --- | --- |
| `mesh.topology` | Agrees with every counted case | No. For 10,000 faces it takes twice the time of the TypeScript baseline, and for 100,000 about the same. The limits were 1 and 3 times faster | Keep TypeScript. A faster version of the present reference helps more than a move |
| `mesh.solid` | No. It accepts some meshes that overlap themselves, and the TypeScript reference does too | Within its limit: about half a second for 100,000 faces | Repair both first. Session 02 has the example |
| planner and ranker in Python | Only a fixture exists | Not measured | Needs approved weights and the runtime of the pull requests about admission and supervision |
| GPU kernels | Tested on a software renderer only | Not measured | Needs a machine with a GPU |

The baseline answers fewer questions than the Rust kernel: it does not count vertices at equal positions or faces with three corners in line. So the kernel does more work in its time. The receipts are in `benchmarks/native/receipts`.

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
