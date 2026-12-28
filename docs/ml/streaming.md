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
| the batches of 24 passes, and the random weights with mean and spread, at 1, 10 and 100 times the data | the same digest as the old way |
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
| 400 | old | 352 MB | 37 MB | 1.7 s | 0.68 s |
| 400 | stream | 336 MB | 22 MB | 2.5 s | 0.05 s |
| 4,000 | old | 517 MB | 203 MB | 17.2 s | 8.7 s |
| 4,000 | stream | 342 MB | 28 MB | 26.2 s | 1.1 s |
| 40,000 | old | 2,217 MB | 1,902 MB | 181.7 s | 104.7 s |
| 40,000 | stream | 409 MB | 94 MB | 272.7 s | 0.80 s |

- **Ten times the rows take 6 MB more, and a hundred times 73 MB more.** The ceiling for ten times is 32 MB. The old
  way needs 165 MB and 1,865 MB more.
- **Reading once is slower, by about 50 %**, because the features are made and written in the same go. After
  that no feature is made twice, which is why mean and spread take a second instead of minutes.
- **The time of the 24 passes shows nothing.** It jumped between 0.07 and 5.7 s, the network does the same work in both ways,
  and the old way worked its features out in the same stage. The file with the numbers has the raw values.
- The index of 40,000 lists takes 476 KB of memory and their features 53 MB of disk.
- Tiles cost no time worth naming at 256 places: 13.2 ms against 13.5 ms for 32 lists.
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
