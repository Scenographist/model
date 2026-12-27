# Show time, cues and signals (#241)

`native/crates/sceno-temporal` does the arithmetic of a show in whole numbers and measures signals. Its rules for frames are the product's (`shared/playback/ticks.ts`), except that it also takes rates above 1,000 per second, which the product refuses, because it counts samples too.

It compares times and levels in data. It says nothing about when a loudspeaker or a lamp responds, or how loud a room is.

| Part | What it does |
| --- | --- |
| `clock` | frames and samples to ticks of 1/705,600,000 s and back; a source's own clock to show time, within its calibration only |
| `clock`, second clock | 48,000 ticks per second, 14,700 of the first clock each. Up is always exact. Down is exact or refused, unless the caller names a rounding |
| `clock::Tempo` | musical pulses to ticks and back, under tempos as a MIDI file holds them. The time of a tempo change is kept as a fraction, so only the answer is rounded |
| `clock::Samples` | the tick of a sample in a recording whose rate changes on the way. A change has to fall on a whole tick |
| `cues` | one order for cues on the same tick (`order`, then id); overlaps on one target; which cues start in a window; what fires under play, pause and seek |
| `signal`, tone and span | frequency and height of the strongest steady tone and its share of the power; first and last sample that reach a level |
| `signal` | peak and mean level, gain (samples over full scale are counted and not clipped), offset between two signals, drift between two clocks |
| `scientific/audio.py` | the reference for level, offset and drift, with NumPy and SciPy |

For frames and samples the caller names the rounding: floor, ceil, nearest, or `Exact`, which refuses to round. A source's own clock is always rounded to the nearest tick, counted from the point where it was calibrated, so another point on the same line can give the tick beside it. Time is always counted from zero and never by adding rounded steps.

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
| What fires in 400 random runs with play, pause and seek | the same rules applied one tick at a time | equal, and a second run is the same |
| Both searches for the offset, on 160 hard pairs of signals and every other case | each other | equal in every bit |
| Offset of noise with gain, a constant and other noise added | the offset that was put in, and SciPy | equal |
| Drift of 0, 35, −120 and 1000 ppm with jitter | what was put in, and an orthogonal solver | 10⁻⁷ ppm from the solver |
| 12,000 pulses under five tempos, both ways and in every rounding | adding one pulse at a time in fractions | equal |
| Four tones from 50 Hz to 20 kHz at three sample rates | what was put in | frequency within 0.0001 Hz, height within 0.001% |
| Place, length and pitch of a sound at 22.05, 44.1, 48 and 96 kHz | what was put in | within one or two samples, and 0.001 Hz |
| Stop, back to the start, play again | the first run | the same cues at the same distances |
| No cues, no commands, no time, no samples | nothing | nothing, or refused where there is no answer |
| Levels | formulas for sine and square, and NumPy | equal to 10⁻⁹ dB |

All signals are tones, noise and clicks made for the test. No recording is used.

Refused: rates outside 1 to 1,000,000, ticks past the product's limit, a cue listed twice, readings that do not rise, silence, samples that are not finite, and a search that is cancelled.

A tone needs 32 to 1,048,576 samples and has to lie eight cycles away from zero and from half the sample rate. Two tones less than about four cycles apart in the signal are not told apart reliably. **A low `share` means that it is no single tone:** noise has a strongest one too.

The product holds no tempo at `5fd3f6a5`, so `Tempo` is compared with fractions only.

Overlaps are listed up to a number of pairs that the caller sets. More are refused, because a list that was cut would hide something.

A cue on the tick of a pause has not fired, and fires when play goes on. A cue on the tick that a seek goes to fires. Cues that are jumped over do not. The last tick of the clock can fire. Frames at 30000/1001 and samples at 44.1 kHz do not fit the second clock, so they are refused there unless a rounding is named.

Offset takes signals of up to 5 minutes at 48 kHz. It compares only the part that both signals have, without its mean. Likeness says how good the match is, and the caller has to judge it: noise always has a best offset.

Twelve faults were put into the first version one at a time. The tests found eleven, and the last has a test now. **Two reviews then found what neither the tests nor SciPy could show, because both languages used one formula: signals with a constant part gave a wrong offset with a likeness near 1.** The reference is now checked against a plain comparison of every offset. Overlaps without a limit, equal offsets chosen by rounding, and slow cancelling were found too, and are fixed.

## The product's loudness meter

`shared/sound/loudness.ts` came with `fe546ba4..5fd3f6a5`. Its measures were compared with sums that do not use it: the loudness of a steady tone follows from its height and from the coefficients that ITU-R BS.1770 prints.

```bash
node --import tsx gpu/temporal/product-loudness.mjs <product checkout>
```

At `5fd3f6a5` all 21 checks hold ([record](evidence/loudness.json)): tones from 40 Hz to 10 kHz within 0.002 LU, 44.1 and 96 kHz within 0.02 LU, cases 1 to 5 of EBU Tech 3341 within 0.03 LU, where 0.1 is allowed, peaks between samples within 0.01 dB, and no number for silence or less than 0.4 s. This checks the arithmetic. It is no certificate for a meter, and says nothing about how loud a room is.

## Time

27 December 2026, 4 threads of an Intel Xeon at 2.10 GHz, median of 7 (SciPy: of 5), from call to result, three runs.

| Work | Here | Compared with |
| --- | ---: | ---: |
| A million frames to ticks, 30000/1001 | 2.2 to 3.3 ms | 77 ms, product, one call each |
| A million frames to ticks, 11/3 | 5.6 to 7.3 ms | 95 ms, product, one call each |

The offset can be searched in two ways, which give the same answer. `Each` compares every offset by itself. `Fourier` finds all of them at once with a transform (`realfft`), and then compares the best ones by themselves. `offset` picks by the amount of work. Milliseconds, median of 7, SciPy of 5:

| Samples | Reach | `Each`, 1 and 4 threads | `Fourier` | SciPy, transform | Picked, 1 and 4 threads |
| ---: | ---: | ---: | ---: | ---: | --- |
| 4,800 | 48 | 0.40, 0.27 | 0.4 to 0.5 | 0.46 | `Each`, `Each` |
| 48,000 | 48 | 2.0, 1.1 | 2.4 to 2.7 | 5.9 | `Each`, `Each` |
| 48,000 | 480 | 11.4, 3.5 | 2.7 to 3.0 | 5.5 | `Fourier`, `Fourier` |
| 480,000 | 480 | 313, 85 | 42 to 44 | 63 | `Fourier`, `Fourier` |
| 1,440,000 | 48 | 136, 61 | 163 to 166 | 264 | `Each`, `Each` |
| 1,440,000 | 2,400 | 4,374, 1,082 | 162 to 167 | 272 | `Fourier`, `Fourier` |

The earlier version had only `Each` and was three times slower than SciPy on 30 s of sound. The picked search is now at least as fast as SciPy in all of these. The first line is close enough to call equal. SciPy stays the reference and is the simplest choice inside Python. The longest signals need about 1 GB for the transform. The allowance for the error of the transform is a worst case, and no test signal needed it.

No GPU was used, and nothing here needs one yet.

To take this back, delete the crate, `gpu/temporal`, `scientific/audio.py` and its three test files.
