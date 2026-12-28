//! On which side? Exact for every finite `f64`.
//!
//! First the determinant in plain `f64` with Shewchuk's bound for its error
//! ("Adaptive Precision Floating-Point Arithmetic and Fast Robust Geometric
//! Predicates", 1997, stage A). When the bound does not decide, whole numbers do.

use crate::big::{Big, common, det, sub3};
use sceno_types::{Code, Error, P2, P3, Result};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[repr(i8)]
pub enum Sign {
    Negative = -1,
    Zero = 0,
    Positive = 1,
}
impl Sign {
    pub const fn flip(self) -> Sign {
        match self {
            Sign::Negative => Sign::Positive,
            Sign::Zero => Sign::Zero,
            Sign::Positive => Sign::Negative,
        }
    }
    pub(crate) fn of(x: f64) -> Sign {
        if x > 0.0 {
            Sign::Positive
        } else if x < 0.0 {
            Sign::Negative
        } else {
            Sign::Zero
        }
    }
}

/// Half the distance from 1 to the next `f64`.
const U: f64 = f64::EPSILON / 2.0;
const CCW_BOUND_A: f64 = (3.0 + 16.0 * U) * U;
const O3D_BOUND_A: f64 = (7.0 + 56.0 * U) * U;
/// The bounds count relative errors. Below this a product can lose bits to underflow as well, so whole numbers decide.
const UNDERFLOW: f64 = 1e-280;

fn finite(xs: &[&[f64]]) -> Result<()> {
    if xs.iter().any(|p| p.iter().any(|x| !x.is_finite())) {
        return Err(Error::new(Code::NonFinite, "a point has a coordinate that is no number"));
    }
    Ok(())
}
/// Positive when a, b, c turn anticlockwise, zero when they are on one line.
pub fn orient2d(a: P2, b: P2, c: P2) -> Result<Sign> {
    finite(&[&a, &b, &c])?;
    Ok(sign2(a, b, c))
}
/// The sign of `((b − a) × (c − a)) · (d − a)`: positive when `d` is on the side from which a, b, c turn anticlockwise.
pub fn orient3d(a: P3, b: P3, c: P3, d: P3) -> Result<Sign> {
    finite(&[&a, &b, &c, &d])?;
    Ok(sign3(&a, &b, &c, &d))
}

/// [`orient2d`] for points that are known to be finite.
#[inline]
pub(crate) fn sign2(a: P2, b: P2, c: P2) -> Sign {
    let left = (b[0] - a[0]) * (c[1] - a[1]);
    let right = (b[1] - a[1]) * (c[0] - a[0]);
    let d = left - right;
    if d.abs() > CCW_BOUND_A * (left.abs() + right.abs()) + UNDERFLOW {
        return Sign::of(d);
    }
    exact2(a, b, c)
}
#[cold]
fn exact2(a: P2, b: P2, c: P2) -> Sign {
    // A difference is zero only for equal numbers, so this is exact.
    if (b[0] == a[0] && c[0] == a[0]) || (b[1] == a[1] && c[1] == a[1]) || a == b || a == c || b == c {
        return Sign::Zero;
    }
    let unit = common([a, b, c].into_iter().flatten());
    let p = |p: P2| p.map(|x| Big::of(x, unit));
    let (a, b, c) = (p(a), p(b), p(c));
    b[0].sub(&a[0]).mul(&c[1].sub(&a[1])).sub(&b[1].sub(&a[1]).mul(&c[0].sub(&a[0]))).sign()
}

/// [`orient3d`] for points that are known to be finite.
#[inline]
pub(crate) fn sign3(a: &P3, b: &P3, c: &P3, d: &P3) -> Sign {
    let (ux, uy, uz) = (b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    let (vx, vy, vz) = (c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    let (wx, wy, wz) = (d[0] - a[0], d[1] - a[1], d[2] - a[2]);
    let (p, q) = (uy * vz, uz * vy);
    let (r, s) = (uz * vx, ux * vz);
    let (t, v) = (ux * vy, uy * vx);
    let sum = wx * (p - q) + wy * (r - s) + wz * (t - v);
    let permanent = (p.abs() + q.abs()) * wx.abs() + (r.abs() + s.abs()) * wy.abs() + (t.abs() + v.abs()) * wz.abs();
    // What a product lost to underflow is multiplied by a third number, which can be huge.
    if sum.abs() > O3D_BOUND_A * permanent + UNDERFLOW * (1.0 + wx.abs() + wy.abs() + wz.abs()) {
        return Sign::of(sum);
    }
    exact3(a, b, c, d)
}
#[cold]
fn exact3(a: &P3, b: &P3, c: &P3, d: &P3) -> Sign {
    // Flat along an axis, or two equal points: both are common, and exact without long numbers.
    if (0..3).any(|k| b[k] == a[k] && c[k] == a[k] && d[k] == a[k])
        || [(a, b), (a, c), (a, d), (b, c), (b, d), (c, d)].iter().any(|(p, q)| p == q)
    {
        return Sign::Zero;
    }
    let unit = common([a, b, c, d].into_iter().flatten().copied());
    let p = |p: &P3| p.map(|x| Big::of(x, unit));
    let a = p(a);
    det(&sub3(&p(d), &a), &sub3(&p(b), &a), &sub3(&p(c), &a)).sign()
}

/// The three signs of `(b − a) × (c − a)`.
pub(crate) fn normal(a: &P3, b: &P3, c: &P3) -> [Sign; 3] {
    [[1, 2], [2, 0], [0, 1]].map(|[i, j]| sign2([a[i], a[j]], [b[i], b[j]], [c[i], c[j]]))
}
/// The three corners are exactly on one line.
pub(crate) fn collinear(a: &P3, b: &P3, c: &P3) -> bool {
    // Seen along one axis at least, nearly every triangle clearly has an area.
    let clear = [[1, 2], [2, 0], [0, 1]].iter().any(|[i, j]| {
        let left = (b[*i] - a[*i]) * (c[*j] - a[*j]);
        let right = (b[*j] - a[*j]) * (c[*i] - a[*i]);
        (left - right).abs() > CCW_BOUND_A * (left.abs() + right.abs()) + UNDERFLOW
    });
    !clear && normal(a, b, c) == [Sign::Zero; 3]
}

/// Whether two closed segments in the plane have a point in common.
pub(crate) fn segments_meet(a: P2, b: P2, c: P2, d: P2) -> bool {
    let s = [sign2(c, d, a), sign2(c, d, b), sign2(a, b, c), sign2(a, b, d)];
    let on = |s: Sign, p: P2, q: P2, x: P2| {
        s == Sign::Zero && (0..2).all(|k| p[k].min(q[k]) <= x[k] && x[k] <= p[k].max(q[k]))
    };
    let across = |s: Sign, t: Sign| s != Sign::Zero && s == t.flip();
    (across(s[0], s[1]) && across(s[2], s[3]))
        || on(s[0], c, d, a)
        || on(s[1], c, d, b)
        || on(s[2], a, b, c)
        || on(s[3], a, b, d)
}

fn mixed(s: [Sign; 3]) -> bool {
    s.contains(&Sign::Positive) && s.contains(&Sign::Negative)
}
/// Whether a closed segment and a closed triangle have a point in common. One in the plane of the other counts too.
/// A triangle on one line has none.
pub fn segment_meets_triangle(p: &P3, q: &P3, [a, b, c]: [&P3; 3]) -> bool {
    let (sp, sq) = (sign3(a, b, c, p), sign3(a, b, c, q));
    if sp != Sign::Zero && sp == sq {
        return false;
    }
    if sp == Sign::Zero && sq == Sign::Zero {
        let Some(axis) = normal(a, b, c).iter().position(|s| *s != Sign::Zero) else { return false };
        let flat = |x: &P3| [x[(axis + 1) % 3], x[(axis + 2) % 3]];
        let (p, q, t) = (flat(p), flat(q), [flat(a), flat(b), flat(c)]);
        let turns = [0, 1, 2].map(|i| sign2(t[i], t[(i + 1) % 3], p));
        return !mixed(turns) || (0..3).any(|i| segments_meet(p, q, t[i], t[(i + 1) % 3]));
    }
    !mixed([sign3(p, q, a, b), sign3(p, q, b, c), sign3(p, q, c, a)])
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Points o, o + 3d and o + 5d in whole numbers. Their differences need more bits than an `f64` has, so every
    /// determinant comes out as some number other than zero.
    #[test]
    fn three_points_on_a_line_stay_there_when_their_differences_round() {
        #[rustfmt::skip]
        let lines: [[P3; 3]; 4] = [
            [[-7175108826941596.0, -6339399281377192.0, -6879776816713490.0], [-1345779969506275.0, -605623413924901.0, -3274583859712670.0], [2540439268783939.0, 3216893831043293.0, -871121888378790.0]],
            [[-6417264640483705.0, -8260983948865209.0, -6680514019666055.0], [-1041771642116260.0, -2670626709988434.0, -1208963726850926.0], [2541890356795370.0, 1056278115929416.0, 2438736468359160.0]],
            [[-6046627572517678.0, -5342411181155532.0, -5875734672150908.0], [-1857900422064478.0, 159710804727033.0, -215832919079705.0], [934584344904322.0, 3827792128648743.0, 3557434916301097.0]],
            [[-7160585402027080.0, -4679785369807955.0, -4580690461228544.0], [-776959330663471.0, 1104329954306140.0, -614595591390245.0], [3478791383578935.0, 4960406837048870.0, 2029467655168621.0]],
        ];
        for [a, b, c] in &lines {
            for (i, j) in [(1, 2), (2, 0), (0, 1)] {
                assert!((b[i] - a[i]) * (c[j] - a[j]) != (b[j] - a[j]) * (c[i] - a[i]));
            }
            assert!(collinear(a, b, c) && collinear(c, a, b));
            assert!(!collinear(a, b, &[c[0], c[1], c[2].next_up()]));
        }
    }
}
