//! Exact amounts with a unit, for coordinates that people wrote down: `4 ft`, a scan at 300 dots per inch, a tick of a score.
//!
//! The same rules as `ml/src/scenographist_ml/dimensions/schema/number.py`, checked against the same cases in
//! `contracts/experience/dimensions/schema/cases.v1.json`. Geometry goes on with `f64` metres, see [`crate::Frame`].

use crate::{Code, Error, LengthUnit, Result};

/// A fraction in lowest terms. Neither number is above [`Ratio::LIMIT`], so that two of them multiply and add within an `i128`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Ratio {
    over: i128,
    under: i128,
}

impl Ratio {
    pub const LIMIT: i128 = 1_000_000_000_000_000_000;
    pub const ZERO: Ratio = Ratio { over: 0, under: 1 };

    /// Refuses a denominator of nothing or less, and more digits than can be carried exactly.
    pub fn new(over: i128, under: i128) -> Result<Ratio> {
        if under <= 0 {
            return Err(Error::new(Code::MalformedInput, "a fraction needs a denominator above nothing"));
        }
        let (mut a, mut b) = (over.unsigned_abs(), under.unsigned_abs());
        while b != 0 {
            (a, b) = (b, a % b);
        }
        // `under` is above nothing, so `a` is as well, and it is not above `under`.
        let shared = i128::try_from(a).unwrap_or(1);
        let out = Ratio { over: over / shared, under: under / shared };
        if out.over.unsigned_abs() > Self::LIMIT.unsigned_abs() || out.under > Self::LIMIT {
            return Err(Error::new(Code::OutOfBounds, "more digits than can be carried exactly"));
        }
        Ok(out)
    }

    /// Reads `-1.25` or `127/5000`. Refuses exponents, signs in front of a positive number, and words such as `NaN`.
    pub fn parse(text: &str) -> Result<Ratio> {
        let refused = || Error::new(Code::MalformedInput, "not a plain decimal or a fraction");
        let (sign, rest) = text.strip_prefix('-').map_or((1, text), |t| (-1, t));
        let digits = |t: &str, most: usize| -> Result<i128> {
            if t.is_empty() || t.len() > most || !t.bytes().all(|b| b.is_ascii_digit()) {
                return Err(refused());
            }
            t.parse().map_err(|_| refused())
        };
        let whole =
            |t: &str, most: usize| if t.len() > 1 && t.starts_with('0') { Err(refused()) } else { digits(t, most) };
        if let Some((over, under)) = rest.split_once('/') {
            if under == "0" {
                return Err(refused());
            }
            return Ratio::new(sign * whole(over, 18)?, whole(under, 19)?);
        }
        let Some((front, back)) = rest.split_once('.') else {
            return Ratio::new(sign * whole(rest, 18)?, 1);
        };
        let mut ten = 1;
        for _ in 0..back.len().min(18) {
            ten *= 10;
        }
        Ratio::new(sign * (whole(front, 18)? * ten + digits(back, 18)?), ten)
    }

    pub const fn over(self) -> i128 {
        self.over
    }
    pub const fn under(self) -> i128 {
        self.under
    }
    pub const fn is_whole(self) -> bool {
        self.under == 1
    }
    pub fn times(self, by: Ratio) -> Result<Ratio> {
        Ratio::new(self.over * by.over, self.under * by.under)
    }
    pub fn divided_by(self, by: Ratio) -> Result<Ratio> {
        let sign = by.over.signum();
        Ratio::new(self.over * by.under * sign, self.under * by.over * sign)
    }
    pub fn plus(self, other: Ratio) -> Result<Ratio> {
        Ratio::new(self.over * other.under + other.over * self.under, self.under * other.under)
    }
    pub fn minus(self, other: Ratio) -> Result<Ratio> {
        self.plus(other.negated())
    }
    #[must_use]
    pub const fn negated(self) -> Ratio {
        Ratio { over: -self.over, under: self.under }
    }
}

impl std::fmt::Display for Ratio {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.under == 1 { write!(f, "{}", self.over) } else { write!(f, "{}/{}", self.over, self.under) }
    }
}

/// What a number counts. A unit never turns into one of another kind.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Unit {
    Length(LengthUnit),
    /// The square of a length unit.
    Area(LengthUnit),
    Degree,
    Radian,
    Second,
    Millisecond,
    Minute,
    /// Of a clock whose rate has to be given, see [`seconds`].
    Tick,
    Sample,
    /// Of an image whose scale has to be given, see [`per_pixel`].
    Pixel,
    Count,
    /// A place in an order. The third stop is not three metres away.
    Step,
    /// A share, or a coordinate of a shape without a size.
    One,
}

impl Unit {
    /// `None` for a name that is not in the contract.
    pub fn named(name: &str) -> Option<Unit> {
        Some(match name {
            "deg" => Unit::Degree,
            "rad" => Unit::Radian,
            "s" => Unit::Second,
            "ms" => Unit::Millisecond,
            "min" => Unit::Minute,
            "tick" => Unit::Tick,
            "sample" => Unit::Sample,
            "px" => Unit::Pixel,
            "count" => Unit::Count,
            "step" => Unit::Step,
            "one" => Unit::One,
            _ => {
                let (length, area) = name.strip_suffix('2').map_or((name, false), |n| (n, true));
                let unit = LengthUnit::ALL.into_iter().find(|u| u.as_str() == length)?;
                if area { Unit::Area(unit) } else { Unit::Length(unit) }
            }
        })
    }

    /// Half a tick is not a time.
    const fn whole(self) -> bool {
        matches!(self, Unit::Tick | Unit::Sample | Unit::Count | Unit::Step)
    }

    /// How many of its kind's smallest step it is, and which kind.
    const fn size(self) -> (u8, i128) {
        match self {
            Unit::Length(u) => (0, u.tenth_millimetres() as i128),
            Unit::Area(u) => (1, u.tenth_millimetres() as i128 * u.tenth_millimetres() as i128),
            Unit::Degree | Unit::Radian => (2, 1),
            Unit::Millisecond => (3, 1),
            Unit::Second => (3, 1000),
            Unit::Minute => (3, 60_000),
            Unit::Tick => (4, 1),
            Unit::Sample => (5, 1),
            Unit::Pixel => (6, 1),
            Unit::Count => (7, 1),
            Unit::Step => (8, 1),
            Unit::One => (9, 1),
        }
    }
}

/// The same amount in another unit of its kind. Exact, except from or to radians: those are rounded to 1e-12, half to even.
pub fn convert(value: Ratio, unit: Unit, to: Unit) -> Result<Ratio> {
    let ((kind, from), (other, into)) = (unit.size(), to.size());
    if kind != other {
        return Err(Error::new(Code::UnitMismatch, format!("{unit:?} and {to:?} measure different things")));
    }
    if unit.whole() && !value.is_whole() {
        return Err(Error::new(Code::MalformedInput, format!("a {unit:?} can't be divided")));
    }
    match (unit, to) {
        (Unit::Radian, Unit::Degree) => rounded(value.over * 180 * PI.1, value.under * PI.0),
        (Unit::Degree, Unit::Radian) => rounded(value.over * PI.0, value.under * 180 * PI.1),
        _ => value.times(Ratio::new(from, into)?),
    }
}

/// Within 3e-20 of pi.
const PI: (i128, i128) = (21_053_343_141, 6_701_487_259);

/// `over / under` to 1e-12. In two steps of a million, because one of 1e12 would not fit.
fn rounded(over: i128, under: i128) -> Result<Ratio> {
    const MILLION: i128 = 1_000_000;
    let (sign, over) = (over.signum(), over.abs());
    let (mut whole, mut rest) = (over / under, over % under);
    for _ in 0..2 {
        if whole > Ratio::LIMIT {
            return Err(Error::new(Code::OutOfBounds, "more digits than can be carried exactly"));
        }
        whole = whole * MILLION + rest * MILLION / under;
        rest = rest * MILLION % under;
    }
    let up = match (rest * 2).cmp(&under) {
        std::cmp::Ordering::Less => 0,
        std::cmp::Ordering::Equal => whole % 2,
        std::cmp::Ordering::Greater => 1,
    };
    Ratio::new(sign * (whole + up), MILLION * MILLION)
}

fn forward(per_second: Ratio) -> Result<()> {
    if per_second.over > 0 { Ok(()) } else { Err(Error::new(Code::MalformedInput, "a clock has to run forward")) }
}

pub fn seconds(ticks: Ratio, per_second: Ratio) -> Result<Ratio> {
    forward(per_second)?;
    if !ticks.is_whole() {
        return Err(Error::new(Code::MalformedInput, "a tick can't be divided"));
    }
    ticks.divided_by(per_second)
}

/// Refuses a time between two ticks. Whoever wants the nearest one has to say so.
pub fn ticks(time: Ratio, per_second: Ratio) -> Result<Ratio> {
    forward(per_second)?;
    let at = time.times(per_second)?;
    if at.is_whole() { Ok(at) } else { Err(Error::new(Code::MalformedInput, "the time falls between two ticks")) }
}

/// Metres of paper that one pixel covers. Paper, not the room: the scale of the drawing comes after it.
pub fn per_pixel(dots_per_inch: Ratio) -> Result<Ratio> {
    if dots_per_inch.over <= 0 {
        return Err(Error::new(Code::MalformedInput, "a resolution has to be more than nothing"));
    }
    Ratio::new(254, 10_000)?.divided_by(dots_per_inch)
}

/// From a frame with `N` axes to its parent with `M`: turn by quarter turns or mirror, then scale, then move.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Step<const N: usize, const M: usize> {
    scale: Ratio,
    axes: [(usize, bool); N],
    origin: [Ratio; M],
}

impl<const N: usize, const M: usize> Step<N, M> {
    /// For each own axis, the number of the parent's axis and whether it runs against it.
    pub fn new(scale: Ratio, axes: [(usize, bool); N], origin: [Ratio; M]) -> Result<Self> {
        if scale.over <= 0 {
            return Err(Error::new(
                Code::MalformedInput,
                "a scale is more than nothing; a mirror is a sign on an axis",
            ));
        }
        for (i, (to, _)) in axes.iter().enumerate() {
            if *to >= M || axes[..i].iter().any(|(t, _)| t == to) {
                return Err(Error::new(Code::MalformedInput, "two axes on one, or on none, of the parent"));
            }
        }
        Ok(Step { scale, axes, origin })
    }

    pub fn up(&self, point: [Ratio; N]) -> Result<[Ratio; M]> {
        let mut out = self.origin;
        for ((to, against), at) in self.axes.iter().zip(point) {
            let along = at.times(self.scale)?;
            out[*to] = out[*to].plus(if *against { along.negated() } else { along })?;
        }
        Ok(out)
    }

    /// Refuses a point outside the plane of a flat frame, instead of dropping what doesn't fit.
    pub fn down(&self, point: [Ratio; M]) -> Result<[Ratio; N]> {
        for (i, (at, plane)) in point.iter().zip(&self.origin).enumerate() {
            if at != plane && !self.axes.iter().any(|(to, _)| *to == i) {
                return Err(Error::new(Code::OutOfBounds, "the place is not in this drawing"));
            }
        }
        let mut out = [Ratio::ZERO; N];
        for (own, (to, against)) in out.iter_mut().zip(&self.axes) {
            let along = point[*to].minus(self.origin[*to])?.divided_by(self.scale)?;
            *own = if *against { along.negated() } else { along };
        }
        Ok(out)
    }

    /// Whether the frame shows its parent as in a mirror. `None` for a flat frame in space: that depends on the side one looks from.
    pub fn mirrors(&self) -> Option<bool> {
        if N != M {
            return None;
        }
        let swaps =
            (0..N).flat_map(|j| (0..j).map(move |i| (i, j))).filter(|&(i, j)| self.axes[i].0 > self.axes[j].0).count();
        Some((swaps + self.axes.iter().filter(|(_, against)| *against).count()) % 2 == 1)
    }
}
