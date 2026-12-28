use std::fmt;

/// Why nothing was computed. Every variant means that there is no result, not a partial one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// No adapter of any kind.
    NoAdapter(String),
    /// There are adapters, but none of the kind that was asked for.
    WrongKind(String),
    /// Sizes, alignment or values that this crate does not accept.
    BadInput(String),
    /// More than the device, or the budget, allows.
    OverLimit(String),
    InvalidShader(String),
    /// The driver reported an error.
    Device(String),
    /// The device or this process could not get the memory.
    OutOfMemory(String),
    /// The device is gone. This engine will not run anything again.
    Lost(String),
    TimedOut(String),
    Cancelled,
}

impl Refusal {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NoAdapter(_) => "NO_ADAPTER",
            Self::WrongKind(_) => "WRONG_DEVICE_KIND",
            Self::BadInput(_) => "BAD_INPUT",
            Self::OverLimit(_) => "OVER_LIMIT",
            Self::InvalidShader(_) => "INVALID_SHADER",
            Self::Device(_) => "DEVICE_ERROR",
            Self::OutOfMemory(_) => "OUT_OF_MEMORY",
            Self::Lost(_) => "DEVICE_LOST",
            Self::TimedOut(_) => "TIMED_OUT",
            Self::Cancelled => "CANCELLED",
        }
    }
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let detail = match self {
            Self::NoAdapter(s) | Self::WrongKind(s) | Self::BadInput(s) | Self::OverLimit(s) => s,
            Self::InvalidShader(s) | Self::Device(s) | Self::OutOfMemory(s) | Self::Lost(s) | Self::TimedOut(s) => s,
            Self::Cancelled => "cancelled by the caller",
        };
        write!(f, "{}: {detail}", self.code())
    }
}
impl std::error::Error for Refusal {}
