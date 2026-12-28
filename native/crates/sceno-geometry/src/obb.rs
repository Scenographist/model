//! Boxes that are turned. Unlike the mesh questions, these answers are rounded, and a band around "touching" says so.

use crate::transform::{M3, apply, dot};
use crate::{Aabb, Affine};
use sceno_types::P3;

/// Relative to the size of the coordinates. The same band as in `src/spatial/geometry/bounds.ts`.
pub const BAND: f64 = 1e-12;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Obb {
    pub centre: P3,
    pub half: P3,
    /// Columns are the directions of the sides. They are at right angles and have length 1.
    pub rotation: M3,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Gap {
    /// The shortest distance, and a point of each box where it is reached.
    Apart {
        distance: f64,
        points: [P3; 2],
    },
    /// Closer to touching than the numbers can decide.
    Touching,
    Overlapping,
}

fn sub(a: &P3, b: &P3) -> P3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn along(a: &P3, t: f64, d: &P3) -> P3 {
    [a[0] + t * d[0], a[1] + t * d[1], a[2] + t * d[2]]
}
fn cross(u: &P3, v: &P3) -> P3 {
    [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
}
impl Obb {
    fn axis(&self, k: usize) -> P3 {
        [self.rotation[0][k], self.rotation[1][k], self.rotation[2][k]]
    }
    pub fn corners(&self) -> [P3; 8] {
        [0, 1, 2, 3, 4, 5, 6, 7].map(|i: usize| {
            let r =
                apply(&self.rotation, &[0, 1, 2].map(|k| if i >> k & 1 == 1 { self.half[k] } else { -self.half[k] }));
            along(&self.centre, 1.0, &r)
        })
    }
    pub fn bounds(&self) -> Aabb {
        let half = self.half;
        Affine { linear: self.rotation, origin: self.centre }.bounds(&Aabb { min: half.map(|x| -x), max: half })
    }
    /// The point of the box that is closest to `p`.
    pub fn closest(&self, p: &P3) -> P3 {
        let d = sub(p, &self.centre);
        (0..3).fold(self.centre, |q, k| {
            let a = self.axis(k);
            along(&q, dot(&d, &a).clamp(-self.half[k], self.half[k]), &a)
        })
    }
    /// The widest gap along the 15 directions that can separate two boxes. Positive proves them apart, negative that they overlap.
    pub fn separation(&self, o: &Obb) -> f64 {
        let d = sub(&o.centre, &self.centre);
        let (a, b) = ([0, 1, 2].map(|k| self.axis(k)), [0, 1, 2].map(|k| o.axis(k)));
        let reach = |half: &P3, axes: &[P3; 3], u: &P3| (0..3).map(|k| half[k] * dot(&axes[k], u).abs()).sum::<f64>();
        let edges = a.iter().flat_map(|u| b.iter().map(|v| cross(u, v)));
        a.iter().chain(&b).copied().chain(edges).fold(f64::NEG_INFINITY, |best, n| {
            let l = dot(&n, &n).sqrt();
            // Parallel sides give no direction of their own; those of the faces cover them.
            if l < 1e-9 {
                return best;
            }
            let u = n.map(|x| x / l);
            best.max(dot(&d, &u).abs() - reach(&self.half, &a, &u) - reach(&o.half, &b, &u))
        })
    }
    pub fn gap(&self, o: &Obb) -> Gap {
        let size = [self, o].iter().flat_map(|b| b.centre.iter().chain(&b.half)).fold(1.0f64, |m, x| m.max(x.abs()));
        let s = self.separation(o);
        if s < -BAND * size {
            return Gap::Overlapping;
        }
        if s <= BAND * size {
            return Gap::Touching;
        }
        // Two bodies with flat sides are closest at a corner of one, or between a side of each.
        let (a, b) = (self.corners(), o.corners());
        let mut best = (f64::INFINITY, [[0.0; 3]; 2]);
        let mut offer = |p: P3, q: P3| {
            let d = sub(&p, &q);
            let d = dot(&d, &d);
            if d < best.0 {
                best = (d, [p, q]);
            }
        };
        a.iter().for_each(|p| offer(*p, o.closest(p)));
        b.iter().for_each(|q| offer(self.closest(q), *q));
        for e in edges() {
            for f in edges() {
                if let Some((p, q)) = between(&a[e.0], &a[e.1], &b[f.0], &b[f.1]) {
                    offer(p, q);
                }
            }
        }
        Gap::Apart { distance: best.0.sqrt(), points: best.1 }
    }
}
/// Pairs of corner numbers that differ in one bit.
fn edges() -> impl Iterator<Item = (usize, usize)> {
    (0..8usize).flat_map(|i| [1, 2, 4].into_iter().filter(move |b| i & b == 0).map(move |b| (i, i | b)))
}
/// The closest points of two segments, if both lie between the ends. At an end, a corner is closest and was offered
/// already; the same holds for parallel segments.
fn between(p: &P3, p2: &P3, q: &P3, q2: &P3) -> Option<(P3, P3)> {
    let (u, v, w) = (sub(p2, p), sub(q2, q), sub(p, q));
    let (a, b, e, c, f) = (dot(&u, &u), dot(&u, &v), dot(&v, &v), dot(&u, &w), dot(&v, &w));
    let d = a * e - b * b;
    if d <= 1e-14 * a * e {
        return None;
    }
    let (s, t) = ((b * f - c * e) / d, (a * f - b * c) / d);
    let inside = |x: f64| (0.0..=1.0).contains(&x);
    (inside(s) && inside(t)).then(|| (along(p, s, &u), along(q, t, &v)))
}
