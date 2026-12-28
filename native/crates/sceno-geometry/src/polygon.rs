//! Simple polygons on a plane: what they contain, whether they overlap, and how far apart they are.
//!
//! Containment and overlap are exact for the corners as given. Distances are `f64`.

use crate::predicates::{Sign, segments_meet, sign2};
use sceno_types::{Error, Limits, P2, Result, check_point};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Location {
    Inside,
    Boundary,
    Outside,
}

/// A simple polygon, corners anticlockwise. Straight corners are allowed.
#[derive(Clone, Debug, PartialEq)]
pub struct Polygon {
    points: Vec<P2>,
    /// Convex parts that make up the whole, as corner numbers. A moved copy shares them.
    pieces: Arc<Vec<Vec<u16>>>,
    pub min: P2,
    pub max: P2,
}

pub(crate) fn on_segment(p: P2, a: P2, b: P2) -> bool {
    sign2(a, b, p) == Sign::Zero && (0..2).all(|k| a[k].min(b[k]) <= p[k] && p[k] <= a[k].max(b[k]))
}
fn hull(points: &[P2]) -> (P2, P2) {
    points.iter().fold(([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]), |(lo, hi), p| {
        ([0, 1].map(|k| lo[k].min(p[k])), [0, 1].map(|k| hi[k].max(p[k])))
    })
}
/// The nearest whole nanometre, as the number that its decimals give. `0.4 + 0.2` and `3 in` are not quite 0.6 and
/// 0.0762, and without this two things that touch would overlap by 1e-16 m.
pub fn nano(x: f64) -> f64 {
    (x * 1e9).round() / 1e9
}
pub fn distance(a: P2, b: P2) -> f64 {
    let (x, y) = (a[0] - b[0], a[1] - b[1]);
    (x * x + y * y).sqrt()
}
/// The point of a segment that is nearest to `p`, and how far away it is.
#[inline]
pub fn point_segment(p: P2, a: P2, b: P2) -> (f64, P2) {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let l2 = dx * dx + dy * dy;
    let t = if l2 > 0.0 { (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
    let on = [a[0] + t * dx, a[1] + t * dy];
    (distance(p, on), on)
}
/// How near a segment comes to another, and the point of the first where it does.
pub fn segment_segment(a: P2, b: P2, c: P2, d: P2) -> (f64, P2) {
    if segments_meet(a, b, c, d) {
        let (r, s) = ([b[0] - a[0], b[1] - a[1]], [d[0] - c[0], d[1] - c[1]]);
        let den = r[0] * s[1] - r[1] * s[0];
        let t = (((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den).clamp(0.0, 1.0);
        let shared =
            [a, b].into_iter().find(|p| on_segment(*p, c, d)).or([c, d].into_iter().find(|p| on_segment(*p, a, b)));
        return (0.0, shared.unwrap_or([a[0] + t * r[0], a[1] + t * r[1]]));
    }
    let ends =
        [(point_segment(a, c, d).0, a), (point_segment(b, c, d).0, b), point_segment(c, a, b), point_segment(d, a, b)];
    ends.into_iter().fold((f64::INFINITY, a), |m, x| if x.0 < m.0 { x } else { m })
}

impl Polygon {
    pub const MAX_CORNERS: usize = 1024;

    /// Refuses a ring that crosses or touches itself, repeats a corner or has no area.
    pub fn new(mut points: Vec<P2>, what: &str) -> Result<Polygon> {
        let n = points.len();
        Limits::check("corners", n, Self::MAX_CORNERS)?;
        let bad = |why: &str| Error::malformed(format!("the outline of {what} {why}"));
        if n < 3 {
            return Err(bad("has fewer than three corners"));
        }
        for (i, p) in points.iter().enumerate() {
            check_point(p, i)?;
        }
        for i in 0..n {
            let (a, b, c) = (points[i], points[(i + 1) % n], points[(i + 2) % n]);
            if a == b {
                return Err(bad("repeats a corner"));
            }
            if sign2(a, b, c) == Sign::Zero && (on_segment(c, a, b) || on_segment(a, b, c)) {
                return Err(bad("turns back on itself"));
            }
            for j in i + 2..n {
                if (i, j) != (0, n - 1) && segments_meet(a, b, points[j], points[(j + 1) % n]) {
                    return Err(bad("meets itself"));
                }
            }
        }
        // The first corner by x, then y, is a real corner: the ring turns there the way it runs.
        let first = (0..n).fold(0, |m, i| if points[i] < points[m] { i } else { m });
        if sign2(points[(first + n - 1) % n], points[first], points[(first + 1) % n]) == Sign::Negative {
            points.reverse();
        }
        let pieces = Arc::new(split(&points).ok_or_else(|| bad("cannot be split"))?);
        let (min, max) = hull(&points);
        Ok(Polygon { points, pieces, min, max })
    }
    pub fn points(&self) -> &[P2] {
        &self.points
    }
    pub fn is_convex(&self) -> bool {
        self.pieces.len() == 1
    }
    /// Every corner plus `by`, to whole nanometres.
    pub fn moved(&self, by: P2) -> Polygon {
        let points: Vec<P2> = self.points.iter().map(|p| [nano(p[0] + by[0]), nano(p[1] + by[1])]).collect();
        let (min, max) = hull(&points);
        Polygon { points, pieces: self.pieces.clone(), min, max }
    }
    pub fn edges(&self) -> impl Iterator<Item = (P2, P2)> + '_ {
        let n = self.points.len();
        (0..n).map(move |i| (self.points[i], self.points[(i + 1) % n]))
    }
    /// The middle of the box around it.
    pub fn centre(&self) -> P2 {
        [0, 1].map(|k| (self.min[k] + self.max[k]) / 2.0)
    }
    pub fn size(&self, k: usize) -> f64 {
        self.max[k] - self.min[k]
    }
    pub fn locate(&self, p: P2) -> Location {
        if (0..2).any(|k| p[k] < self.min[k] || p[k] > self.max[k]) {
            return Location::Outside;
        }
        let mut inside = false;
        for (a, b) in self.edges() {
            if on_segment(p, a, b) {
                return Location::Boundary;
            }
            // Half open in y, so that a corner on the ray counts once.
            if (a[1] > p[1]) != (b[1] > p[1]) {
                let up = if b[1] > a[1] { Sign::Positive } else { Sign::Negative };
                inside ^= sign2(a, b, p) == up;
            }
        }
        if inside { Location::Inside } else { Location::Outside }
    }
    /// Whether the insides have a point in common. Touching is not overlapping.
    pub fn overlaps(&self, o: &Polygon) -> bool {
        if (0..2).any(|k| self.min[k] >= o.max[k] || o.min[k] >= self.max[k]) {
            return false;
        }
        self.pieces.iter().any(|p| o.pieces.iter().any(|q| !(self.apart(p, o, q) || o.apart(q, self, p))))
    }
    /// An edge of this convex piece has the other one on its far side.
    fn apart(&self, piece: &[u16], o: &Polygon, other: &[u16]) -> bool {
        self.sides(piece).any(|(a, b)| other.iter().all(|i| sign2(a, b, o.points[*i as usize]) != Sign::Positive))
    }
    fn sides<'a>(&'a self, piece: &'a [u16]) -> impl Iterator<Item = (P2, P2)> + 'a {
        (0..piece.len())
            .map(move |i| (self.points[piece[i] as usize], self.points[piece[(i + 1) % piece.len()] as usize]))
    }
    /// Whether it lies in the zone. It may touch the edge of the zone.
    pub fn within(&self, zone: &Polygon) -> bool {
        if (0..2).any(|k| self.min[k] < zone.min[k] || self.max[k] > zone.max[k]) {
            return false;
        }
        if zone.is_convex() {
            return zone.edges().all(|(a, b)| self.points.iter().all(|p| sign2(a, b, *p) != Sign::Negative));
        }
        // No edge of the zone runs through a piece, so each piece is wholly in or wholly out.
        self.pieces.iter().all(|piece| {
            let sum = piece.iter().map(|i| self.points[*i as usize]).fold([0.0; 2], |s, p| [s[0] + p[0], s[1] + p[1]]);
            let middle = sum.map(|x| x / piece.len() as f64);
            zone.locate(middle) != Location::Outside && zone.edges().all(|(u, v)| !self.enters(piece, u, v))
        })
    }
    /// Whether a segment runs through the inside of a convex piece.
    fn enters(&self, piece: &[u16], u: P2, v: P2) -> bool {
        let beside = self.sides(piece).any(|(a, b)| [u, v].iter().all(|p| sign2(a, b, *p) != Sign::Positive));
        let one_side = |s: Sign| piece.iter().all(|i| sign2(u, v, self.points[*i as usize]) != s);
        !(beside || one_side(Sign::Positive) || one_side(Sign::Negative))
    }
    /// It leaves the zone by more than `by`, seen at a corner of either. `false` proves nothing.
    pub fn sticks_out(&self, zone: &Polygon, by: f64) -> bool {
        let deep =
            |p: P2| self.locate(p) == Location::Inside && self.edges().all(|(a, b)| point_segment(p, a, b).0 > by);
        self.points.iter().any(|p| zone.distance(*p) > by) || zone.points.iter().any(|p| deep(*p))
    }
    /// Zero inside.
    pub fn distance(&self, p: P2) -> f64 {
        if self.locate(p) != Location::Outside {
            return 0.0;
        }
        self.edges().fold(f64::INFINITY, |d, (a, b)| d.min(point_segment(p, a, b).0))
    }
    /// How near a segment comes, and the point of the segment where it does. Zero if any of it is inside.
    pub fn segment_distance(&self, a: P2, b: P2) -> (f64, P2) {
        if let Some(p) = [a, b].into_iter().find(|p| self.locate(*p) != Location::Outside) {
            return (0.0, p);
        }
        self.edges()
            .map(|(c, d)| segment_segment(a, b, c, d))
            .fold((f64::INFINITY, a), |m, x| if x.0 < m.0 { x } else { m })
    }
    /// The free distance between two polygons, 0 if they touch or overlap.
    pub fn gap(&self, o: &Polygon) -> f64 {
        if self.overlaps(o) {
            return 0.0;
        }
        self.edges()
            .fold(f64::INFINITY, |d, (a, b)| o.edges().fold(d, |d, (u, v)| d.min(segment_segment(a, b, u, v).0)))
    }
}

/// Convex parts of a simple ring that runs anticlockwise: itself, or triangles cut off one after the other.
fn split(p: &[P2]) -> Option<Vec<Vec<u16>>> {
    let n = p.len();
    let mut left: Vec<u16> = (0..n as u16).collect();
    if (0..n).all(|i| sign2(p[i], p[(i + 1) % n], p[(i + 2) % n]) != Sign::Negative) {
        return Some(vec![left]);
    }
    let mut out = Vec::with_capacity(n - 2);
    while left.len() > 3 {
        let m = left.len();
        let ear = (0..m).find(|i| {
            let [a, b, c] = [left[(i + m - 1) % m], left[*i], left[(i + 1) % m]];
            let t = [a, b, c].map(|v| p[v as usize]);
            sign2(t[0], t[1], t[2]) == Sign::Positive
                && left
                    .iter()
                    .filter(|v| ![a, b, c].contains(v))
                    .all(|v| (0..3).any(|k| sign2(t[k], t[(k + 1) % 3], p[*v as usize]) == Sign::Negative))
        })?;
        out.push(vec![left[(ear + m - 1) % m], left[ear], left[(ear + 1) % m]]);
        left.remove(ear);
    }
    out.push(left);
    Some(out)
}
