//! One revision of a scene, read-only, as the reader who asks may see it.
//!
//! This is no second scene format. The product's document stays the only one
//! that can be edited; `src/scene/graph` reads it, and its view for one reader
//! is what comes in here. Nothing here writes, and a [`Scene`] never changes.

mod changes;
mod query;
mod scene;
mod visibility_material;

/// Scenes by project, revision, digest and view.
pub type SceneCache = sceno_types::Cache<Scene>;
pub use changes::{Change, Changes, How, What};
pub use query::{Aim, Answer, Crossing, Fact, Framed, Kept, Query, RuleState};
pub use scene::{Camera, Cue, Light, Link, Need, Object, Rule, Scene, SceneInput, Space, Trigger};
pub use visibility_material::{About, Basis, Line, Met, Occupies, Optics, Sight, Statement, Verdict, Why};
