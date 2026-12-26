//! The internal protocol between the control plane and a native process.
//!
//! The contract is `contracts/native-compute/protocol.v1.json`, explained in
//! `docs/native-migration/protocol.md`. TypeScript and Python read and write the
//! same frames, and all three run the same vectors. Kernels do not depend on
//! this crate: a program connects them to it with [`serve`].

mod control;
mod frame;
mod hash;
pub mod json;
mod serve;

pub use control::{
    Budget, BufferInfo, Cancel, Capability, Control, Device, DeviceKind, Dtype, Evidence, EvidenceKind, Kind, Output,
    Ready, Request, Response, SchemaRef, Status, check_buffers, layout, read_control,
};
pub use frame::{Frame, FrameReader, FrameWriter, HEADER_BYTES, Tensor, describe};
pub use hash::{hex, hmac_sha256, sha256};
pub use json::Json;
pub use serve::{Answer, CancelFlag, Failure, Job, Worker, serve, serve_stdio};

use std::fmt;

pub const PROTOCOL: &str = "scenographist.native-compute/v1";
pub const KEY_BYTES: usize = 32;
pub const MAX_CONTROL_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_BUFFERS: usize = 64;
pub const MAX_PAYLOAD_BYTES: u64 = 1024 * 1024 * 1024;

/// A refusal. `code` is one of the codes in the contract.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Error {
    pub code: &'static str,
    pub message: String,
}
impl Error {
    pub fn new(code: &'static str, message: impl Into<String>) -> Error {
        Error { code, message: message.into() }
    }
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for Error {}
pub type Result<T> = std::result::Result<T, Error>;
