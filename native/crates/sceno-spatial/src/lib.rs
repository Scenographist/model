//! Finds what is near, in the way, or in the same place.
//!
//! Everything about boxes here is a **first sieve**. A box that is not found is
//! surely clear. A box that is found may still be clear, because the thing in it
//! is smaller. Nothing here says that two things collide; [`FaceIndex`] and
//! `sceno_geometry::obb` look closer.

mod boxes;
mod faces;

pub use boxes::{BoxIndex, Filter, Found, Question, SceneIndex, Stamp};
pub use faces::{FaceIndex, Hit};

/// Indexes by project, revision, digest and view.
pub type IndexCache = sceno_types::Cache<SceneIndex>;
