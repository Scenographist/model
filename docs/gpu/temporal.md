# Show time, cues and signals (#241)

`native/crates/sceno-temporal` does the arithmetic of a show in whole numbers and measures signals. Its rules for time are the product's (`shared/playback/ticks.ts`).

It compares times and levels in data. It says nothing about when a loudspeaker or a lamp responds, or how loud a room is.

| Part | What it does |
| --- | --- |
| `clock` | frames and samples to ticks of 1/705,600,000 s and back; a source's own clock to show time, within its calibration only |
| `cues` | one order for cues on the same tick (`order`, then id); overlaps on one target; which cues start in a window |
| `signal` | peak and mean level, gain, offset between two signals, drift between two clocks |
| `scientific/audio.py` | the reference for level, offset and drift, with NumPy and SciPy |

Every rounding is named by the caller: floor, ceil, nearest, or `Exact`, which refuses to round. Time is always counted from zero and never by adding rounded steps.

## Evidence

```bash
cd native/crates/sceno-temporal && cargo test --release
cd ml && pytest tests/scientific
```

| Check | Expected value comes from | Result |
| --- | --- | --- |
| 351 conversions at nine rates, NTSC and the last tick included | the product at `fc301ba1`; the file is the same at the pin | equal, refusals too |
| 184 conversions at eight rates | exact fractions in Python | equal |
| 30000/1001 frames over a day | arithmetic: frame 30,000·k is at 1001·k s | exact |
| 20,000 cues over ten hours, in windows of three sizes | the sorted list | each fires once, in order |
| Overlaps of 400 cues | a comparison of every pair | equal |
| Offset of noise with gain and other noise added | the offset that was put in, and SciPy | equal |
| Drift of 0, 35, −120 and 1000 ppm with jitter | what was put in, and an orthogonal solver | 10⁻⁷ ppm from the solver |
| Levels | formulas for sine and square, and NumPy | equal to 10⁻⁹ dB |

All signals are noise and clicks made for the test. No recording is used.

Refused: rates outside 1 to 1,000,000, ticks past the product's limit, a cue listed twice, readings that do not rise, silence, samples that are not finite, and a search that is cancelled.

Twelve faults were put into the code one at a time. The tests found eleven. The twelfth, loud negative samples not counted as too loud, was missed, and now has a test.

## Time

26 December 2026, 4 threads of an Intel Xeon at 2.10 GHz, median of 7 (SciPy: of 5), from call to result. Two runs differed by up to a factor of two.

| Work | Here | Compared with |
| --- | ---: | ---: |
| A million frames to ticks, 30000/1001 | 2.1 to 4.3 ms | 77 ms, product, one call each |
| A million frames to ticks, 11/3 | 5.9 to 10.2 ms | 95 ms, product, one call each |
| Offset within ±50 ms of two signals of 30 s | 980 to 1,210 ms | **277 ms, SciPy** |

**For long signals SciPy is faster.** It uses a Fourier transform, and this crate compares every offset. Use the crate for short signals, or where a caller has to cancel or have the same result with any number of threads. No GPU was used, and nothing here needs one yet.

To take this back, delete the crate, `gpu/temporal`, `scientific/audio.py` and its three test files.
