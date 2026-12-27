//! Show time, cues and signals (#241). Time is always a whole number of ticks,
//! so nothing here can drift. Whatever rounds says how.
//!
//! This compares times and levels of data. It says nothing about when a
//! loudspeaker or a lamp responds, or how loud a room is.

pub mod clock;
pub mod cues;
pub mod signal;

/// Why there is no result.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    OutOfRange(&'static str),
    NotFinite(&'static str),
    /// Readings that do not rise, or a cue listed twice.
    OutOfOrder(&'static str),
    /// The answer needs rounding and the caller did not allow it.
    Inexact,
    /// Silence, or too few readings to fit a line.
    NothingToMeasure(&'static str),
    Cancelled,
}
