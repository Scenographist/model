//! Geometry with answers that rounding cannot change.
//!
//! Yes-or-no questions ([`predicates`], [`topology`], [`solid`]) are exact for
//! the coordinates as given. Quantities ([`volume`]) are `f64` with a bound for
//! their error. The reference for both is `src/spatial/geometry` in TypeScript.

mod big;
pub mod bounds;
pub mod mesh;
pub mod obb;
pub mod polygon;
pub mod predicates;
pub mod solid;
pub mod sweep;
pub mod topology;
pub mod transform;
pub mod tree;
pub mod volume;

pub use bounds::Aabb;
pub use mesh::{CheckedMesh, Mesh};
pub use obb::Obb;
pub use polygon::{Location, Polygon};
pub use predicates::{Sign, orient2d, orient3d};
pub use solid::{Defect, Place, Solid};
pub use sweep::{Contact, Sweep};
pub use topology::{Topology, topology};
pub use transform::{Affine, Placement};
pub use tree::Tree;
pub use volume::{Volume, signed_volume};
