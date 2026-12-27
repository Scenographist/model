//! Rotation, scale and place, and their combination along a hierarchy.
//!
//! Sine and cosine come from `libm`, which has the same code on every machine.
//! The functions of the standard library can differ in the last digit between systems.

use crate::Aabb;
use sceno_types::{Code, Error, P3, Result};

/// Three rows.
pub type M3 = [[f64; 3]; 3];
pub const IDENTITY: M3 = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

pub fn dot(a: &P3, b: &P3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn multiply(a: &M3, b: &M3) -> M3 {
    a.map(|r| [0, 1, 2].map(|j| r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]))
}
pub fn apply(m: &M3, v: &P3) -> P3 {
    [dot(&m[0], v), dot(&m[1], v), dot(&m[2], v)]
}
pub fn determinant(m: &M3) -> f64 {
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
        + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
}

/// Turns in degrees about X, then Y, then Z, as the product's scene has them. Quarter turns have entries of exactly 0 and ±1.
pub fn rotation_xyz(degrees: P3) -> Result<M3> {
    if degrees.iter().any(|d| !d.is_finite()) {
        return Err(Error::new(Code::NonFinite, format!("a turn of {degrees:?} degrees")));
    }
    let [(cx, sx), (cy, sy), (cz, sz)] = degrees.map(|d| {
        if d % 90.0 == 0.0 {
            return match (d / 90.0).rem_euclid(4.0) {
                0.0 => (1.0, 0.0),
                1.0 => (0.0, 1.0),
                2.0 => (-1.0, 0.0),
                _ => (0.0, -1.0),
            };
        }
        let a = d * std::f64::consts::PI / 180.0;
        (libm::cos(a), libm::sin(a))
    });
    let (rx, ry, rz) = (
        [[1.0, 0.0, 0.0], [0.0, cx, -sx], [0.0, sx, cx]],
        [[cy, 0.0, sy], [0.0, 1.0, 0.0], [-sy, 0.0, cy]],
        [[cz, -sz, 0.0], [sz, cz, 0.0], [0.0, 0.0, 1.0]],
    );
    Ok(multiply(&rz, &multiply(&ry, &rx)))
}

/// Scale, then turn, then move. A negative scale mirrors.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Placement {
    pub position: P3,
    /// Degrees, see [`rotation_xyz`].
    pub rotation: P3,
    pub scale: P3,
}
impl Placement {
    pub fn affine(&self) -> Result<Affine> {
        let r = rotation_xyz(self.rotation)?;
        Affine::new(r.map(|row| [0, 1, 2].map(|k| row[k] * self.scale[k])), self.position)
    }
}

/// `x ↦ linear · x + origin`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Affine {
    pub linear: M3,
    pub origin: P3,
}
impl Affine {
    pub const IDENTITY: Affine = Affine { linear: IDENTITY, origin: [0.0; 3] };
    /// Refuses numbers that are not finite and a matrix that flattens space.
    pub fn new(linear: M3, origin: P3) -> Result<Affine> {
        if linear.iter().flatten().chain(&origin).any(|x| !x.is_finite()) {
            return Err(Error::new(Code::NonFinite, "a transform has an entry that is no number"));
        }
        let d = determinant(&linear);
        if d == 0.0 || !d.is_finite() {
            return Err(Error::malformed("a transform flattens space"));
        }
        Ok(Affine { linear, origin })
    }
    pub fn point(&self, p: &P3) -> P3 {
        let q = apply(&self.linear, p);
        [q[0] + self.origin[0], q[1] + self.origin[1], q[2] + self.origin[2]]
    }
    /// First `inner`, then `self`: the world of a child is `parent.after(child)`.
    pub fn after(&self, inner: &Affine) -> Result<Affine> {
        Affine::new(multiply(&self.linear, &inner.linear), self.point(&inner.origin))
    }
    /// A mirrored mesh needs its faces reversed to look outward again.
    pub fn mirrors(&self) -> bool {
        determinant(&self.linear) < 0.0
    }
    pub fn inverse(&self) -> Result<Affine> {
        let (m, d) = (&self.linear, determinant(&self.linear));
        let c = |i: usize, j: usize| {
            let (a, b, e, f) = ((i + 1) % 3, (i + 2) % 3, (j + 1) % 3, (j + 2) % 3);
            (m[a][e] * m[b][f] - m[a][f] * m[b][e]) / d
        };
        let linear = [0, 1, 2].map(|i| [0, 1, 2].map(|j| c(j, i)));
        Affine::new(linear, apply(&linear, &self.origin).map(|x| -x + 0.0))
    }
    /// By how much [`Self::bounds`] is made larger on each side of each axis: a bound for the rounding.
    pub fn slack(&self, b: &Aabb) -> P3 {
        [0, 1, 2].map(|i| {
            // The size of everything that is added: the error of a sum is relative to this.
            let terms = (0..3).map(|k| (self.linear[i][k] * b.min[k]).abs().max((self.linear[i][k] * b.max[k]).abs()));
            terms.fold(self.origin[i].abs(), |s, t| s + t) * 4.0 * f64::EPSILON
        })
    }
    /// The smallest box along the axes around a placed box, made larger by [`Self::slack`].
    pub fn bounds(&self, b: &Aabb) -> Aabb {
        let (mut min, mut max, slack) = (self.origin, self.origin, self.slack(b));
        for i in 0..3 {
            for k in 0..3 {
                let (s, t) = (self.linear[i][k] * b.min[k], self.linear[i][k] * b.max[k]);
                min[i] += s.min(t);
                max[i] += s.max(t);
            }
            min[i] -= slack[i];
            max[i] += slack[i];
        }
        Aabb { min, max }
    }
}
