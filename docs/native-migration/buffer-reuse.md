# Geometry that is sent once

Issue 326. A question about a mesh used to carry the whole mesh, each time. Copying, hashing and checking it took longer than the answer was worth. Now `sceno-native` can hold what it has checked, and a question names it by a handle.

Nothing uses this yet. It is a second way beside the present one, and it is switched on by an approval, not by this document.

## How it goes

`src/native/buffer-session.ts` is the only door.

```ts
const session = new BufferSession({ spec, programSha256, authorize });
const mesh = session.freeze(scope, 'mesh', tensors);   // a private copy, nothing is sent yet
await session.ask(mesh, 'mesh.topology');              // sends it once, then asks
await session.ask(mesh, 'mesh.solid');                 // only asks
await session.release(mesh);
```

| Held | Can be asked with version 2 of | A question brings |
|---|---|---|
| `mesh` | `mesh.solid`, `mesh.topology` | nothing |
| `boxes` | `boxes.ask` | sections 3 and 4 |
| `scene` | `scene.ask` | sections 10, 11 and 23, with its own texts |

Version 1 of each stays as it was. The frames, the contract `scenographist.native-compute/v1` and `worker.ts` did not change.

## What a handle is bound to

A handle is a SHA-256 over all of this and a number that the process draws when it starts. It opens nothing by itself: the process compares every line again for every question.

| Bound to | So this is refused |
|---|---|
| account and project | another project, also one of the same account |
| scene, revision, digest of the document | a question about another state of the scene |
| purpose | geometry sent for looking, used for an export |
| capabilities, named when it is sent | a question nobody announced |
| digest of the content | a handle for something else than the caller means |
| epoch of the rights | everything from before a change of rights |
| life of the process | every handle from before a restart |

Every misuse gets the same code and sentence, `BUFFER_NOT_HELD`. It does not say which line was wrong, or whether the thing exists.

**Rights are asked before and after.** `authorize` answers with the epoch or null. It is asked before a question, and again when the answer is there and nobody has seen it. A higher epoch ends everything of that project in the process, and a lower one never comes back. `withdraw` ends everything of a project also when the epoch stays the same: what is kept, what runs and what waits. If the process cannot be told, it is stopped.

**Nobody can change what was sent.** `freeze` copies. With `take: true` the memory changes hands instead, and the arrays of the caller are empty. A tensor that shares its memory with something else is copied all the same.

**If it does not work,** the present way answers: version 1, or the code in TypeScript. The session itself falls back to nothing. It sends a geometry once more when the process lost it, and refuses after that.

No path, file or shared memory is part of it. Bytes come over the one channel of the process, and a request with any field more than those above is refused. Shared memory was not tried: with a held mesh, nothing large is sent any more.

## Limits

| | Limit | When it is reached |
|---|---|---|
| Held in one process | 256 MiB and 64 things | what was used longest ago goes, and is sent again when it is asked about |
| Projects known to one process | 256 | the one used longest ago is forgotten with all it had |
| Kept by the session, to send again | 256 MiB, can be set | refused, `LIMIT_EXCEEDED` |
| Questions that wait | 8, can be set | refused, `BUSY` |
| Sending again for one question | once | refused, `BUFFER_NOT_HELD` |

The two 256 MiB add up: the session keeps its copy because the process may restart or throw things out. The bytes that are counted are those of the arrays, not of the allocator around them.

A question that is cancelled while its geometry is on the way leaves nothing behind.

## Measured

<!-- measured -->

## What is not solved

- **The first question gains nothing.** It has to send everything. The limits for one cold question in `benchmarks/native/manifest.v4.json` stand as they were, unmet where they were unmet. This changes none of them.
- One question runs at a time in one process.
- The epoch must come from whoever knows the rights. The session believes `authorize`.
- A project that was forgotten because 256 others came starts again with the epoch it is given. The session asks `authorize` each time, so an old epoch does not come from there.
- Nobody outside this session has reviewed it.

## To see it

```bash
(cd native && cargo build --release --locked --all-targets)
```
```bash
node bin/run-tests.mjs tests/native/buffer-session/session.test.ts tests/bench/native/buffer-reuse.test.ts
```
```bash
node bin/run.mjs scripts/native-buffer-bench.ts receipt.json
```

To undo it, revert the pull request. Nothing calls it, and version 1 of every operation is untouched.
