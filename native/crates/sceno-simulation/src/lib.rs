//! The parts of #238 that are worth running natively. The reference is
//! `ml/src/scenographist_ml/scientific`, which states every assumption.
//!
//! These are planning estimates. They certify nothing about light levels,
//! sound levels, structures, electricity or safety.

pub mod light;
pub mod motion;
pub mod sound;

/// Why there is no result.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    NotFinite(&'static str),
    OutOfRange(&'static str),
    WrongShape(&'static str),
    /// A light on a surface point, or a direction of length 0.
    Singular(&'static str),
    TooLarge(&'static str),
    Cancelled,
    /// Halving the step still changed the answer by more than was asked.
    NotConverged,
}

pub type V3 = [f64; 3];

pub(crate) fn finite(what: &'static str, values: impl IntoIterator<Item = f64>) -> Result<(), Refusal> {
    if values.into_iter().all(f64::is_finite) { Ok(()) } else { Err(Refusal::NotFinite(what)) }
}
pub(crate) fn within(what: &'static str, ok: bool) -> Result<(), Refusal> {
    if ok { Ok(()) } else { Err(Refusal::OutOfRange(what)) }
}
