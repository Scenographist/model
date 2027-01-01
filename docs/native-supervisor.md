# The runtime supervisor

`src/runtime/supervisor/` starts a model runtime as a process of its own, confines it, watches it and ends it. It is real: the tests start real processes. The only program it runs today is a worker with no model, because [admission](native-admission.md) refuses every real one. Issue: #225.

```sh
npm run --silent cli -- native --offline            # what this machine has
npm run --silent cli -- native --offline --fixture  # start, ask and end the no-weight worker
```

## Order of a start

1. Permission: the signed grant, the kill switch, the epoch, the budgets and the memory.
2. No process is in quarantine, none has this name, and this launch did not crash three times.
3. The program, its extra files and its folders have the digests in the grant. So do the arguments, environment, devices and limits.
4. **The sandbox is proven.** A probe starts under exactly the same rules and looks around. Any bad finding refuses the start.
5. The model files are opened and hashed. They are given to the sandbox as open descriptors.
6. Permission again. The process starts, and the socket and the runtime itself must report ready in time.
7. The program, its extra files and its folders must not have been written to since step 3.
8. The runtime's identity must match the profile, field for field. Only then can a prompt be sent.

A test authority can start only Node or the system's Python, with small scripts of this repository, no folder and no device. For a real grant the machine is read here and compared with the grant.

Each request must have been taken from the budget by the gateway. Memory is judged once, before the load.

There is no other runtime to fall back to, no download and no remote address. An endpoint of a supervised runtime is `owned:<name>`; the real socket is in a new private folder each time.

## What the process can reach

| | Linux: Bubblewrap | macOS: Seatbelt |
| --- | --- | --- |
| State | Tested on Linux x86-64 | **Written, never run on a Mac** |
| Network | None: its own empty network namespace | Rule: denied |
| Files | `/usr`, the approved program and model, read-only | Rule: system libraries, the approved files |
| Writes | 64 MiB in `/tmp`, 64 MiB in its socket folder | Rule: its socket folder |
| Other processes | Not visible | Visible by number only |
| Environment | Five fixed values and what the launch names | The same |
| Credentials | Refused by name in a launch, and never inherited | The same |
| GPU | Only the device files that the launch names | Metal |

On both systems the probe decides. If the macOS rules turn out to be wrong, a start is refused with `ISOLATION_UNAVAILABLE`; it does not run with less protection.

## Why a start or an answer failed

The caller gets one code, and these four cases never share one:

| Case | Code |
| --- | --- |
| The runtime is not there, is busy, crashed or is in quarantine | `RUNTIME_UNAVAILABLE`, `RUNTIME_UNREACHABLE` |
| A file, a launch or a model is not the approved one | `ARTIFACT_REFUSED`, `IDENTITY_MISMATCH` |
| Time ran out | `START_TIMEOUT` for a start, `WALL_BUDGET_EXCEEDED` for an answer |
| It was not allowed, or no longer is | `NOT_AUTHORIZED` and the codes of the grant |

## Limits and ends

Every 100 ms the supervisor adds up the memory and threads of the process and all its descendants. It ends the process for too much memory, too many threads, too many files in its socket folder, too long a life, when it can no longer be read, or when its permission is gone. A process can go over a limit between two looks. For CPU runtimes `strictMemory` also sets a kernel limit on private memory.

The no-weight memory-pressure fixture holds one 160 MiB resident allocation under a 128 MiB test launch limit. The test verifies an actual RSS reading above the limit, an `OUT_OF_MEMORY` refusal, and release of the process. The fixture keeps its existing request deadline.

On Linux the supervisor builds the parent links from `/proc/*/stat` in one pass. It reads memory and thread counts from `/proc/*/status` only for the owned tree and checks those parent links again before accepting the sample. A fresh scan still runs at every check, including when unrelated processes have finished but their parent has yet to reap them.

An end is a kill of the whole group, then a search for anything left. `released` is true only when nothing is and every process of the sandbox has given its memory back, which can take seconds for a large model. Otherwise the process is **quarantined** and this supervisor starts nothing more. That also holds for the short probe. If this program itself is killed, the kernel and a separate watcher end the runtime and remove its folder.

A restart is always a new, explicit load with every check from the start. Nothing restarts by itself.

## Permission is asked all the time

The same watch asks for the whole permission again: the signature, the owner's approval, the epoch, the time and the kill switch. When any is gone the process is ended, also in the middle of an answer or while it does nothing, and the caller gets `NOT_AUTHORIZED` and no text. Only a spent request budget ends nothing, because the last request was paid for.

## Streaming and cancelling

The answer arrives as server-sent events and is passed on event by event. A slow reader slows the runtime down. To cancel, the connection is closed, and the next request waits until the runtime says that it is idle. A runtime that ignores this is killed when time runs out.

## Receipts

Each step leaves a `sceno.model.supervisor-receipt/v1`: the step, digests, codes, peak memory, time and the size of the log. It never holds a path, a prompt, an answer or the log itself, because a runtime may print prompts.

## What is proven with real processes

All in `tests/runtime/supervisor/process.test.ts`, on Linux, with the worker that has no model.

| Requirement | Test |
| --- | --- |
| Confinement, no network, no secret in the environment | sees no network, no host file, no other process and no secret |
| Refused when one protection is missing | does not start when one part of the sandbox is taken away |
| Only the approved, unchanged program and files | a runtime file that is written to after it was checked is refused; artifacts are opened first and passed as descriptors (`tests/admission/artifacts.test.ts`) |
| Identity before the first prompt | does not become ready when it serves another model |
| Deadline and cancellation | stall, deaf; a caller can cancel, and the process can then answer again |
| Memory, threads, files, life | oom; too much memory before it is ready; too many threads; fills its socket folder; its time is over |
| The whole tree ends | counts a process at any depth; a killed owner leaves no process and no folder behind |
| Crashes and quarantine | after three crashes a person has to allow the next start; a process that is not seen to end is quarantined |
| Permission taken back during an answer | an answer that is being written ends when... (four ways) |
| No code from a model | the file types and settings that hold code are refused before a start: `tests/admission/artifacts.test.ts`, and each runtime's own tests |

On macOS none of these ran.

## Limits of this work

- There is no control group, so memory is watched and not capped for GPU runtimes. GPU memory is not watched here; each runtime gets its own limit.
- There is no system call filter.
- Folders of a runtime cannot be under `/home` or `/root`, because the sandbox must hide those.
- A file of a runtime folder that is changed after the start is not noticed. Whoever can write there has to be trusted, so install it as another user.
- `/usr` of this machine is visible, read-only.
- The worker protocol `sceno.model.worker/v1` is internal. #222 defines the shared protocol; this one should move to it.

## Reproduce

```sh
node bin/run-tests.mjs tests/runtime/supervisor/*.test.ts
```

Without Bubblewrap the tests with real processes are skipped, and `contracts/testing/skips.v1.json` says so. The product workflow installs it.

## Undo

Revert the commit. Nothing starts by itself, and nothing is left on disk after a process ends.
