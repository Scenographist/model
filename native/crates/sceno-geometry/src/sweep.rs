//! A box, or a point, that moves along a straight line. Whether it meets something is exact; when it does is rounded.

use crate::Aabb;
use crate::big::{Big, common};
use crate::predicates::{Sign, segment_meets_triangle, sign2, sign3};
use crate::volume::two_sum;
use sceno_types::{Code, Error, MAX_COORDINATE_M, P3, Result, check_point};
use std::cmp::Ordering;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Contact {
    /// When they first meet, counted in lengths of the motion. Within three units in the last place.
    pub t: f64,
    /// They touch, and their insides never meet.
    pub grazing: bool,
}
/// A box that moves by `motion`, from `t = 0` to `t = far`. A ray is a box without size.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sweep {
    moving: Aabb,
    motion: P3,
    far: f64,
}
/// The time `(a - b) / v`, kept in its parts.
#[derive(Clone, Copy)]
struct Time {
    a: f64,
    b: f64,
    v: f64,
}
impl Time {
    /// The difference and the quotient are both rounded once, so the relative error is below 2u + 4u².
    #[inline]
    fn near(&self) -> f64 {
        (self.a - self.b) / self.v
    }
    fn cmp(&self, o: &Time) -> Ordering {
        let (p, q) = (self.near(), o.near());
        let d = p - q;
        if d.abs() > 4.0 * f64::EPSILON * (p.abs() + q.abs()) + 1e-300 && d.is_finite() {
            return d.total_cmp(&0.0);
        }
        let unit = common([self.a, self.b, self.v, o.a, o.b, o.v]);
        let big = |x: f64| Big::of(x, unit);
        let left = big(self.a).sub(&big(self.b)).mul(&big(o.v));
        let right = big(o.a).sub(&big(o.b)).mul(&big(self.v));
        let sign = left.sub(&right).sign();
        match if (self.v < 0.0) == (o.v < 0.0) { sign } else { sign.flip() } {
            Sign::Negative => Ordering::Less,
            Sign::Zero => Ordering::Equal,
            Sign::Positive => Ordering::Greater,
        }
    }
}
impl Sweep {
    pub fn new(moving: Aabb, motion: P3, far: f64) -> Result<Sweep> {
        let m = Aabb::new(moving.min, moving.max)?;
        check_point(&m.min, 0)?;
        check_point(&m.max, 1)?;
        // Between two points within 10 km lie up to 20 km.
        if motion.iter().any(|x| x.is_nan() || x.abs() > 2.0 * MAX_COORDINATE_M) {
            let code = if motion.iter().all(|x| x.is_finite()) { Code::OutOfBounds } else { Code::NonFinite };
            return Err(Error::new(code, format!("a motion by {motion:?}")));
        }
        if !far.is_finite() {
            return Err(Error::new(Code::NonFinite, format!("a motion ends at {far}")));
        }
        if far < 0.0 {
            return Err(Error::malformed(format!("a motion ends at {far}, before it starts")));
        }
        // Without time to move, it is a box that stands still.
        let (motion, far) = if far == 0.0 { ([0.0; 3], 1.0) } else { (motion, far) };
        Ok(Sweep { moving, motion, far })
    }
    /// The same motion of a box that is larger by `by` on every side. It may stick out of the allowed range.
    pub fn grown(self, by: f64) -> Sweep {
        if by == 0.0 { self } else { Sweep { moving: self.moving.grow(by), ..self } }
    }
    pub fn ray(origin: P3, direction: P3, far: f64) -> Result<Sweep> {
        Sweep::new(Aabb { min: origin, max: origin }, direction, far)
    }
    pub fn segment(from: P3, to: P3) -> Result<Sweep> {
        Sweep::ray(from, [0, 1, 2].map(|k| to[k] - from[k]), 1.0)
    }
    /// When the box is between the two faces of `b` that are square to axis `k`.
    #[inline]
    fn times(&self, b: &Aabb, k: usize) -> (Time, Time) {
        let v = self.motion[k];
        let first = Time { a: b.min[k], b: self.moving.max[k], v };
        let last = Time { a: b.max[k], b: self.moving.min[k], v };
        if v > 0.0 { (first, last) } else { (last, first) }
    }
    /// `None` if it surely misses the box and everything in it. Else nothing in the box is met before this time.
    #[inline]
    pub fn earliest(&self, b: &Aabb) -> Option<f64> {
        let (mut enter, mut exit) = (0.0f64, self.far);
        for k in 0..3 {
            if self.motion[k] == 0.0 {
                if self.moving.min[k] > b.max[k] || b.min[k] > self.moving.max[k] {
                    return None;
                }
                continue;
            }
            let (s, t) = self.times(b, k);
            // The same steps as for a box inside this one, so its time is not earlier, rounding included.
            // `f64::max` may give -0 for 0 and -0, and then the same time would not sort as the same.
            let (s, t) = (s.near(), t.near());
            if s > enter {
                enter = s;
            }
            if t < exit {
                exit = t;
            }
        }
        let slack = 4.0 * f64::EPSILON * (enter.abs() + exit.abs()) + 1e-300;
        // Infinite times are not decided here.
        let clear = enter > exit + slack;
        // Rounding can put the start of a contact behind the end of the motion.
        (!clear).then_some(if enter < self.far { enter } else { self.far })
    }
    /// Whether it meets the box. This is exact for the numbers as given.
    pub fn meets(&self, b: &Aabb) -> Option<Contact> {
        // The largest of the rounded times, so that it is never before the bound of a box around this one.
        let t = self.earliest(b)?;
        let (mut enter, mut exit) = (Time { a: 0.0, b: 0.0, v: 1.0 }, Time { a: self.far, b: 0.0, v: 1.0 });
        let mut inside = true;
        for k in 0..3 {
            if self.motion[k] == 0.0 {
                // They slide along each other, or one of them is flat here.
                inside &= self.moving.min[k] < b.max[k] && b.min[k] < self.moving.max[k];
                continue;
            }
            let (s, t) = self.times(b, k);
            if s.cmp(&enter).is_gt() {
                enter = s;
            }
            if t.cmp(&exit).is_lt() {
                exit = t;
            }
        }
        match enter.cmp(&exit) {
            Ordering::Greater => None,
            o => Some(Contact { t, grazing: !inside || o.is_eq() }),
        }
    }
}

/// Where the segment from `p` to `q` first meets a triangle: 0 at `p` and 1 at `q`. Whether it does is exact.
pub fn segment_hits_triangle(p: &P3, q: &P3, t: [&P3; 3]) -> Option<f64> {
    if !segment_meets_triangle(p, q, t) {
        return None;
    }
    let [a, b, c] = t;
    let from = |x: &P3| [0, 1, 2].map(|k| two_sum(x[k], -a[k]));
    let (u, v) = (from(b), from(c));
    let n = [0, 1, 2].map(|k| {
        let (i, j) = ((k + 1) % 3, (k + 2) % 3);
        u[i].mul(v[j]).sub(u[j].mul(v[i]))
    });
    let height = |x: &P3| {
        let d = from(x);
        n[0].mul(d[0]).add(n[1].mul(d[1])).add(n[2].mul(d[2])).0
    };
    let flat = sign3(a, b, c, p) == Sign::Zero && sign3(a, b, c, q) == Sign::Zero;
    if !flat {
        let (s, e) = (height(p), height(q));
        return Some(if s == e { 0.0 } else { (s / (s - e)).clamp(0.0, 1.0) });
    }
    // In one plane: at the start if that is inside, else at the first side.
    let axis = (0..3).fold(0, |m, k| if n[k].0.abs() > n[m].0.abs() { k } else { m });
    let on = |x: &P3| [x[(axis + 1) % 3], x[(axis + 2) % 3]];
    let (p, q, t) = (on(p), on(q), [on(a), on(b), on(c)]);
    let turns = [0, 1, 2].map(|i| sign2(t[i], t[(i + 1) % 3], p));
    if !(turns.contains(&Sign::Positive) && turns.contains(&Sign::Negative)) {
        return Some(0.0);
    }
    let d = [q[0] - p[0], q[1] - p[1]];
    let mut first = 1.0f64;
    for i in 0..3 {
        let (s, e) = (t[i], t[(i + 1) % 3]);
        let sides = (sign2(s, e, p), sign2(s, e, q));
        if sides == (Sign::Zero, Sign::Zero) {
            // Along this side: at the nearer end. Both lie ahead, because it is met and `p` is outside.
            let k = usize::from(d[1].abs() > d[0].abs());
            for x in [s, e] {
                first = first.min((x[k] - p[k]) / d[k]);
            }
        } else if sides.0 != sides.1 && sign2(p, q, s) != sign2(p, q, e) {
            let from = |x: [f64; 2]| [0, 1].map(|k| two_sum(x[k], -s[k]));
            let side = from(e);
            let up = |x: [f64; 2]| {
                let x = from(x);
                side[0].mul(x[1]).sub(side[1].mul(x[0])).0
            };
            let (x, y) = (up(p), up(q));
            if x != y {
                first = first.min((x / (x - y)).clamp(0.0, 1.0));
            }
        }
    }
    Some(first)
}
