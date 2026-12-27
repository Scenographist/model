//! Frames of the process boundary. **Provisional:** #222 owns the shared
//! protocol, and this layout is replaced by it. `docs/native/interface.md`
//! describes every byte.

use sceno_types::{Code, Digest, Error, Hasher, Limits, Result};
use std::io::{ErrorKind, Read, Write};

pub const MAGIC: [u8; 8] = *b"SCENONAT";
pub const VERSION: u32 = 1;
/// Bytes of a frame before its table of sections.
pub const HEADER: usize = 40;
/// Bytes of one row of that table.
pub const ROW: usize = 24;
pub const MAX_SECTIONS: usize = 32;
/// Bytes of a section for which memory is asked before any has arrived.
const STEP: usize = 1 << 20;

/// What a section holds. Numbers are little-endian and follow each other without gaps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Kind {
    Text = 1,
    F64 = 2,
    F32 = 3,
    U32 = 4,
    U64 = 5,
    Bytes = 6,
}
impl Kind {
    const ALL: [Kind; 6] = [Kind::Text, Kind::F64, Kind::F32, Kind::U32, Kind::U64, Kind::Bytes];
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
    pub fn write(&self, to: &mut impl Write) -> std::io::Result<()> {
        let mut head = Vec::with_capacity(HEADER + ROW * self.sections.len());
        head.extend(MAGIC);
        head.extend(VERSION.to_le_bytes());
        head.extend(self.what.to_le_bytes());
        head.extend(self.id.to_le_bytes());
        head.extend(self.steps.to_le_bytes());
        head.extend((self.sections.len() as u32).to_le_bytes());
        let sum = Digest::of(&head).0;
        head.extend(&sum[..4]);
        for s in &self.sections {
            let row = head.len();
            head.extend(s.tag.to_le_bytes());
            head.extend((s.kind as u32).to_le_bytes());
            head.extend((s.bytes.len() as u64).to_le_bytes());
            let sum = check(&head[row..], &s.bytes);
            head.extend(sum);
        }
        to.write_all(&head)?;
        self.sections.iter().try_for_each(|s| to.write_all(&s.bytes))?;
        to.flush()
    }

    /// Reads one frame, or `None` at the end of the input. The whole table is
    /// checked against the limits before the first section is read. After an
    /// error the place in the input is unknown, so the caller has to stop.
    pub fn read(from: &mut impl Read, limits: &Limits) -> Result<Option<Frame>> {
        let mut head = [0u8; HEADER];
        match fill(from, &mut head)? {
            0 => return Ok(None),
            HEADER => {}
            n => return Err(Error::malformed(format!("the input ends after {n} of {HEADER} bytes of a header"))),
        }
        let u32_at = |b: &[u8], i: usize| b[i..i + 4].iter().rev().fold(0u32, |x, b| x << 8 | u32::from(*b));
        let u64_at = |b: &[u8], i: usize| b[i..i + 8].iter().rev().fold(0u64, |x, b| x << 8 | u64::from(*b));
        if head[..8] != MAGIC {
            return Err(Error::malformed("this is no frame of the native interface"));
        }
        let version = u32_at(&head, 8);
        if version != VERSION {
            return Err(Error::new(Code::UnsupportedVersion, format!("frame version {version}, this reads {VERSION}")));
        }
        let (what, id, steps) = (u32_at(&head, 12), u64_at(&head, 16), u64_at(&head, 24));
        let count = u32_at(&head, 32) as usize;
        if Digest::of(&head[..36]).0[..4] != head[36..] {
            return Err(Error::malformed("the header was damaged on the way"));
        }
        Limits::check("sections", count, MAX_SECTIONS)?;
        let mut table = vec![0u8; count * ROW];
        if fill(from, &mut table)? != table.len() {
            return Err(Error::malformed("the input ends inside the table of sections"));
        }
        let (mut rows, mut total) = (Vec::<(u32, Kind, usize, &[u8])>::with_capacity(count), 0usize);
        for r in table.chunks_exact(ROW) {
            let (tag, kind, len) = (u32_at(r, 0), u32_at(r, 4), u64_at(r, 8));
            let kind = Kind::ALL
                .into_iter()
                .find(|k| *k as u32 == kind)
                .ok_or_else(|| Error::new(Code::Unsupported, format!("section {tag} has the unknown kind {kind}")))?;
            let len = usize::try_from(len).unwrap_or(usize::MAX);
            total = total.saturating_add(len);
            Limits::check("bytes", total, limits.bytes)?;
            if !len.is_multiple_of(kind.size()) {
                return Err(Error::malformed(format!("section {tag} has {len} bytes for items of {}", kind.size())));
            }
            if rows.iter().any(|(t, ..)| *t == tag) {
                return Err(Error::malformed(format!("section {tag} is there twice")));
            }
            rows.push((tag, kind, len, r));
        }
        let mut sections = Vec::with_capacity(count);
        for (tag, kind, len, row) in rows {
            // Memory grows with what has arrived. A few bytes that promise a large section get little.
            let mut bytes = Vec::new();
            while bytes.len() < len {
                let (have, more) = (bytes.len(), (len - bytes.len()).min(bytes.len().max(STEP)));
                bytes
                    .try_reserve_exact(more)
                    .map_err(|_| Error::new(Code::OutOfMemory, format!("no memory for section {tag}")))?;
                bytes.resize(have + more, 0);
                if fill(from, &mut bytes[have..])? != more {
                    return Err(Error::malformed(format!("the input ends inside section {tag}")));
                }
            }
            if check(&row[..16], &bytes) != row[16..] {
                return Err(Error::malformed(format!("section {tag} was damaged on the way")));
            }
            sections.push(Section { tag, kind, bytes });
        }
        Ok(Some(Frame { what, id, steps, sections }))
    }
}

/// Eight bytes that find damage in a row of the table or its section. They are no protection against intent.
fn check(row: &[u8], bytes: &[u8]) -> [u8; 8] {
    let mut h = Hasher::default();
    h.bytes(row).bytes(bytes);
    let d = h.finish().0;
    [d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7]]
}

/// Reads until the buffer is full or the input ends.
fn fill(from: &mut impl Read, to: &mut [u8]) -> Result<usize> {
    let mut n = 0;
    while n < to.len() {
        match from.read(&mut to[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(e) => return Err(Error::malformed(format!("the input cannot be read: {}", e.kind()))),
        }
    }
    Ok(n)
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
