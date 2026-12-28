//! Frames, samples and ticks. The rules are those of the product's `shared/playback/ticks.ts`.

use crate::Refusal;

/// One tick is 1/705,600,000 s, which divides a frame of every common rate.
pub const TICKS_PER_SECOND: u64 = 705_600_000;
/// The product keeps ticks in whole numbers that a JavaScript number can hold, and allows half of them.
pub const MAX_TICK: u64 = ((1 << 53) - 1) / 2;
const MAX_COUNT: u64 = (1 << 53) - 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rounding {
    Floor,
    Ceil,
    /// Halves go up.
    Nearest,
    /// Refuse instead of rounding.
    Exact,
}

/// `num` units every `den` seconds: 30000/1001 frames, or 48000/1 samples.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rate {
    num: u32,
    den: u32,
}

impl Rate {
    /// Frames or samples of a receiver.
    ///
    /// # Errors
    /// For a part outside 1 to 1,000,000: no receiver runs at such a rate.
    pub fn new(num: u32, den: u32) -> Result<Self, Refusal> {
        let ok = |x| (1..=1_000_000).contains(&x);
        if ok(num) && ok(den) { Ok(Self { num, den }) } else { Err(Refusal::OutOfRange("rate")) }
    }
    /// Whether every frame or sample starts on a whole tick.
    #[must_use]
    pub fn is_exact(self) -> bool {
        (u64::from(self.den) * TICKS_PER_SECOND).is_multiple_of(u64::from(self.num))
    }
}

fn divide(n: u128, d: u128, rounding: Rounding) -> Result<u128, Refusal> {
    let (q, r) = (n / d, n % d);
    Ok(match rounding {
        _ if r == 0 => q,
        Rounding::Floor => q,
        Rounding::Ceil => q + 1,
        Rounding::Nearest => q + u128::from(r * 2 >= d),
        Rounding::Exact => return Err(Refusal::Inexact),
    })
}
fn within(n: u128, most: u64, what: &'static str) -> Result<u64, Refusal> {
    u64::try_from(n).ok().filter(|n| *n <= most).ok_or(Refusal::OutOfRange(what))
}

/// The tick on which a frame or sample starts, always counted from zero.
///
/// # Errors
/// For a result past [`MAX_TICK`], or one that needs rounding under [`Rounding::Exact`].
pub fn to_tick(index: u64, rate: Rate, rounding: Rounding) -> Result<u64, Refusal> {
    let index = within(index.into(), MAX_COUNT, "index")?;
    let n = u128::from(index) * u128::from(u64::from(rate.den) * TICKS_PER_SECOND);
    within(divide(n, rate.num.into(), rounding)?, MAX_TICK, "tick")
}

/// The frame or sample at a tick. `Floor` gives the one that is playing by exact time. At a tick that `to_tick` rounded
/// down, that is still the one before, as in the product; `Nearest` gives back the number that went in.
///
/// # Errors
/// For a tick past [`MAX_TICK`], or a result that needs rounding under [`Rounding::Exact`].
pub fn from_tick(tick: u64, rate: Rate, rounding: Rounding) -> Result<u64, Refusal> {
    let tick = within(tick.into(), MAX_TICK, "tick")?;
    let n = u128::from(tick) * u128::from(rate.num);
    within(divide(n, u128::from(rate.den) * u128::from(TICKS_PER_SECOND), rounding)?, u64::MAX, "index")
}

/// [`to_tick`] for many. Stops at the first that has no answer.
///
/// # Errors
/// As [`to_tick`].
pub fn to_ticks(indices: &[u64], rate: Rate, rounding: Rounding) -> Result<Vec<u64>, Refusal> {
    let each = u64::from(rate.den) * TICKS_PER_SECOND;
    if each.is_multiple_of(rate.num.into()) {
        // Every start is a whole tick, so one multiplication is enough.
        let step = each / u64::from(rate.num);
        let most = MAX_TICK / step;
        if indices.iter().any(|i| *i > most) {
            return Err(Refusal::OutOfRange("tick"));
        }
        return Ok(indices.iter().map(|i| i * step).collect());
    }
    indices.iter().map(|i| to_tick(*i, rate, rounding)).collect()
}

/// The product's second clock, and how many ticks of the first make one of it.
pub const V2_TICKS_PER_SECOND: u64 = 48_000;
pub const V1_PER_V2: u64 = TICKS_PER_SECOND / V2_TICKS_PER_SECOND;
pub const MAX_V2_TICK: u64 = MAX_TICK / V1_PER_V2;

/// Always exact.
///
/// # Errors
/// For a tick past [`MAX_V2_TICK`].
pub fn v2_to_v1(tick: u64) -> Result<u64, Refusal> {
    Ok(within(tick.into(), MAX_V2_TICK, "tick")? * V1_PER_V2)
}
/// Exact where the second clock can hold the time. Elsewhere the caller names a rounding, or [`Rounding::Exact`] refuses.
///
/// # Errors
/// For a tick past [`MAX_TICK`], or one that needs rounding under [`Rounding::Exact`].
pub fn v1_to_v2(tick: u64, rounding: Rounding) -> Result<u64, Refusal> {
    within(divide(within(tick.into(), MAX_TICK, "tick")?.into(), V1_PER_V2.into(), rounding)?, MAX_V2_TICK, "tick")
}

/// Samples of a recording whose rate changes on the way.
#[derive(Clone, Debug)]
pub struct Samples(Vec<(u64, u64, Rate)>);

impl Samples {
    /// `parts` names the first sample of each part and its rate, the first part from sample 0.
    ///
    /// # Errors
    /// For parts that do not rise from 0, and for a change that does not fall on a whole tick.
    pub fn new(parts: &[(u64, Rate)]) -> Result<Self, Refusal> {
        if parts.first().is_none_or(|p| p.0 != 0) || parts.windows(2).any(|w| w[1].0 <= w[0].0) {
            return Err(Refusal::OutOfOrder("parts"));
        }
        let mut out: Vec<(u64, u64, Rate)> = Vec::with_capacity(parts.len());
        for (first, rate) in parts {
            let at = match out.last() {
                None => 0,
                Some((sample, tick, old)) => tick + to_tick(first - sample, *old, Rounding::Exact)?,
            };
            out.push((*first, within(at.into(), MAX_TICK, "tick")?, *rate));
        }
        Ok(Self(out))
    }
    /// The tick on which a sample starts.
    ///
    /// # Errors
    /// As [`to_tick`].
    pub fn tick(&self, sample: u64, rounding: Rounding) -> Result<u64, Refusal> {
        let (first, at, rate) = self.0[self.0.partition_point(|p| p.0 <= sample) - 1];
        within(u128::from(at) + u128::from(to_tick(sample - first, rate, rounding)?), MAX_TICK, "tick")
    }
}

/// Musical time: pulses, so many to a quarter note, under tempos in whole microseconds for a quarter note, as a MIDI file
/// holds them. A tempo may change anywhere: the time of a change is kept as a fraction and only the answer is rounded.
#[derive(Clone, Debug)]
pub struct Tempo {
    /// Fractions of a tick in one tick. All times here are whole numbers of them.
    parts_of_tick: u64,
    /// First pulse, its time, and the length of a pulse from there on.
    changes: Vec<(u64, u128, u64)>,
}

impl Tempo {
    /// `changes` names the first pulse of each tempo, the first from pulse 0.
    ///
    /// # Errors
    /// For pulses that do not rise from 0, and for a tempo or division that a MIDI file cannot hold.
    pub fn new(pulses_per_quarter: u16, changes: &[(u64, u32)]) -> Result<Self, Refusal> {
        if pulses_per_quarter == 0 || pulses_per_quarter >= 1 << 15 {
            return Err(Refusal::OutOfRange("pulses for a quarter note"));
        }
        if changes.first().is_none_or(|c| c.0 != 0) || changes.windows(2).any(|w| w[1].0 <= w[0].0) {
            return Err(Refusal::OutOfOrder("tempo changes"));
        }
        // A microsecond is 705.6 ticks, so a tenth of a tick for each pulse of a quarter note divides every pulse.
        let parts_of_tick = 10 * u64::from(pulses_per_quarter);
        let mut out: Vec<(u64, u128, u64)> = Vec::with_capacity(changes.len());
        for (first, tempo) in changes {
            if !(1..1 << 24).contains(tempo) {
                return Err(Refusal::OutOfRange("tempo"));
            }
            let at = out.last().map_or(0, |(pulse, at, length)| at + u128::from(first - pulse) * u128::from(*length));
            if at > u128::from(MAX_TICK) * u128::from(parts_of_tick) {
                return Err(Refusal::OutOfRange("tick"));
            }
            out.push((*first, at, u64::from(*tempo) * (TICKS_PER_SECOND / 100_000)));
        }
        Ok(Self { parts_of_tick, changes: out })
    }
    /// The tick on which a pulse falls.
    ///
    /// # Errors
    /// As [`to_tick`].
    pub fn tick(&self, pulse: u64, rounding: Rounding) -> Result<u64, Refusal> {
        let (first, at, length) = self.changes[self.changes.partition_point(|c| c.0 <= pulse) - 1];
        let at = at + u128::from(pulse - first) * u128::from(length);
        within(divide(at, self.parts_of_tick.into(), rounding)?, MAX_TICK, "tick")
    }
    /// The pulse at a tick, by the rules of [`from_tick`].
    ///
    /// # Errors
    /// As [`from_tick`].
    pub fn pulse(&self, tick: u64, rounding: Rounding) -> Result<u64, Refusal> {
        let now = u128::from(within(tick.into(), MAX_TICK, "tick")?) * u128::from(self.parts_of_tick);
        let (first, at, length) = self.changes[self.changes.partition_point(|c| c.1 <= now) - 1];
        within(u128::from(first) + divide(now - at, length.into(), rounding)?, u64::MAX, "pulse")
    }
}

/// Reads a source's own clock as show time: `show = show_at + (reading − source_at) · num / den`.
#[derive(Clone, Copy, Debug)]
pub struct ClockMap {
    pub source_at: u64,
    pub show_at: u64,
    /// Show ticks for each `den` units of the source.
    pub num: u64,
    pub den: u64,
    /// Readings that the calibration covers, both included.
    pub valid: (u64, u64),
}

/// Show time of a reading. Its distance from `show_at` is rounded to the nearest tick, halves away from `show_at`.
///
/// # Errors
/// Outside the calibration, which is never extended, and before or after show time.
pub fn to_show(reading: u64, m: &ClockMap) -> Result<u64, Refusal> {
    if m.num == 0 || m.den == 0 || reading < m.valid.0 || reading > m.valid.1 {
        return Err(Refusal::OutOfRange("calibration"));
    }
    // Sign and size apart, so that a difference of 2^64 times a ratio of 2^64 still fits.
    let moved = divide(u128::from(reading.abs_diff(m.source_at)) * u128::from(m.num), m.den.into(), Rounding::Nearest)?;
    let at = u128::from(m.show_at);
    let show = if reading >= m.source_at { at.checked_add(moved) } else { at.checked_sub(moved) };
    within(show.ok_or(Refusal::OutOfRange("tick"))?, MAX_TICK, "tick")
}
