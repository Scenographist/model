use crate::{Error, Result};
use sha2::{Digest as _, Sha256};
use std::fmt;

/// A SHA-256 value. Written as 64 lower-case hexadecimal digits.
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Digest(pub [u8; 32]);
impl Digest {
    pub fn of(bytes: &[u8]) -> Digest {
        Digest(Sha256::digest(bytes).into())
    }
    pub fn parse(hex: &str) -> Result<Digest> {
        let b = hex.as_bytes();
        let nibble = |c: u8| match c {
            b'0'..=b'9' => Some(c - b'0'),
            b'a'..=b'f' => Some(c - b'a' + 10),
            _ => None,
        };
        let mut out = [0u8; 32];
        if b.len() != 64 {
            return Err(Error::malformed(format!("a digest has 64 digits, this has {}", b.len())));
        }
        for (o, pair) in out.iter_mut().zip(b.chunks_exact(2)) {
            match (nibble(pair[0]), nibble(pair[1])) {
                (Some(h), Some(l)) => *o = h << 4 | l,
                _ => return Err(Error::malformed("a digest has lower-case hexadecimal digits only")),
            }
        }
        Ok(Digest(out))
    }
}
impl fmt::Display for Digest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.iter().try_for_each(|b| write!(f, "{b:02x}"))
    }
}
impl fmt::Debug for Digest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, f)
    }
}

/// Digest of numbers in little-endian bytes. The same layout as `meshDigest` in `src/spatial/geometry/acceleration.ts`.
#[derive(Clone, Debug, Default)]
pub struct Hasher(Sha256);
impl Hasher {
    pub fn u64(&mut self, x: u64) -> &mut Self {
        self.0.update(x.to_le_bytes());
        self
    }
    /// Negative zero counts as zero.
    pub fn f64(&mut self, x: f64) -> &mut Self {
        self.0.update((x + 0.0).to_le_bytes());
        self
    }
    /// The length goes first, so that two texts in a row cannot be read another way.
    pub fn text(&mut self, s: &str) -> &mut Self {
        self.u64(s.len() as u64);
        self.0.update(s.as_bytes());
        self
    }
    pub fn bytes(&mut self, b: &[u8]) -> &mut Self {
        self.0.update(b);
        self
    }
    pub fn finish(self) -> Digest {
        Digest(self.0.finalize().into())
    }
}
