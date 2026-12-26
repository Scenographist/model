use std::fmt;

/// Version of the set of codes. A code never changes its meaning; a new one raises this number.
/// 2 added `WITHHELD`.
pub const ERROR_VERSION: u32 = 2;

/// Why something was refused. The names are the ones `src/spatial` uses, where it has the same case.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum Code {
    /// NaN or an infinity.
    NonFinite,
    /// The input contradicts itself or its description.
    MalformedInput,
    /// A coordinate is farther out than the numbers are precise.
    OutOfBounds,
    UnitMismatch,
    /// Written for another version of this interface.
    UnsupportedVersion,
    /// Understood, and not something this code does.
    Unsupported,
    /// More items or bytes than the caller allows.
    LimitExceeded,
    /// The allowed number of steps ran out before there was an answer.
    WorkBudget,
    Cancelled,
    /// The system gave no memory.
    OutOfMemory,
    /// Asked about, or built for, another revision.
    Stale,
    /// Not there, or not visible to the one who asks. The two are never told apart.
    NotFound,
    /// The answer depends on something that the one who asks may not see. To say "there is none" would be untrue.
    Withheld,
}

impl Code {
    pub const ALL: [Code; 13] = [
        Code::NonFinite,
        Code::MalformedInput,
        Code::OutOfBounds,
        Code::UnitMismatch,
        Code::UnsupportedVersion,
        Code::Unsupported,
        Code::LimitExceeded,
        Code::WorkBudget,
        Code::Cancelled,
        Code::OutOfMemory,
        Code::Stale,
        Code::NotFound,
        Code::Withheld,
    ];
    /// The stable name that crosses a process boundary.
    pub const fn as_str(self) -> &'static str {
        match self {
            Code::NonFinite => "NON_FINITE",
            Code::MalformedInput => "MALFORMED_INPUT",
            Code::OutOfBounds => "OUT_OF_BOUNDS",
            Code::UnitMismatch => "UNIT_MISMATCH",
            Code::UnsupportedVersion => "UNSUPPORTED_VERSION",
            Code::Unsupported => "UNSUPPORTED",
            Code::LimitExceeded => "LIMIT_EXCEEDED",
            Code::WorkBudget => "WORK_BUDGET",
            Code::Cancelled => "CANCELLED",
            Code::OutOfMemory => "OUT_OF_MEMORY",
            Code::Stale => "STALE",
            Code::NotFound => "NOT_FOUND",
            Code::Withheld => "WITHHELD",
        }
    }
}

/// A refusal: a code for programs and a sentence for people.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Error {
    pub code: Code,
    pub detail: String,
}
impl Error {
    pub fn new(code: Code, detail: impl Into<String>) -> Self {
        Error { code, detail: detail.into() }
    }
    pub fn malformed(detail: impl Into<String>) -> Self {
        Error::new(Code::MalformedInput, detail)
    }
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code.as_str(), self.detail)
    }
}
impl std::error::Error for Error {}
pub type Result<T> = std::result::Result<T, Error>;
