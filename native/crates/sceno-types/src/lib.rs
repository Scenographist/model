//! What the native crates share: errors with stable codes, limits, units, axis
//! frames, typed buffers and the identity of a scene revision.
//!
//! Lengths are metres and axes are right-handed with Y up, as in the product's
//! scene, unless a value carries another [`Frame`]. Floats are `f64` in every
//! computation; `f32` exists only in buffers from outside.

mod buffer;
mod cache;
mod digest;
mod error;
mod frame;
mod key;
mod limits;
pub mod quantity;

pub use buffer::{Endian, IndexType, Indices, Layout, Positions, ScalarType, read_indices, read_positions};
pub use cache::{Cache, Keyed};
pub use digest::{Digest, Hasher};
pub use error::{Code, ERROR_VERSION, Error, Result};
pub use frame::{Axes, Frame, FrameChange, LengthUnit};
pub use key::SceneKey;
pub use limits::{Cancel, Limits, Work, reserve};

/// A point or vector. In metres unless its frame says otherwise.
pub type P3 = [f64; 3];
/// A point on a plane.
pub type P2 = [f64; 2];
/// Three vertex numbers of one face, anticlockwise seen from outside.
pub type Tri = [u32; 3];

/// Beyond this a coordinate is refused: at 10 km an `f64` still resolves about 2 picometres.
pub const MAX_COORDINATE_M: f64 = 10_000.0;

/// Refuses values that are not finite or lie beyond [`MAX_COORDINATE_M`].
pub fn check_point(p: &[f64], at: usize) -> Result<()> {
    for x in p {
        if !x.is_finite() {
            return Err(Error::new(Code::NonFinite, format!("point {at} has a coordinate {x}")));
        }
        if x.abs() > MAX_COORDINATE_M {
            return Err(Error::new(
                Code::OutOfBounds,
                format!("point {at} has a coordinate {x} beyond ±{MAX_COORDINATE_M}"),
            ));
        }
    }
    Ok(())
}
