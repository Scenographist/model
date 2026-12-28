# Training data that stays on the disk

Issue [338](https://github.com/Scenographist/model/issues/338). Training used to keep both splits in memory and build all batches of an epoch before its first step. The pair loss made a table of all pairs of a whole batch. Now memory follows the size of a batch and not of the data set.

## How it works

- **Reading.** `open_split` goes through a split once and checks every row against the digests of the manifest, as before. It keeps where each row is and the SHA-256 of its bytes: 105 bytes for a row. A batch is read when its step comes. A row that changed since is refused with `DATASET_CHANGED`.
- **Files.** A split is one file or numbered ones (`samples-train.00000.jsonl`), at most 64 MB each. `write_dataset(..., rows_per_file=n)` writes them. The manifest names samples and no files, so its format and the digests of existing data sets stay as they are.
- **Scale of the features.** A running mean and spread in float64, over training rows that aren't masked. Validation rows never enter it, and the test split can't be opened for training.
- **Order.** From the seed and the number of the epoch, as before.
- **Pair loss.** Up to 64 MiB for the table of pairs, the code is the old one. Above that, loss and gradient are worked out in parts. The largest batch that a recipe allows today needs 20 MiB, so no existing trajectory changes. More than 2³² comparisons are refused before memory is taken.
- **Permission and cancelling.** Both are asked before the manifest, before every 32nd row of the first pass, before each batch, and where they were asked before. A run that is cancelled while it reads leaves the record `running, cancelled` and no weights. A withdrawn permission stops it with a refusal.
- **Reading ahead.** `stream.ahead` can read a bounded number of batches in a thread. It is off, see below.

## Measured

```bash
cd ml && uv run --locked python -m tests.ranker.bench_streaming --check
```

Synthetic lists, batches of 32, `compact-set/1`, 4 processors, no GPU, 28 December 2026 ([record](evidence/ranker-streaming-2026-12-28.json)). Each cell is a new process. It reads, fits the scale, computes every gradient of one epoch, validates and writes a checkpoint. There is no optimizer step, so nothing was trained.

| Training lists | Peak before | Peak now | One epoch before | One epoch now | Index |
| --- | --- | --- | --- | --- | --- |
| 100 | 365 MB | 365 MB | 0.18 s | 0.28 s | 13 KB |
| 1,000 | 382 MB | 365 MB | 1.8 s | 2.8 s | 126 KB |
| 10,000 | 551 MB | 367 MB | 17.1 s | 24.5 s | 1.3 MB |

The ceiling was set before the first run: ten times the rows may add 32 MB. They add 0.1 MB and 1.3 MB. About 255 MB of every number is Python and PyTorch, and another 75 MB belongs to writing the checkpoint.

**The price is time.** An epoch takes about 40% longer at 10,000 lists, because rows are read and their features worked out again. Validation goes from 0.04 s to 5 s for each epoch, because its batches used to stay in memory. Looking through the files is faster than before (23 s instead of 35 s).

**Reading ahead doesn't pay on a CPU.** With two batches ahead, an epoch took 28.2 s instead of 24.5 s and twice the processor time, because the features are worked out in Python. So it is off. It can help when the step runs on a GPU, which was not measured.

One loss with its gradient, 32 lists:

| Candidates in a list | Table of all pairs | Memory added, whole | Memory added, in parts |
| --- | --- | --- | --- |
| 512 | 160 MB | 128 MB | 70 MB |
| 2,048 | 2,560 MB | 2,169 MB | 84 MB |

## Limits

- The set of names of a split and the manifest are in memory during the first pass, and the manifest has to fit into 64 MB. That is about 150,000 samples.
- `read_split` still gives a whole split, for evaluation.
- The loss in parts has no second derivative.
- The benchmark repeats a few rooms under new names. It measures memory and time, not learning.
- No run on CUDA or MPS.

## Going back

Revert the commits of this issue. The files of data sets and checkpoints keep their format. Data that was written as numbered files has to be written again as one file.
