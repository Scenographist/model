# Withdrawal of a source

When somebody withdraws a source, nothing that rests on it may be returned any more. `src/research/lineage.ts` keeps the record that makes this possible (#293). It is off until an operator connects it. No real source has been approved with it.

## What is recorded

`Lineage` links each step to the steps before it:

    source -> projection, chunk -> vector -> search -> result -> context -> proposal -> receipt -> memory

A step holds its stage, ID, project, purpose and epoch, and for every source behind it the digest, revision and the ID of the permission. It never holds a text, a path, a name or a score. The project and the digests are still private: the journal belongs in private storage, and `open` refuses a path that Git could pick up.

## The contract

- **Ask before every release.** `live` and `release` ask the authority again about every source. No answer, an unknown step or a missing link means no.
- **A withdrawal counts at once.** It is on the disk before `withdraw` returns, and `live` says no from then on, however long the workers take to forget. `evicted` resolves when they have.
- **Lost news does no harm.** `live` finds a withdrawal that nobody reported, and writes it down.
- **A permission is one decision.** The same bytes under a new decision have a new ID. Old steps stay ended, and the ID of an ended proposal, receipt or note is never accepted again. Everything has to be made and approved anew. Late news about the old decision also ends what was made since. This costs work, never safety.
- **A new epoch** ends every step except memory, whose sources are asked for by themselves.
- **After a restart** `settle` tells the workers again about every withdrawal that they may have missed. They may hear it twice.
- **An altered journal** is refused as a whole. Half a last line, from a crash, is dropped: nobody was told that it counted.

The memory reader takes `Lineage.live` as its option `origin`. With it, a note whose origin nobody recorded isn't recalled.

## An example

`explain` says why something ended, without naming the source:

```json
{ "stage": "memory", "state": "withdrawn",
  "because": ["source 2d711642, revision 6b86b273, right to cite"], "through": ["receipt"] }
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

- the request that was under way is refused;
- every step that rested on the file stays ended, also after a restart of all programs;
- a new request gives exactly what a project gives that never had the file: texts, places, scores, counts, receipts and notes;
- the other project loses nothing.

Measured on 27 December 2026 on a shared machine with 4 cores, lowest and highest of four runs. The highest came while other work filled the machine:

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
- One process writes a journal. An older copy of it doesn't know later withdrawals, but `live` asks the authority, so nothing returns unless the authority is wrong too.
- `compact` removes ended steps before a decision once the workers have forgotten them. Ended proposals, receipts and notes stay for ever, as digests.
- A journal takes 200,000 steps and 256 MB. Then `record` refuses, and nothing new is released.

## Turn it off

Leave out `origin` in the memory reader and make no `Lineage`. Each part then checks its own rights as before, without the link between them. To roll back, revert the commit and delete the journal.
