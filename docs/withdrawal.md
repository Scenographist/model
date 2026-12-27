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
- **A damaged journal** is refused as a whole. Half a last line, from a crash, is dropped: nobody was told that it counted. The check has no key, so whoever may write the file can still cut whole lines off its end.
- **One opener at a time.** A lock file holds the process ID, and one left by a crash is taken over.

The memory reader takes `Lineage.live` as its option `origin`. With it, a note whose origin nobody recorded isn't recalled.

## An example

`explain` says why something ended. It numbers the sources and names none:

```json
{ "stage": "memory", "state": "withdrawn",
  "because": ["source 1 of 2, right to cite"], "through": ["receipt"] }
```

## The tests

Unit tests with invented steps: `tests/research/lineage.test.ts`, `tests/memory/memory.test.ts`. The whole chain runs the compiled `sceno-index` and `sceno-retrieval` and the Python worker. The encoder counts words and the planner is a script, so it shows what is released and nothing about quality.

```bash
(cd native && cargo build --release --locked -p sceno-index -p sceno-retrieval)
```

```bash
SCENO_ML_PYTHON=ml/.venv/bin/python SCENO_PRODUCT_PATH=/path/to/product SCENO_PRODUCT_MODULES=/path/to/product node bin/run.mjs scripts/withdrawal-chain.ts
```

It takes about a minute and fails if a program is missing. It runs everything twice in clean directories, with two seeds that choose where a withdrawal is interrupted.

`contracts/research/withdrawal-cases.v1.json` names nine moments and four ways, so 36 cases. In each, two projects hold the same bytes, and one of two files is withdrawn in one project. Then:

- the request that was under way is refused, and nothing leaves after the withdrawal;
- every step that rested on the file has ended, and every other one stands;
- after a restart of all programs the journal alone knows this, even with an authority that says yes again;
- the workers were told of every projection and search that held the file, and the Python worker has let go;
- a new request gives exactly what a project gives that never had the file: texts, places, scores, counts, receipts and notes;
- the other project loses nothing.

Two things the cases don't show. In the restart cases the programs are killed, which alone would stop the request. And a new request doesn't read a withdrawn file again, which here the test decides and not the product.

A second reviewer, a language model, broke the code on purpose, and the first version of these tests still passed. With the same three faults put in again, 26, 27 and 9 tests fail now: steps that always count as live, workers that are never told, and a journal that forgets its withdrawals.

Measured on 27 December 2026 on a shared machine with 4 cores, lowest and highest of four runs before the last repairs. Two runs after them gave the same picture, with 4 to 11 ms until the workers had forgotten. The highest came while other work filled the machine:

| | 10 records | 1,000 records |
| --- | --- | --- |
| Steps that ended | 23 | 158 |
| Refused after | 1.0 ms | 0.7 to 10 ms |
| Workers had forgotten after | 2.4 to 3.6 ms | 2.9 to 13 ms |
| One check, middle | 0.04 ms | 0.36 to 0.52 ms |
| One check, 95% | 0.09 to 0.13 ms | 0.57 to 1.1 ms |
| Journal | 25 KB | 1.5 MB |
| Journal read again after | 0.8 to 2.6 ms | 12 to 13 ms |
| Most memory, control process | 232 to 235 MB | 232 to 252 MB |
| Most memory, Python | 222 to 223 MB | 227 to 228 MB |

The memory is that of the whole processes, with the test runner.

## Limits

- The chain is put together in the tests. No service does it yet: #222 brings the transport, #219 an approved encoder.
- What has already left the system can't be called back. The record can say which results those were.
- An older copy of it doesn't know later withdrawals, but `live` asks the authority, so nothing returns unless the authority is wrong too.
- `compact` removes ended steps before a decision once the workers have forgotten them. Steps of an older epoch go one round later. Ended proposals, receipts and notes stay for ever, as digests.
- A journal takes 200,000 steps and 256 MB. The last 64 MB are kept for withdrawals. Then `record` refuses, and what stands stays usable.
- Somebody who takes a withdrawal back without a new date of decision gives the old decision again. If nobody asked in between, this can't be seen.
- If news about a second withdrawal comes before the authority knows, it looks like late news about the first. What was made has ended, but new steps are possible until the authority says no.

## Turn it off

Leave out `origin` in the memory reader and make no `Lineage`. Each part then checks its own rights as before, without the link between them. To roll back, revert the commit and delete the journal.
