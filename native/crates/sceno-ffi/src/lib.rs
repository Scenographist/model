//! The process boundary of the native crates. No `unsafe`, no network, no files.
//! A caller starts `sceno-native` and asks over the channel of `sceno-protocol`,
//! which carries the deadline, the cancel and the digests.

mod boxes;
pub mod buffers;
pub mod channel;
pub mod frame;
mod glb;
mod layout;
pub mod ops;
mod scene;

pub use channel::worker;
