//! Whole numbers without a limit: what remains when rounding could change an answer.
//!
//! Every finite `f64` is a whole number times a power of two. With one common
//! power for all inputs of a determinant, its sign is a question about whole
//! numbers. Only what a determinant needs is here.

use crate::predicates::Sign;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Big {
    negative: bool,
    /// Lowest first, without zeros at the end. Empty stands for zero.
    mag: Vec<u64>,
}

/// The power of two of the lowest set bit, or `None` for zero.
fn lowest(x: f64) -> Option<i32> {
    let (m, e) = split(x);
    (m != 0).then(|| e + m.trailing_zeros() as i32)
}
/// `|x| = m · 2^e` with a whole `m`. `x` has to be finite.
fn split(x: f64) -> (u64, i32) {
    let bits = x.to_bits();
    let (e, m) = ((bits >> 52 & 0x7ff) as i32, bits & ((1 << 52) - 1));
    if e == 0 { (m, -1074) } else { (m | 1 << 52, e - 1075) }
}
/// The largest power of two that divides all of them.
pub(crate) fn common(xs: impl IntoIterator<Item = f64>) -> i32 {
    xs.into_iter().filter_map(lowest).min().unwrap_or(0)
}

impl Big {
    pub(crate) const ZERO: Big = Big { negative: false, mag: Vec::new() };
    /// `x / 2^unit`. `unit` comes from [`common`] over a set that holds `x`.
    pub(crate) fn of(x: f64, unit: i32) -> Big {
        let (m, e) = split(x);
        if m == 0 {
            return Big::ZERO;
        }
        let low = m.trailing_zeros();
        let (m, shift) = (m >> low, (e + low as i32 - unit).max(0) as usize);
        let (words, bits) = (shift / 64, shift % 64);
        let wide = u128::from(m) << bits;
        let mut mag = vec![0; words];
        mag.extend([wide as u64, (wide >> 64) as u64]);
        Big { negative: x < 0.0, mag }.trim()
    }
    fn trim(mut self) -> Big {
        while self.mag.last() == Some(&0) {
            self.mag.pop();
        }
        self.negative &= !self.mag.is_empty();
        self
    }
    pub(crate) fn sign(&self) -> Sign {
        match (self.mag.is_empty(), self.negative) {
            (true, _) => Sign::Zero,
            (_, true) => Sign::Negative,
            _ => Sign::Positive,
        }
    }
    pub(crate) fn neg(mut self) -> Big {
        self.negative = !self.negative && !self.mag.is_empty();
        self
    }
    pub(crate) fn sub(&self, o: &Big) -> Big {
        self.add(&o.clone().neg())
    }
    pub(crate) fn add(&self, o: &Big) -> Big {
        if self.negative == o.negative {
            let (a, b) = if self.mag.len() >= o.mag.len() { (self, o) } else { (o, self) };
            let (mut mag, mut carry) = (Vec::with_capacity(a.mag.len() + 1), 0u128);
            for (i, x) in a.mag.iter().enumerate() {
                let s = u128::from(*x) + u128::from(b.mag.get(i).copied().unwrap_or(0)) + carry;
                mag.push(s as u64);
                carry = s >> 64;
            }
            mag.push(carry as u64);
            return Big { negative: self.negative, mag }.trim();
        }
        // Different signs: the smaller magnitude is taken from the larger one.
        let larger = self.mag.len().cmp(&o.mag.len()).then_with(|| self.mag.iter().rev().cmp(o.mag.iter().rev()));
        let (a, b) = if larger.is_ge() { (self, o) } else { (o, self) };
        let (mut mag, mut borrow) = (Vec::with_capacity(a.mag.len()), false);
        for (i, x) in a.mag.iter().enumerate() {
            let (d, b1) = x.overflowing_sub(b.mag.get(i).copied().unwrap_or(0));
            let (d, b2) = d.overflowing_sub(u64::from(borrow));
            mag.push(d);
            borrow = b1 || b2;
        }
        Big { negative: a.negative, mag }.trim()
    }
    pub(crate) fn mul(&self, o: &Big) -> Big {
        let mut mag = vec![0u64; self.mag.len() + o.mag.len()];
        for (i, x) in self.mag.iter().enumerate() {
            let mut carry = 0u128;
            for (j, y) in o.mag.iter().enumerate() {
                // At most (2^64 − 1)² + 2 · (2^64 − 1) = 2^128 − 1.
                let s = u128::from(*x) * u128::from(*y) + u128::from(mag[i + j]) + carry;
                mag[i + j] = s as u64;
                carry = s >> 64;
            }
            mag[i + o.mag.len()] = carry as u64;
        }
        Big { negative: self.negative != o.negative, mag }.trim()
    }
}

type B3 = [Big; 3];
pub(crate) fn sub3(a: &B3, b: &B3) -> B3 {
    [a[0].sub(&b[0]), a[1].sub(&b[1]), a[2].sub(&b[2])]
}
/// `u · (v × w)`.
pub(crate) fn det(u: &B3, v: &B3, w: &B3) -> Big {
    let minor = |i: usize, j: usize| v[i].mul(&w[j]).sub(&v[j].mul(&w[i]));
    u[0].mul(&minor(1, 2)).add(&u[1].mul(&minor(2, 0))).add(&u[2].mul(&minor(0, 1)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Against `i128`, in a range where that is exact too.
    #[test]
    fn small_numbers_agree_with_i128() {
        let mut s = 7u64;
        let mut next = || {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            s
        };
        let back = |b: &Big| {
            let m = b.mag.iter().rev().fold(0i128, |x, w| (x << 64) + i128::from(*w));
            if b.negative { -m } else { m }
        };
        for _ in 0..50_000 {
            let shift = next() % 53;
            let (a, b) = ((next() as i64 >> 11 >> shift) as f64, (next() as i64 >> 11 >> (next() % 53)) as f64);
            let (x, y) = (Big::of(a, 0), Big::of(b, 0));
            let (i, j) = (a as i128, b as i128);
            assert_eq!([back(&x.add(&y)), back(&x.sub(&y)), back(&x.mul(&y))], [i + j, i - j, i * j], "{a} {b}");
            assert_eq!(back(&x.mul(&y).sub(&y.mul(&x))), 0);
        }
    }
    /// (2^k + 1)(2^k − 1) = 2^2k − 1, across words.
    #[test]
    fn long_numbers_carry() {
        let one = Big::of(1.0, 0);
        for k in 1..1000 {
            let p = Big::of(2f64.powi(k), 0);
            let left = p.add(&one).mul(&p.sub(&one));
            assert_eq!(left, p.mul(&p).sub(&one), "{k}");
            assert_eq!(left.sub(&p.mul(&p)).sign(), Sign::Negative);
        }
        let tiny = f64::from_bits(1);
        let unit = common([tiny, f64::MAX]);
        assert_eq!(unit, -1074);
        assert_eq!(Big::of(f64::MAX, unit).mag.len(), 33);
        assert_eq!(Big::of(-tiny, unit), Big { negative: true, mag: vec![1] });
    }
}
