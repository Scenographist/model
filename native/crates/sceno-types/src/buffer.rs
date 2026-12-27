//! Reading positions and indices out of bytes from outside.
//!
//! Inside the native crates geometry is `&[P3]` and `&[Tri]`: one contiguous
//! piece of memory, borrowed and never copied from one function to the next.
//! Bytes from outside can have another type, step or order of bytes, and need
//! not be aligned. So they are converted here, once, and this is the one place
//! where a large mesh is copied. The size is checked before memory is asked for.

use crate::{Code, Error, Limits, MAX_COORDINATE_M, P3, Result, Tri, reserve};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Endian {
    Little,
    Big,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScalarType {
    F32,
    F64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IndexType {
    U8,
    U16,
    U32,
}
impl ScalarType {
    pub const fn size(self) -> usize {
        match self {
            ScalarType::F32 => 4,
            ScalarType::F64 => 8,
        }
    }
}
impl IndexType {
    pub const fn size(self) -> usize {
        match self {
            IndexType::U8 => 1,
            IndexType::U16 => 2,
            IndexType::U32 => 4,
        }
    }
}

/// Where the items of a buffer are.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Layout {
    /// Bytes before the first item.
    pub offset: usize,
    /// Bytes from one item to the next, or `None` when they follow each other.
    pub stride: Option<usize>,
    pub count: usize,
    pub endian: Endian,
}
impl Layout {
    pub const fn packed(count: usize) -> Layout {
        Layout { offset: 0, stride: None, count, endian: Endian::Little }
    }
    /// The step between items, after checking that the last one still lies inside.
    fn step(&self, item: usize, bytes: usize) -> Result<usize> {
        let step = self.stride.unwrap_or(item);
        if step < item {
            return Err(Error::malformed(format!("a step of {step} bytes is less than one item of {item}")));
        }
        let end = match self.count.checked_sub(1) {
            None => Some(self.offset),
            Some(last) => {
                last.checked_mul(step).and_then(|x| x.checked_add(item)).and_then(|x| x.checked_add(self.offset))
            }
        };
        match end {
            Some(end) if end <= bytes => Ok(step),
            _ => Err(Error::malformed(format!("{} items do not fit into {bytes} bytes", self.count))),
        }
    }
}

/// Positions in metres and whether they came as `f32`, which is exact to about 6 digits only.
#[derive(Clone, Debug, PartialEq)]
pub struct Positions {
    pub points: Vec<P3>,
    pub source: ScalarType,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Indices {
    pub triangles: Vec<Tri>,
    pub source: IndexType,
}

fn array<const N: usize>(b: &[u8], at: usize, e: Endian) -> Result<[u8; N]> {
    let mut out: [u8; N] = at
        .checked_add(N)
        .and_then(|end| b.get(at..end))
        .and_then(|s| s.try_into().ok())
        .ok_or_else(|| Error::malformed("an item lies outside the buffer"))?;
    if e == Endian::Big {
        out.reverse();
    }
    Ok(out)
}

/// Reads `layout.count` points. Refuses values that are not finite or too far out.
pub fn read_positions(bytes: &[u8], kind: ScalarType, layout: Layout, limits: &Limits) -> Result<Positions> {
    Limits::check("bytes", bytes.len(), limits.bytes)?;
    Limits::check("vertices", layout.count, limits.vertices)?;
    let size = kind.size();
    let step = layout.step(3 * size, bytes.len())?;
    let mut points = reserve(layout.count, "positions")?;
    if let (ScalarType::F64, Endian::Little, true) = (kind, layout.endian, step == 24)
        && let (rows, []) = bytes[layout.offset..][..24 * layout.count].as_chunks::<8>()
    {
        // The usual case, in one pass. If a number is wrong, the loop below says which one.
        points.extend(rows.as_chunks::<3>().0.iter().map(|p| p.map(f64::from_le_bytes)));
        // NaN is not at most anything, so it fails here as well.
        if points.iter().fold(true, |ok, p: &P3| ok & p.iter().fold(true, |ok, x| ok & (x.abs() <= MAX_COORDINATE_M))) {
            return Ok(Positions { points, source: kind });
        }
        points.clear();
    }
    for i in 0..layout.count {
        let at = layout.offset + i * step;
        let mut p = [0.0; 3];
        for (k, x) in p.iter_mut().enumerate() {
            *x = match kind {
                ScalarType::F32 => f64::from(f32::from_le_bytes(array(bytes, at + k * size, layout.endian)?)),
                ScalarType::F64 => f64::from_le_bytes(array(bytes, at + k * size, layout.endian)?),
            };
            if !x.is_finite() {
                return Err(Error::new(Code::NonFinite, format!("vertex {i} has a coordinate {x}")));
            }
            if x.abs() > MAX_COORDINATE_M {
                return Err(Error::new(Code::OutOfBounds, format!("vertex {i} is beyond ±{MAX_COORDINATE_M} m")));
            }
        }
        points.push(p);
    }
    Ok(Positions { points, source: kind })
}

/// Reads `layout.count` single indices as triangles. Refuses an index without a vertex.
pub fn read_indices(
    bytes: &[u8],
    kind: IndexType,
    layout: Layout,
    vertices: usize,
    limits: &Limits,
) -> Result<Indices> {
    Limits::check("bytes", bytes.len(), limits.bytes)?;
    if !layout.count.is_multiple_of(3) {
        return Err(Error::malformed(format!("{} indices are no whole number of triangles", layout.count)));
    }
    Limits::check("triangles", layout.count / 3, limits.triangles)?;
    let step = layout.step(kind.size(), bytes.len())?;
    let mut triangles = reserve(layout.count / 3, "triangles")?;
    if let (IndexType::U32, Endian::Little, true) = (kind, layout.endian, step == 4)
        && let (all, []) = bytes[layout.offset..][..4 * layout.count].as_chunks::<4>()
    {
        triangles.extend(all.as_chunks::<3>().0.iter().map(|t| t.map(u32::from_le_bytes)));
        if triangles.iter().fold(true, |ok, t: &Tri| ok & t.iter().fold(true, |ok, i| ok & ((*i as usize) < vertices)))
        {
            return Ok(Indices { triangles, source: kind });
        }
        triangles.clear();
    }
    let one = |i: usize| -> Result<u32> {
        let at = layout.offset + i * step;
        let x = match kind {
            IndexType::U8 => u32::from(array::<1>(bytes, at, layout.endian)?[0]),
            IndexType::U16 => u32::from(u16::from_le_bytes(array(bytes, at, layout.endian)?)),
            IndexType::U32 => u32::from_le_bytes(array(bytes, at, layout.endian)?),
        };
        if x as usize >= vertices {
            return Err(Error::malformed(format!("index {i} is {x}, and there are {vertices} vertices")));
        }
        Ok(x)
    };
    for t in 0..layout.count / 3 {
        triangles.push([one(3 * t)?, one(3 * t + 1)?, one(3 * t + 2)?]);
    }
    Ok(Indices { triangles, source: kind })
}
