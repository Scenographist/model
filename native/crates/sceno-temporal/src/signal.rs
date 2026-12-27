//! Level, offset and drift of sampled signals. Samples are f32, all sums are f64.

use std::sync::atomic::{AtomicBool, Ordering};

use crate::Refusal;

/// Samples of one signal, and lags of one search.
pub const MAX_SAMPLES: usize = 1 << 30;
pub const MAX_LAG: usize = 1 << 24;
pub const MAX_THREADS: usize = 256;
const LANES: usize = 8;

fn checked(x: &[f32]) -> Result<(), Refusal> {
    if x.len() > MAX_SAMPLES {
        return Err(Refusal::OutOfRange("samples"));
    }
    if x.iter().all(|v| v.is_finite()) { Ok(()) } else { Err(Refusal::NotFinite("samples")) }
}

/// Sum of products. Eight running sums, so that the result does not depend on the processor.
fn product(a: &[f32], b: &[f32]) -> f64 {
    let mut sums = [0.0_f64; LANES];
    let (pa, ra) = a.as_chunks::<LANES>();
    let (pb, rb) = b.as_chunks::<LANES>();
    for (x, y) in pa.iter().zip(pb) {
        for l in 0..LANES {
            sums[l] += f64::from(x[l]) * f64::from(y[l]);
        }
    }
    let rest: f64 = ra.iter().zip(rb).map(|(x, y)| f64::from(*x) * f64::from(*y)).sum();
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
    #[allow(clippy::cast_precision_loss, reason = "at most 2^30 samples")]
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
    /// 1 when they are the same but for loudness, at this offset. Low values mean that nothing matches.
    pub likeness: f64,
}

/// Finds the offset within ±`reach` at which two signals match best, by comparing them at every offset.
/// Of equally good ones it takes the lowest.
///
/// # Errors
/// For silence, for `reach` as long as a signal, and when `cancel` is set.
pub fn offset(a: &[f32], b: &[f32], reach: usize, threads: usize, cancel: &AtomicBool) -> Result<Offset, Refusal> {
    checked(a)?;
    checked(b)?;
    if reach > MAX_LAG || reach >= a.len().min(b.len()) {
        return Err(Refusal::OutOfRange("reach"));
    }
    let whole = product(a, a) * product(b, b);
    if whole <= 0.0 {
        return Err(Refusal::NothingToMeasure("silence"));
    }
    let count = 2 * reach + 1;
    let at = |k: usize| {
        // Position k stands for the offset k − reach.
        let (skip_a, skip_b) = (reach.saturating_sub(k), k.saturating_sub(reach));
        let n = (a.len() - skip_a).min(b.len() - skip_b);
        product(&a[skip_a..skip_a + n], &b[skip_b..skip_b + n])
    };
    let part = count.div_ceil(threads.clamp(1, MAX_THREADS));
    let best = std::thread::scope(|scope| {
        let running: Vec<_> = (0..count)
            .step_by(part)
            .map(|start| {
                let at = &at;
                scope.spawn(move || {
                    let mut best = (f64::NEG_INFINITY, 0);
                    for k in start..(start + part).min(count) {
                        if cancel.load(Ordering::Relaxed) {
                            return Err(Refusal::Cancelled);
                        }
                        let v = at(k);
                        if v > best.0 {
                            best = (v, k);
                        }
                    }
                    Ok(best)
                })
            })
            .collect();
        running.into_iter().try_fold((f64::NEG_INFINITY, 0), |best, r| {
            let found = r.join().unwrap_or(Err(Refusal::Cancelled))?;
            Ok(if found.0 > best.0 { found } else { best })
        })
    })?;
    #[allow(clippy::cast_possible_wrap, reason = "at most 2^25")]
    let samples = best.1 as i64 - reach as i64;
    Ok(Offset { samples, likeness: best.0 / whole.sqrt() })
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
