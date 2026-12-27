//! Level, offset and drift of sampled signals. Samples are f32, all sums are f64.

use std::sync::atomic::{AtomicBool, Ordering};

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

/// Finds the offset within ±`reach` at which two signals are most alike, by comparing them at every offset. At each one
/// only the part that both have counts, without its mean. Of offsets that are alike to within 10⁻⁹ it takes the lowest.
///
/// # Errors
/// For signals that are silent or constant, for `reach` over half of the shorter signal, and when `cancel` is set.
pub fn offset(a: &[f32], b: &[f32], reach: usize, threads: usize, cancel: &AtomicBool) -> Result<Offset, Refusal> {
    checked(a)?;
    checked(b)?;
    // With less in common, chance alone looks like a match.
    if a.is_empty() || b.is_empty() || a.len().max(b.len()) > MAX_COMPARED || reach > a.len().min(b.len()) / 2 {
        return Err(Refusal::OutOfRange("reach"));
    }
    let ((a, sums_a), (b, sums_b)) = (prepared(a, cancel)?, prepared(b, cancel)?);
    let count = 2 * reach + 1;
    // The likeness at one offset, or −∞ where a part has nothing to compare.
    let at = |k: usize| -> Result<f64, Refusal> {
        // Position k stands for the offset k − reach.
        let (skip_a, skip_b) = (reach.saturating_sub(k), k.saturating_sub(reach));
        let n = (a.len() - skip_a).min(b.len() - skip_b);
        #[allow(clippy::cast_precision_loss, reason = "at most 2^26 samples")]
        let size = n as f64;
        // Sum, and squares without the mean. What rounding leaves of a constant part counts as nothing.
        let part = |sums: &[[f64; 2]], skip: usize| {
            let (sum, squares) = (sums[skip + n][0] - sums[skip][0], sums[skip + n][1] - sums[skip][1]);
            let around = squares - sum * sum / size;
            (around > 1e-11 * sums[sums.len() - 1][1]).then_some((sum, around))
        };
        let (Some((sum_a, around_a)), Some((sum_b, around_b))) = (part(&sums_a, skip_a), part(&sums_b, skip_b)) else {
            return Ok(f64::NEG_INFINITY);
        };
        let mut both = -sum_a * sum_b / size;
        for (x, y) in a[skip_a..skip_a + n].chunks(STRIDE).zip(b[skip_b..skip_b + n].chunks(STRIDE)) {
            go_on(cancel)?;
            both += product(x, y);
        }
        Ok(both / (around_a * around_b).sqrt())
    };
    let mut likeness = vec![f64::NEG_INFINITY; count];
    let part = count.div_ceil(threads.clamp(1, MAX_THREADS));
    std::thread::scope(|scope| {
        let running: Vec<_> = likeness
            .chunks_mut(part)
            .enumerate()
            .map(|(p, out)| {
                let at = &at;
                scope.spawn(move || {
                    for (i, v) in out.iter_mut().enumerate() {
                        *v = at(p * part + i)?;
                    }
                    Ok(())
                })
            })
            .collect();
        running.into_iter().try_for_each(|r| r.join().unwrap_or(Err(Refusal::Cancelled)))
    })?;
    let best = likeness.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let place = likeness.iter().position(|v| *v >= best - TIE && v.is_finite());
    let place = place.ok_or(Refusal::NothingToMeasure("silent or constant"))?;
    #[allow(clippy::cast_possible_wrap, reason = "at most 2^26")]
    let samples = place as i64 - reach as i64;
    Ok(Offset { samples, likeness: likeness[place].clamp(-1.0, 1.0) })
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
