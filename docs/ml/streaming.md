# Reading, measuring and comparing in bounded memory

Issue #338. Code: `data/stream.py`, `ranker/spool.py`, `ranker/model.py` (`Spread`), `ranker/loss.py`, `ranker/train.py`
in `ml/src/scenographist_ml/`. It changes how a run works and not what it computes. No ranker was trained.

## What grew before, and what bounds it now

| Before | Now |
| --- | --- |
| every scene and label of a split stayed in memory | one row at a time. Its features go to a temporary file without a name, and the scene is let go |
| all features were joined for mean and spread | running count, mean and squares in float64 |
| every validation batch was held | read again from the file each time |
| all pairs of a batch at once: lists x places x places | tiles of at most 16 MiB. One pair that doesn't fit is refused before anything is allocated |

A thread reads two batches ahead at most. What stays in memory for each list is 10 bytes, for where it is in the file.

## The same numbers

The old way is kept as the reference, in `ranker/bench.py` and as `pairwise_dense`. `tests/ranker/test_streaming.py`
compares them.

| | How close |
| --- | --- |
| rows, their order, batches, scores and losses | the same bits |
| mean and spread as float32 | the same bits on this data, and 1e-6 in general |
| the state after passes over 1, 10 and 100 times the data | the same digest as the old way |
| slope of the pair loss in tiles, against all pairs at once | at most 6e-11 apart at 256 places and 3e-10 at 64 |
| stopping in the middle and going on, against not stopping | the same bits, with optimizer and random state |

Covered too: lists without an allowed candidate, with one, with ties only, with grades far apart, and of different
length. A list without a pair adds nothing and counts nothing.

## What it costs

Batches of 32, 24 passes with gradients. Each cell ran in its own process with a limit of 6 GiB. The larger sets are
copies of the frozen rows, so they take time and teach nothing, and mean and spread stay the same.
Raw numbers: `docs/ml/evidence/ranker-streaming-2026-12-28.json`.

| Lists | Way | Highest memory | Above the start | Read | Mean and spread |
| --- | --- | --- | --- | --- | --- |
| 400 | old | 351 MB | 37 MB | 1.6 s | 0.80 s |
| 400 | stream | 335 MB | 21 MB | 3.1 s | 0.09 s |
| 4,000 | old | 516 MB | 202 MB | 17.1 s | 7.9 s |
| 4,000 | stream | 341 MB | 27 MB | 23.0 s | 0.11 s |
| 40,000 | old | 2,214 MB | 1,900 MB | 162.8 s | 87.8 s |
| 40,000 | stream | 408 MB | 94 MB | 245.7 s | 9.0 s |

- **Ten times the rows take 6 MB more, and a hundred times 73 MB more.** The ceiling for ten times is 32 MB. The old
  way needs 165 MB and 1,863 MB more.
- **Reading once is slower, by 34 % to 95 %**, because the features are made and written in the same go. Each
  epoch after that is faster, since no feature is made twice: in a separate measurement 13 steps over the 400 lists took
  0.04 s instead of 0.71 s.
- The index of 40,000 lists takes 476 KB of memory and their features 53 MB of disk.
- Tiles cost no time worth naming at 256 places: 11.0 ms against 12.4 ms for 32 lists.
- Other work ran on the same 4 processors. Take the times as rough. The memory is the count of the kernel for that process alone.

```bash
cd ml && uv run --locked sceno-ml bench-data configs/compact-set.v1.json --scales 1 10
```

It takes about 2 minutes. With `--scales 100` it takes 12 and 350 MB of disk.

## Stopping and withdrawing

The grant is asked before a file is opened, every 32 rows, before each batch and at each step. When it is gone, nothing
more is read and nothing is published. A run that was cancelled while it read ends like one that was cancelled later:
`state` says so, and there is no `best`. The temporary file has no name, so it is gone when the process ends, however it
ends.

Mean and spread see training lists only. Neither validation nor test rows can reach them: `fit_scale` gets its batches
from the training file, and no reader for the test split exists here.

## Going back

Revert the commits of this issue. Checkpoints have the same format and digests before and after, so either version opens
those of the other.
