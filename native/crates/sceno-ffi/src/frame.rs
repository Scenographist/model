//! What an operation takes and gives: numbered sections of one kind each. The
//! channel that carries them is `sceno-protocol`; `docs/native/interface.md` says
//! how a section becomes a buffer there.

use sceno_types::{Code, Error, Result};

pub const MAX_SECTIONS: usize = 32;

/// What a section holds. Numbers are little-endian and follow each other without gaps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Text,
    F64,
    F32,
    U32,
    U64,
    Bytes,
}
impl Kind {
    pub const fn size(self) -> usize {
        match self {
            Kind::Text | Kind::Bytes => 1,
            Kind::F32 | Kind::U32 => 4,
            Kind::F64 | Kind::U64 => 8,
        }
    }
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Section {
    /// What it means to the operation. Unique inside a frame.
    pub tag: u32,
    pub kind: Kind,
    pub bytes: Vec<u8>,
}
impl Section {
    pub fn text(tag: u32, s: &str) -> Section {
        Section { tag, kind: Kind::Text, bytes: s.as_bytes().to_vec() }
    }
    pub fn u64s(tag: u32, xs: &[u64]) -> Section {
        Section { tag, kind: Kind::U64, bytes: xs.iter().flat_map(|x| x.to_le_bytes()).collect() }
    }
    pub fn f64s(tag: u32, xs: &[f64]) -> Section {
        Section { tag, kind: Kind::F64, bytes: xs.iter().flat_map(|x| x.to_le_bytes()).collect() }
    }
    pub fn count(&self) -> usize {
        self.bytes.len() / self.kind.size()
    }
    pub fn as_text(&self) -> Result<&str> {
        match self.kind {
            Kind::Text => std::str::from_utf8(&self.bytes).map_err(|_| Error::malformed("a text is not UTF-8")),
            _ => Err(Error::malformed(format!("section {} is no text", self.tag))),
        }
    }
    pub fn as_u64s(&self) -> Result<Vec<u64>> {
        if self.kind != Kind::U64 {
            return Err(Error::malformed(format!("section {} does not hold whole numbers of 64 bits", self.tag)));
        }
        Ok(self.bytes.chunks_exact(8).map(|b| b.iter().rev().fold(0, |x, b| x << 8 | u64::from(*b))).collect())
    }
}

/// A request has an operation in `what`; an answer has 0 for success or 1 for a refusal there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    pub what: u32,
    /// Chosen by the caller and repeated in the answer.
    pub id: u64,
    /// The steps that the call may take. Zero stands for the default. An answer has the steps it took.
    pub steps: u64,
    pub sections: Vec<Section>,
}
pub const DONE: u32 = 0;
pub const REFUSED: u32 = 1;

impl Frame {
    pub fn section(&self, tag: u32) -> Result<&Section> {
        self.find(tag).ok_or_else(|| Error::malformed(format!("section {tag} is missing")))
    }
    pub fn find(&self, tag: u32) -> Option<&Section> {
        self.sections.iter().find(|s| s.tag == tag)
    }
    pub fn refusal(id: u64, e: &Error) -> Frame {
        Frame {
            what: REFUSED,
            id,
            steps: 0,
            sections: vec![Section::text(1, e.code.as_str()), Section::text(2, &e.detail)],
        }
    }
}

fn array<const N: usize>(b: &[u8]) -> [u8; N] {
    let mut a = [0; N];
    a.copy_from_slice(b);
    a
}
pub(crate) fn u32s(s: &Section) -> Result<Vec<u32>> {
    if s.kind != Kind::U32 {
        return Err(Error::malformed(format!("section {} does not hold whole numbers of 32 bits", s.tag)));
    }
    Ok(s.bytes.chunks_exact(4).map(|c| u32::from_le_bytes(array(c))).collect())
}
pub(crate) fn f64s(s: &Section) -> Result<Vec<f64>> {
    if s.kind != Kind::F64 {
        return Err(Error::malformed(format!("section {} does not hold numbers of 64 bits", s.tag)));
    }
    let xs: Vec<f64> = s.bytes.chunks_exact(8).map(|c| f64::from_le_bytes(array(c))).collect();
    if xs.iter().any(|x| !x.is_finite()) {
        return Err(Error::new(Code::NonFinite, format!("a number in section {} is not finite", s.tag)));
    }
    Ok(xs)
}
/// Rows of `N`. The two sections of a table have the same number of rows.
pub(crate) fn rows<T: Copy, const N: usize>(xs: &[T], tag: u32) -> Result<&[[T; N]]> {
    match xs.as_chunks() {
        (rows, []) => Ok(rows),
        _ => Err(Error::malformed(format!("section {tag} ends inside a row of {N}"))),
    }
}
pub(crate) fn u32_section(tag: u32, xs: &[u32]) -> Section {
    Section { tag, kind: Kind::U32, bytes: xs.iter().flat_map(|x| x.to_le_bytes()).collect() }
}
