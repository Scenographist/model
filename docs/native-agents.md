# Native tools for the engineering agents (#245)

The agents of `src/orchestration` can ask native programs before they plan a change. This is for engineering in this repository. It is not the scene planner of #246, and no customer's scene reaches it.

**No model has run.** Planner and repairer are scripts in the tests. The programs, the sandbox, the desk and the memory are the real ones, on a synthetic repository.

```
issue → route → code evidence, memory, research
              → desk → native program → receipt
              → plan that cites them → patch → sandbox → a person → note → review and admission → memory
```

## Tools

The list in `native-tools.ts` is closed. An agent names a tool and gives typed input. It can't bring a program, a path to one, or arguments.

| Tool | Program | Who may ask | Shows |
| --- | --- | --- | --- |
| `code.references` | `sceno-index` (#228) | everyone | where a name is declared, and lines that mention it; never complete |
| `code.search` | `sceno-retrieval` (#240) | everyone | places to read first; it has not met its own rule, so it proves nothing |
| `python.source-check` | `source_check.py`, CPython's `ast` | Python ML, security | that a file parses, and lines with an unsafe load, a download, remote code, a text that is run, or the shared random state of Python and NumPy |
| `mesh.solid` | `sceno-native` (#221) | geometry, CAD, native integration | whether one mesh closes a volume, and how large it is |
| `scene.ask` | `sceno-native` (#224) | geometry, scene, CAD, rendering, audio | facts about one revision of one fixture scene, with witnesses |

These are in the list and refuse with `tool-not-available`:

| Tool | Why |
| --- | --- |
| `gpu.ray-boxes` (#237) | needs a graphics card, and none is admitted |
| `render.still` (#239) | needs Blender, which is not installed or approved here |
| `simulation.run` (#238), `temporal.check` (#241) | libraries without a program to call |
| `model.embed` (#229) | no trained encoder is admitted |

`gaps` turns such refusals into candidates of kind `missing-tool`. The queue of [research gaps](research-gaps.md) takes them once somebody else has confirmed them.

## What a call has to pass

1. Nobody has stopped the work, and the tool is in the list, open to this specialist and available.
2. The input has exactly the fields of the tool.
3. `Supervisor.use` grants it: lease, role, plan, paths and budget. A plan without `search_repo` can't search.
4. The program answers in time, with exactly the fields of the tool, within a size limit. While it runs, the stop and the lease are looked at four times a second, and a caller or lease that ends takes the program with it.
5. Afterwards the stop, the lease, the rights and every source still hold.

An index or a search that was opened for another project, commit or agent can't be connected, and a result that names another commit is refused. The Python interpreter is hashed again before every start. It is started by its path, so somebody who can replace it between the two still could.

`code.references` says when it lists only the first places (`moreReferences`) or declarations (`moreSymbols`), and when a later migration removes or renames one.

The receipt binds tool, digest of the program, project, commit, agent, specialist, digests of input and output, the sources it rests on, and whether the program was `native` or `simulated`.

## In a run

- A result is one more piece of evidence that a plan may cite. Code found at the commit stays necessary.
- The run is given names of receipts and reads the results from the desk, so nobody can change one on the way. A receipt from another desk, commit or specialist ends the run.
- If a result that the planner saw is withdrawn while the patch is tested, the patch is not handed out, even if it works.
- A simulated result is shown as one. It counts as no measurement, and `memoryDraft` refuses a note if the planner saw it, cited or not.
- None of these tools measures a running system, so none counts as the `receipt` that a change for the graphics card needs.
- The note names each program with its digest. It stays unusable until a third person has reviewed it and it is admitted.

## Two new specialists

`python-ml` and `native-integration`. Both only read: no function of the team may write there, and adding one is the owner's decision. Crates belong to the field they serve, for instance `native/crates/sceno-geometry/` to `computational-geometry`, which may propose patches.

How well words lead to a field is measured in [roles.md](roles.md#routing). The rule stands: name the paths.

## Compared with a run without native tools

The same issue, once with and once without: both end with the same verified patch. With them the plan could cite the Rust function that already does it right, for one more call. One synthetic issue shows that it works. It doesn't show that agents get better.

## Limits

- The kernel speaks its provisional frames until #222 replaces them, so the caller brings the transport.
- The programs run as separate processes without environment or arguments of the agent. They are not confined by the sandbox of #219 yet.
- An interrupted run throws its receipts away. A desk remembers only what it gave out in its own process.
- The index and the search are shared processes. A cancelled question to them is no longer waited for, and it still ends in its own time.
- A receipt outlives the lease it was made under until the epoch of rights rises. Whoever revokes an agent has to raise it.
- `python.source-check` follows imports and not names made at run time. It doesn't look at PyTorch's random state. A file without findings can still be unsafe.

## Run

```bash
cargo build --release --manifest-path native/Cargo.toml
```

```bash
node bin/run-tests.mjs tests/orchestration/native-tools.test.ts tests/orchestration/native-workflow.test.ts tests/orchestration/specialists.test.ts
```

```bash
cd ml && uv run --locked pytest tests/engineering
```

The first two need `SCENO_PRODUCT_PATH`, a clone that holds the pinned commit. `SCENO_PYTHON` names another CPython than `/usr/bin/python3`.

## Roll back

Leave out `checks` in the ports of a run, and the workflow is the one from before. Reverting the commit also removes the two specialists. Nothing is stored.

A native answer is reusable only while its desk still holds the lease and the
same grant epoch. A changed epoch, stop, revoked source, or cancelled lease
withholds the answer. A desk that observes an epoch advance rejects an older
generation even if the current authority provider later reports it. Receipt
revalidation does not spend another tool call.

The supported product pin exposes route-decision/v2. The inspected product
candidate exposes route-decision/v3 and has a separate fixture agent-session
entry point. A separate reviewed product-pin change and version-bound
admission evidence are needed before the model can consume that candidate.
Reproduce native desk tests and the synthetic workflow with the supported
pin and locally built Rust programs using the commands above.
