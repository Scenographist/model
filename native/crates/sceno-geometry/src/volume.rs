//! Volume by the divergence theorem, in numbers of twice the length, with a bound for the error.

use crate::Mesh;
use crate::big::{Big, common, det, sub3};
use crate::predicates::Sign;
use sceno_types::{Result, Tri, Work};

/// A volume in cubic metres. The exact one is within `error` of `value`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Volume {
    pub value: f64,
    pub error: f64,
}

/// The sum of two `f64` that do not overlap: about 106 bits.
#[derive(Clone, Copy)]
pub(crate) struct Dd(pub(crate) f64, f64);
#[inline]
pub(crate) fn two_sum(a: f64, b: f64) -> Dd {
    let s = a + b;
    let t = s - a;
    Dd(s, (a - (s - t)) + (b - t))
}
#[inline]
fn quick(a: f64, b: f64) -> Dd {
    let s = a + b;
    Dd(s, b - (s - a))
}
#[inline]
fn halves(a: f64) -> (f64, f64) {
    let c = 134_217_729.0 * a; // 2^27 + 1
    let hi = c - (c - a);
    (hi, a - hi)
}
#[inline]
fn two_product(a: f64, b: f64) -> Dd {
    let p = a * b;
    let ((ah, al), (bh, bl)) = (halves(a), halves(b));
    Dd(p, ((ah * bh - p) + ah * bl + al * bh) + al * bl)
}
impl Dd {
    #[inline]
    pub(crate) fn add(self, o: Dd) -> Dd {
        let (s, t) = (two_sum(self.0, o.0), two_sum(self.1, o.1));
        let v = quick(s.0, s.1 + t.0);
        quick(v.0, v.1 + t.1)
    }
    #[inline]
    pub(crate) fn mul(self, o: Dd) -> Dd {
        let p = two_product(self.0, o.0);
        quick(p.0, p.1 + (self.0 * o.1 + self.1 * o.0))
    }
    #[inline]
    pub(crate) fn sub(self, o: Dd) -> Dd {
        self.add(Dd(-o.0, -o.1))
    }
}

/// The signed volume of any triangles. It is the volume of something only if they bound a solid: see [`crate::solid`].
pub fn signed_volume(m: &Mesh<'_>, work: &mut Work) -> Result<Volume> {
    volume_of(m, m.triangles().iter(), work)
}
pub(crate) fn volume_of<'a>(m: &Mesh<'_>, faces: impl Iterator<Item = &'a Tri>, work: &mut Work) -> Result<Volume> {
    let v = m.vertices();
    let Some(o) = v.first() else { return Ok(Volume { value: 0.0, error: 0.0 }) };
    // A difference of two f64 is exact as a pair.
    let from = |i: u32| [0, 1, 2].map(|k| two_sum(v[i as usize][k], -o[k]));
    let (mut sum, mut size, mut partial, mut count) = (Dd(0.0, 0.0), 0.0f64, 0.0f64, 0u32);
    for t in faces {
        work.tick()?;
        let [a, b, c] = t.map(from);
        for (i, j, k) in [(0, 1, 2), (1, 2, 0), (2, 0, 1)] {
            let (p, q) = (a[i].mul(b[j]), a[j].mul(b[i]));
            sum = sum.add(p.sub(q).mul(c[k]));
            size += (p.0.abs() + q.0.abs()) * c[k].0.abs();
            partial += sum.0.abs();
        }
        count += 1;
    }
    // Relative to u² = 2^-106, a product here has an error below 8 and a sum below 4 (Joldes, Muller, Popescu, 2017).
    // Two products and two sums make each term; the factor 64 leaves room for the rounding of `size` itself.
    // The last part is for products below the normal range.
    const U2: f64 = f64::EPSILON * f64::EPSILON / 4.0;
    let error = 64.0 * U2 * size + 8.0 * U2 * partial + f64::from(count) * 1e-290;
    let q = sum.0 / 6.0;
    let six = two_product(q, 6.0);
    let value = q + ((sum.0 - six.0) - six.1 + sum.1) / 6.0;
    Ok(Volume { value: value + 0.0, error: error / 6.0 + value.abs() * f64::EPSILON })
}
/// The sign of the exact volume.
pub(crate) fn sign_of<'a>(m: &Mesh<'_>, faces: impl Iterator<Item = &'a Tri> + Clone, work: &mut Work) -> Result<Sign> {
    let v = volume_of(m, faces.clone(), work)?;
    if v.value.abs() > v.error {
        return Ok(Sign::of(v.value));
    }
    let p = m.vertices();
    let Some(o) = p.first() else { return Ok(Sign::Zero) };
    let unit = common(o.iter().copied().chain(faces.clone().flatten().flat_map(|i| p[*i as usize])));
    let big = |i: usize| p[i].map(|x| Big::of(x, unit));
    let (o, mut sum) = (big(0), Big::ZERO);
    for t in faces {
        work.take(16)?;
        let [a, b, c] = t.map(|i| sub3(&big(i as usize), &o));
        sum = sum.add(&det(&c, &a, &b));
    }
    Ok(sum.sign())
}
