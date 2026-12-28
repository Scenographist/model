//! The process boundary of the native crates. No `unsafe`, no network, no files:
//! a caller starts `sceno-native`, writes requests to its input and reads one
//! answer for each. To cancel, the caller ends the process.

mod boxes;
pub mod frame;
mod glb;
mod layout;
pub mod ops;
mod scene;

use frame::Frame;
use sceno_types::Limits;
use std::io::{Read, Write};

/// Answers requests until the input ends. Returns whether every frame could be read.
pub fn serve(from: &mut impl Read, to: &mut impl Write, limits: &Limits) -> std::io::Result<bool> {
    loop {
        match Frame::read(from, limits) {
            Ok(None) => return Ok(true),
            Ok(Some(f)) => ops::answer(&f, limits).write(to)?,
            Err(e) => {
                Frame::refusal(0, &e).write(to)?;
                return Ok(false);
            }
        }
    }
}
