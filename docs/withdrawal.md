# Withdrawal of a source

When somebody withdraws a source, nothing that rests on it may be returned any more. `src/research/lineage.ts` keeps the record that makes this possible (#293). It is off until an operator connects it. No real source has been approved with it.

## What is recorded

`Lineage` links each step to the steps before it:

    source -> projection, chunk -> vector -> search -> result -> context -> proposal -> receipt -> memory

A step holds its stage, ID, project, purpose and epoch, and for every source behind it the digest, revision and the ID of the permission. It never holds a text, a path, a name or a score. The project and the digests are still private: the journal belongs in private storage, and `open` refuses a path that Git could pick up.

## The contract

- **Ask before every release.** `live` and `release` ask the authority again about every source. No answer, an unknown step or a missing link means no. An authority that can't be read stops the output for that time and ends nothing.
- **A withdrawal counts at once.** It is on the disk before `withdraw` returns, and `live` says no from then on, however long the workers take to forget. `evicted` resolves when they have. A worker that is stuck fails after 10 seconds and holds up no other.
- **News may come before the authority knows.** It still ends the permission that the authority gives, unless an older one is known that the news may be about.
- **A step never loses a source** by being noted again. The ID of a step has to cover its content.
- **An epoch never goes back.** The highest one is in the journal, and a lower one is refused.
- **If a withdrawal can't be written down**, `withdraw` throws, nothing more is released, and the workers are told as long as the process runs. Give the news again after opening the journal anew.
- **Lost news does no harm.** `live` finds a withdrawal that nobody reported, and writes it down.
- **A permission is one decision.** The same bytes under a new decision have a new ID. Old steps stay ended, and the ID of an ended proposal, receipt or note is never accepted again. Everything has to be made and approved anew. Late news about the old decision also ends what was made since. This costs work, never safety.
- **A new epoch** ends every step except memory, whose sources are asked for by themselves.
- **After a restart** `settle` tells the workers again about every withdrawal that they may have missed. They may hear it twice.
- **A damaged journal** is refused as a whole. Half a last line from a crash is dropped after checking the last complete line against the checkpoint when configured.
- **One opener at a time.** A lock file holds the process ID, and one left by a crash is taken over.

The memory reader takes `Lineage.live` as its option `origin`. With it, a note whose origin nobody recorded isn't recalled.

## Restoration

For a new durable journal, pass `checkpoint` to `Lineage.open` as a private file outside the journal's backup directory. Retain the checkpoint independently with current operator authority. Each durable withdrawal commits its journal line before advancing the checkpoint. Reopening must find that chain head. During compaction the checkpoint accepts either complete version until the replacement is durable. A missing checkpoint for an existing journal and a restored journal that predates the checkpoint both refuse opening. To bring an existing uncheckpointed journal under this protection, verify its withdrawal history with the current authority before establishing a new checkpointed journal.

## An example

`explain` says why something ended. It numbers the sources and names none:

```json
{ "stage": "memory", "state": "withdrawn",
  "because": ["source 1 of 2, right to cite"], "through": ["receipt"] }
```

## The tests

Unit tests with invented steps: `tests/research/lineage.test.ts`, `tests/memory/memory.test.ts`. The whole chain runs the compiled `sceno-index` and `sceno-retrieval`, one real embedding worker for each project over the channel of #222 ([how](ml/embedding-worker.md)), and a Python worker for the order of the hits and the planner. The encoder counts words and the planner is a script, so it shows what is released and nothing about quality.

```bash
(cd native && cargo build --release --locked -p sceno-index -p sceno-retrieval)
```

```bash
SCENO_ML_PYTHON=ml/.venv/bin/python SCENO_PRODUCT_PATH=/path/to/product SCENO_PRODUCT_MODULES=/path/to/product node bin/run.mjs scripts/withdrawal-chain.ts
```

It fails if a program is missing or any case fails, is cancelled, or skips.
It runs both interruption seeds in clean directories. Whole-chain, product and
restart checks run in turn so their child processes have the full test deadline.

`contracts/research/withdrawal-cases.v1.json` names twelve moments and four ways, so 48 cases. Among them are the time while vectors are made, while hits are put in order, and between the choice of a specialist and the question to the tool. The file also says at which step, and with which refusal, each run has to stop: the first check after the withdrawal. In each, two projects hold the same bytes, and one of two files is withdrawn in one project. Then:

- the request that was under way is refused, and nothing leaves after the withdrawal;
- every step that rested on the file has ended, and every other one stands;
- after a restart of all programs the journal alone knows this, even with an authority that says yes again;
- the workers were told of every projection and search that held the file, and the processes that held its vectors are gone;
- a specialist that was chosen because of the file isn't chosen any more: the route goes to a person, for missing evidence;
- a new request gives exactly what a project gives that never had the file: texts, places, scores, counts, receipts and notes;
- the other project loses nothing.

Three things the cases don't show. The router doesn't know the lineage: the test gives it only the evidence that is still live, and a service has to do the same. In the restart cases the programs are killed, which alone would stop the request. And a new request doesn't read a withdrawn file again, which here the test decides and not the product.

A second reviewer, a language model, broke the code on purpose, and the first version of these tests still passed. With the same three faults put in again, 26, 27 and 9 tests fail now: steps that always count as live, workers that are never told, and a journal that forgets its withdrawals.

With the real embedding channel three more faults were tried. A withdrawal that leaves the embedding process running fails 33 of 40 tests, no check after the hits were put in order fails 9, and no check after the routing fails 6. Two others were not noticed, because a later check catches the same: either check of the rights inside `EmbedProcess` alone. The unit tests of that class cover them.

Measured on 28 December 2026 on a shared machine with 4 cores, lowest and highest of four runs:

| | 10 records | 1,000 records |
| --- | --- | --- |
| Steps that ended | 24 | 159 |
| Refused after | 0.7 to 0.8 ms | 0.7 to 0.8 ms |
| Workers had forgotten after | 18 to 20 ms | 19 to 20 ms |
| One check, middle | 0.04 ms | 0.3 ms |
| One check, 95% | 0.07 to 0.08 ms | 0.4 ms |
| Journal | 27 KB | 1.5 MB |
| Journal read again after | 0.6 to 0.8 ms | 9 to 10 ms |
| Most memory, control process | 205 to 234 MB | 213 to 235 MB |
| Most memory, Python without the embedding worker | 222 MB | 222 to 223 MB |

The memory is that of the whole processes, with the test runner. Forgetting takes longer than before (3 to 13 ms), because the embedding process is ended and not only told. While other work filled the machine it took 36 to 47 ms, and the refusal 1.3 to 2.3 ms.

## Limits

- The chain is put together in the tests. No service does it yet: #222 brings the transport, #219 an approved encoder.
- What has already left the system can't be called back. The record can say which results those were.
- An uncheckpointed restore depends on the current authority. Checkpointed restoration depends on retaining the checkpoint outside the restored snapshot.
- `compact` removes ended steps before a decision once the workers have forgotten them. Steps of an older epoch go one round later. Ended proposals, receipts and notes stay for ever, as digests.
- A journal takes 200,000 steps and 256 MB. The last 64 MB are kept for withdrawals. Then `record` refuses, and what stands stays usable.
- Somebody who takes a withdrawal back without a new date of decision gives the old decision again. If nobody asked in between, this can't be seen.
- If news about a second withdrawal comes before the authority knows, it looks like late news about the first. What was made has ended, but new steps are possible until the authority says no.

## Turn it off

Revert code only with the current authority and both journal and checkpoint retained. Keep research release disabled if either durable record cannot be verified.
