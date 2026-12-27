//! Level, offset and drift of sampled signals. Samples are f32, all sums are f64.

use std::sync::atomic::{AtomicBool, Ordering};

use realfft::RealFftPlanner;
use realfft::num_complex::Complex;

use crate::Refusal;

/// Samples of one signal: 23 minutes at 48 kHz.
pub const MAX_SAMPLES: usize = 1 << 26;
/// Samples of each signal that `offset` compares: 5 minutes at 48 kHz. It needs 48 bytes for a pair of samples.
pub const MAX_COMPARED: usize = 1 << 24;
pub const MAX_THREADS: usize = 256;
const LANES: usize = 8;

fn checked(x: &[f32]) -> Result<(), Refusal> {
    if x.len() > MAX_SAMPLES {
        return Err(Refusal::OutOfRange("samples"));
    }
    if x.iter().all(|v| v.is_finite()) { Ok(()) } else { Err(Refusal::NotFinite("samples")) }
}

/// Sum of products. Eight running sums, so that the result does not depend on the processor.
fn product<T: Copy + Into<f64>>(a: &[T], b: &[T]) -> f64 {
    let mut sums = [0.0_f64; LANES];
    let (pa, ra) = a.as_chunks::<LANES>();
    let (pb, rb) = b.as_chunks::<LANES>();
    for (x, y) in pa.iter().zip(pb) {
        for l in 0..LANES {
            sums[l] += x[l].into() * y[l].into();
        }
    }
    let rest: f64 = ra.iter().zip(rb).map(|(x, y)| (*x).into() * (*y).into()).sum();
    sums.iter().sum::<f64>() + rest
}

/// Decibels relative to full scale, 1.0. `None` is silence, which has no level.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Level {
    pub peak: Option<f64>,
    pub rms: Option<f64>,
}

/// Highest sample and root mean square. Peaks between samples are not looked for.
///
/// # Errors
/// For no samples, or a sample that is not finite.
pub fn level(x: &[f32]) -> Result<Level, Refusal> {
    checked(x)?;
    if x.is_empty() {
        return Err(Refusal::NothingToMeasure("no samples"));
    }
    let peak = x.iter().fold(0.0_f32, |m, v| m.max(v.abs()));
    #[allow(clippy::cast_precision_loss, reason = "at most 2^26 samples")]
    let mean = product(x, x) / x.len() as f64;
    let db = |v: f64, factor: f64| (v > 0.0).then(|| factor * v.log10());
    Ok(Level { peak: db(peak.into(), 20.0), rms: db(mean, 10.0) })
}

/// Multiplies by a gain in decibels and counts samples that would pass full scale. They are not clipped.
///
/// # Errors
/// For a gain beyond ±200 dB, or a sample that is not finite.
pub fn gain(x: &[f32], decibels: f64) -> Result<(Vec<f32>, usize), Refusal> {
    checked(x)?;
    if !decibels.is_finite() || decibels.abs() > 200.0 {
        return Err(Refusal::OutOfRange("gain"));
    }
    let factor = 10_f64.powf(decibels / 20.0);
    #[allow(clippy::cast_possible_truncation, reason = "rounding to the sample format is meant")]
    let out: Vec<f32> = x.iter().map(|v| (f64::from(*v) * factor) as f32).collect();
    if out.iter().any(|v| !v.is_finite()) {
        return Err(Refusal::OutOfRange("gain"));
    }
    let over = out.iter().filter(|v| v.abs() > 1.0).count();
    Ok((out, over))
}

/// First sample whose size reaches a level, and one past the last. `None` where none does.
///
/// # Errors
/// For a level that is not finite, or a sample that is not finite.
pub fn span(x: &[f32], decibels: f64) -> Result<Option<(usize, usize)>, Refusal> {
    checked(x)?;
    if !decibels.is_finite() {
        return Err(Refusal::NotFinite("level"));
    }
    let least = 10_f64.powf(decibels / 20.0);
    let loud = |v: &f32| f64::from(v.abs()) >= least;
    Ok(x.iter().position(loud).zip(x.iter().rposition(loud)).map(|(a, b)| (a, b + 1)))
}

/// The strongest steady tone in a signal.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tone {
    /// Cycles for each sample, up to a half. Times the sample rate, it is the frequency.
    pub cycles: f64,
    /// Highest value of the wave, where full scale is 1.
    pub amplitude: f64,
    /// Share of the signal's power that is this tone, up to 1. Low values mean that it is no single tone.
    pub share: f64,
}
/// Samples that [`tone`] takes: 20 seconds at 48 kHz.
pub const MAX_TONE: usize = 1 << 20;
/// Cycles that have to be in the signal, and to be missing to half the sample rate. Nearer, the tone meets its own mirror.
const CLEAR: usize = 8;

/// Finds the tone with a transform and then narrows its frequency down between the lines of the transform.
///
/// # Errors
/// For fewer than 32 samples or more than [`MAX_TONE`], silence, a sample that is not finite, and a tone within eight
/// cycles of zero or of half the sample rate.
pub fn tone(x: &[f32]) -> Result<Tone, Refusal> {
    checked(x)?;
    let n = x.len();
    if !(4 * CLEAR..=MAX_TONE).contains(&n) {
        return Err(Refusal::OutOfRange("samples of a tone"));
    }
    #[allow(clippy::cast_precision_loss, reason = "at most 2^20 samples")]
    let (size, at) = (n as f64, |i: usize| i as f64);
    let mean = x.iter().map(|v| f64::from(*v)).sum::<f64>() / size;
    // A window that falls to nothing at both ends, so that the ends of the signal are no part of the answer.
    let window = |i: usize| 0.5 - 0.5 * (std::f64::consts::TAU * (at(i) + 0.5) / size).cos();
    let shaped: Vec<f64> = x.iter().enumerate().map(|(i, v)| (f64::from(*v) - mean) * window(i)).collect();
    let power = shaped.iter().map(|v| v * v).sum::<f64>();
    if power == 0.0 {
        return Err(Refusal::NothingToMeasure("silent or constant"));
    }
    let transform = RealFftPlanner::<f64>::new().plan_fft_forward(n);
    let (mut input, mut lines) = (shaped.clone(), transform.make_output_vec());
    transform.process(&mut input, &mut lines).map_err(|_| Refusal::OutOfRange("samples of a tone"))?;
    let peak = (1..lines.len()).max_by(|a, b| lines[*a].norm_sqr().total_cmp(&lines[*b].norm_sqr())).unwrap_or(0);
    if peak < CLEAR || peak + CLEAR > n / 2 {
        return Err(Refusal::OutOfRange("frequency of the tone"));
    }
    // How strongly the signal turns at one frequency. The turn is worked out anew for every block, so it does not wander.
    let strength = |cycles: f64| {
        let step = Complex::from_polar(1.0, -std::f64::consts::TAU * cycles);
        let mut sum = Complex::new(0.0, 0.0);
        for (k, part) in shaped.chunks(256).enumerate() {
            let mut turn = Complex::from_polar(1.0, -std::f64::consts::TAU * (cycles * at(256 * k)).fract());
            for v in part {
                sum += turn * v;
                turn *= step;
            }
        }
        sum.norm()
    };
    // Between the two lines beside the peak there is one highest place. Each round keeps the golden part of the interval.
    let golden = (5.0_f64.sqrt() - 1.0) / 2.0;
    let (mut low, mut high) = ((at(peak) - 1.0) / size, (at(peak) + 1.0) / size);
    let (mut a, mut b) = (high - golden * (high - low), low + golden * (high - low));
    let (mut at_a, mut at_b) = (strength(a), strength(b));
    for _ in 0..40 {
        if at_a > at_b {
            (high, b, at_b) = (b, a, at_a);
            a = high - golden * (high - low);
            at_a = strength(a);
        } else {
            (low, a, at_a) = (a, b, at_b);
            b = low + golden * (high - low);
            at_b = strength(b);
        }
    }
    let cycles = f64::midpoint(low, high);
    // The window has a mean of 1/2, and its square 3/8.
    let amplitude = strength(cycles) * 4.0 / size;
    Ok(Tone { cycles, amplitude, share: (amplitude * amplitude / 2.0 * 0.375 * size / power).min(1.0) })
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Offset {
    /// Samples by which the second signal is later than the first.
    pub samples: i64,
    /// Correlation of the part that both have at this offset, from −1 to 1. It is 1 when they differ only in loudness
    /// and in a constant. Low values mean that nothing matches.
    pub likeness: f64,
}

/// Samples between two looks at the cancel flag.
const STRIDE: usize = 1 << 20;
/// Offsets whose likeness differs by less count as equally good. Rounding is far below it.
const TIE: f64 = 1e-9;

fn go_on(cancel: &AtomicBool) -> Result<(), Refusal> {
    if cancel.load(Ordering::Relaxed) { Err(Refusal::Cancelled) } else { Ok(()) }
}

/// The samples less the first one, and `[k]`: the sum of the first `k` of them, and of their squares. A constant signal
/// becomes exactly zero, and a large constant costs no digits.
type Prepared = (Vec<f64>, Vec<[f64; 2]>);
fn prepared(x: &[f32], cancel: &AtomicBool) -> Result<Prepared, Refusal> {
    let first = x.first().map_or(0.0, |v| f64::from(*v));
    let (mut less, mut sums) = (Vec::with_capacity(x.len()), Vec::with_capacity(x.len() + 1));
    let mut now = [0.0_f64; 2];
    sums.push(now);
    for part in x.chunks(STRIDE) {
        go_on(cancel)?;
        for v in part {
            let v = f64::from(*v) - first;
            now = [now[0] + v, now[1] + v * v];
            less.push(v);
            sums.push(now);
        }
    }
    Ok((less, sums))
}

/// How [`offset_by`] searches. Both give the same answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Search {
    /// Every offset by itself. Best for a short reach.
    Each,
    /// All offsets at once with Fourier transforms, then the near-best ones by themselves. Best for a long reach.
    Fourier,
}

impl Search {
    /// The faster one by the work it takes. `EACH_PER_FOURIER` was measured with `examples/bench_temporal.rs`.
    #[must_use]
    pub fn for_size(samples: usize, reach: usize, threads: usize) -> Self {
        let size = (samples + reach).next_power_of_two();
        let each = samples.saturating_mul(2 * reach + 1) / threads.clamp(1, MAX_THREADS);
        let fourier = size.saturating_mul(size.ilog2() as usize);
        if each > fourier.saturating_mul(EACH_PER_FOURIER) { Self::Fourier } else { Self::Each }
    }
}
const EACH_PER_FOURIER: usize = 6;

/// Two prepared signals and the range of offsets between them.
struct Pair {
    a: Prepared,
    b: Prepared,
    reach: usize,
}
/// Where the shared part starts in each signal, how long it is, and sum and squares without the mean of each.
struct Shared {
    skip: [usize; 2],
    n: usize,
    size: f64,
    sum: [f64; 2],
    around: [f64; 2],
}

impl Pair {
    /// Position `k` stands for the offset `k − reach`. `None` where a part has nothing to compare.
    fn shared(&self, k: usize) -> Option<Shared> {
        let skip = [self.reach.saturating_sub(k), k.saturating_sub(self.reach)];
        let n = (self.a.0.len() - skip[0]).min(self.b.0.len() - skip[1]);
        #[allow(clippy::cast_precision_loss, reason = "at most 2^24 samples")]
        let size = n as f64;
        let part = |sums: &[[f64; 2]], skip: usize| {
            let (sum, squares) = (sums[skip + n][0] - sums[skip][0], sums[skip + n][1] - sums[skip][1]);
            let around = squares - sum * sum / size;
            // What rounding leaves of a constant part counts as nothing.
            (around > 1e-11 * sums[sums.len() - 1][1]).then_some((sum, around))
        };
        let ((sum_a, around_a), (sum_b, around_b)) = (part(&self.a.1, skip[0])?, part(&self.b.1, skip[1])?);
        Some(Shared { skip, n, size, sum: [sum_a, sum_b], around: [around_a, around_b] })
    }
    /// The likeness at one offset, or −∞.
    fn at(&self, k: usize, cancel: &AtomicBool) -> Result<f64, Refusal> {
        let Some(s) = self.shared(k) else { return Ok(f64::NEG_INFINITY) };
        let mut both = -s.sum[0] * s.sum[1] / s.size;
        let (a, b) = (&self.a.0[s.skip[0]..][..s.n], &self.b.0[s.skip[1]..][..s.n]);
        for (x, y) in a.chunks(STRIDE).zip(b.chunks(STRIDE)) {
            go_on(cancel)?;
            both += product(x, y);
        }
        Ok(both / (s.around[0] * s.around[1]).sqrt())
    }
    /// The positions that can be the answer: all whose likeness, with the error of the transform added, reaches the best.
    fn candidates(&self, cancel: &AtomicBool) -> Result<Vec<usize>, Refusal> {
        let (a, b, count) = (&self.a.0, &self.b.0, 2 * self.reach + 1);
        // Long enough that no wanted offset meets another one around the end.
        let size = (a.len().max(b.len()) + self.reach + 1).next_power_of_two();
        let mut plan = RealFftPlanner::<f64>::new();
        let (forward, back) = (plan.plan_fft_forward(size), plan.plan_fft_inverse(size));
        let failed = |_| Refusal::OutOfRange("transform");
        let spectrum = |x: &[f64]| {
            go_on(cancel)?;
            let mut padded = x.to_vec();
            padded.resize(size, 0.0);
            let mut out = forward.make_output_vec();
            forward.process(&mut padded, &mut out).map_err(failed)?;
            Ok(out)
        };
        let (first, mut both) = (spectrum(a)?, spectrum(b)?);
        for (x, y) in first.iter().zip(&mut both) {
            *y *= x.conj();
        }
        go_on(cancel)?;
        let mut products = back.make_output_vec();
        back.process(&mut both, &mut products).map_err(failed)?;
        go_on(cancel)?;

        #[allow(clippy::cast_precision_loss, reason = "at most 2^26")]
        let scale = 1.0 / size as f64;
        // The error of a transform grows with the whole signals, not with the part that is compared.
        let error = 1e-13 * (self.a.1[a.len()][1] * self.b.1[b.len()][1]).sqrt();
        let likeness: Vec<Option<[f64; 2]>> = (0..count)
            .map(|k| {
                let s = self.shared(k)?;
                let product = products[(k + size - self.reach) % size] * scale;
                let length = (s.around[0] * s.around[1]).sqrt();
                Some([(product - s.sum[0] * s.sum[1] / s.size) / length, error / length])
            })
            .collect();
        let surely = likeness.iter().flatten().map(|[v, e]| v - e).fold(f64::NEG_INFINITY, f64::max);
        let could = |l: &Option<[f64; 2]>| l.is_some_and(|[v, e]| v + e >= surely - TIE);
        Ok((0..count).filter(|k| could(&likeness[*k])).collect())
    }
}

/// Finds the offset within ±`reach` at which two signals are most alike. At each offset only the part that both have
/// counts, without its mean. Of offsets that are alike to within 10⁻⁹ it takes the lowest.
///
/// # Errors
/// For signals that are silent or constant, for `reach` over half of the shorter signal, and when `cancel` is set.
pub fn offset(a: &[f32], b: &[f32], reach: usize, threads: usize, cancel: &AtomicBool) -> Result<Offset, Refusal> {
    offset_by(Search::for_size(a.len().max(b.len()), reach, threads), a, b, reach, threads, cancel)
}

/// [`offset`] with a named way to search.
///
/// # Errors
/// As [`offset`].
pub fn offset_by(
    search: Search,
    a: &[f32],
    b: &[f32],
    reach: usize,
    threads: usize,
    cancel: &AtomicBool,
) -> Result<Offset, Refusal> {
    checked(a)?;
    checked(b)?;
    // With less in common, chance alone looks like a match.
    if a.is_empty() || b.is_empty() || a.len().max(b.len()) > MAX_COMPARED || reach > a.len().min(b.len()) / 2 {
        return Err(Refusal::OutOfRange("reach"));
    }
    let pair = Pair { a: prepared(a, cancel)?, b: prepared(b, cancel)?, reach };
    let places = match search {
        Search::Each => (0..=2 * reach).collect(),
        Search::Fourier => pair.candidates(cancel)?,
    };
    let mut likeness = vec![f64::NEG_INFINITY; places.len()];
    let part = places.len().div_ceil(threads.clamp(1, MAX_THREADS)).max(1);
    std::thread::scope(|scope| {
        let running: Vec<_> = places
            .chunks(part)
            .zip(likeness.chunks_mut(part))
            .map(|(places, out)| {
                let pair = &pair;
                scope.spawn(move || {
                    for (k, v) in places.iter().zip(out) {
                        *v = pair.at(*k, cancel)?;
                    }
                    Ok(())
                })
            })
            .collect();
        running.into_iter().try_for_each(|r| r.join().unwrap_or(Err(Refusal::Cancelled)))
    })?;
    let best = likeness.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let found = likeness.iter().position(|v| *v >= best - TIE && v.is_finite());
    let found = found.ok_or(Refusal::NothingToMeasure("silent or constant"))?;
    #[allow(clippy::cast_possible_wrap, reason = "at most 2^24")]
    let samples = places[found] as i64 - reach as i64;
    Ok(Offset { samples, likeness: likeness[found].clamp(-1.0, 1.0) })
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Drift {
    /// How much faster the second clock runs, in parts per million.
    pub ppm: f64,
    /// Second clock minus first at the first reading, in its units, on the fitted line.
    pub start: f64,
    /// Largest distance of a reading from the line. Large values mean that the drift is not steady.
    pub worst: f64,
}

/// Fits a line to pairs of readings of two clocks in the same units, by least squares.
///
/// # Errors
/// For fewer than three pairs, or readings that do not rise.
pub fn drift(readings: &[(u64, u64)]) -> Result<Drift, Refusal> {
    let [first, .., last] = readings else { return Err(Refusal::NothingToMeasure("fewer than three readings")) };
    if readings.len() < 3 {
        return Err(Refusal::NothingToMeasure("fewer than three readings"));
    }
    if readings.windows(2).any(|w| w[1].0 <= w[0].0 || w[1].1 <= w[0].1) {
        return Err(Refusal::OutOfOrder("readings"));
    }
    if last.0.max(last.1) > (1 << 53) - 1 {
        return Err(Refusal::OutOfRange("readings"));
    }
    // The line is fitted to how far apart the clocks are, a small whole number, so long shows lose no digits.
    #[allow(clippy::cast_precision_loss, reason = "whole numbers below 2^53")]
    let points: Vec<(f64, f64)> =
        readings.iter().map(|(x, y)| ((x - first.0) as f64, (i128::from(*y) - i128::from(*x)) as f64)).collect();
    #[allow(clippy::cast_precision_loss, reason = "a count in memory")]
    let n = points.len() as f64;
    let (mx, my) = (points.iter().map(|p| p.0).sum::<f64>() / n, points.iter().map(|p| p.1).sum::<f64>() / n);
    let (xy, xx) =
        points.iter().fold((0.0, 0.0), |(xy, xx), (x, y)| (xy + (x - mx) * (y - my), xx + (x - mx) * (x - mx)));
    let slope = xy / xx;
    let worst = points.iter().map(|(x, y)| (y - my - slope * (x - mx)).abs()).fold(0.0, f64::max);
    Ok(Drift { ppm: slope * 1e6, start: my - slope * mx, worst })
}
