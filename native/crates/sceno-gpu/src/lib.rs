//! Finds compute devices, says what they are, and runs bounded WGSL kernels on them.
//!
//! Two rules hold everywhere. A device that is a program on the CPU is never called a GPU.
//! Work that was asked for on hardware is refused when there is none, and is never moved to something else.

pub mod device;
pub mod engine;
pub mod precision;
pub mod probe;
pub mod rays;
pub mod refusal;
pub mod select;

pub use device::{Class, Kind};
pub use engine::{Batch, Cancel, Engine, Job, Timing, Want};
pub use refusal::Refusal;
