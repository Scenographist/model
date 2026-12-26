//! One revision of a scene, read-only, as the reader who asks may see it.
//!
//! This is no second scene format. The product's document stays the only one
//! that can be edited; `src/scene/graph` reads it, and its view for one reader
//! is what comes in here. Nothing here writes, and a [`Scene`] never changes.

mod cache;
mod query;
mod scene;

pub use cache::SceneCache;
pub use query::{Aim, Answer, Fact, Query};
pub use scene::{Camera, Cue, Light, Link, Object, Scene, SceneInput, Space, Trigger};
