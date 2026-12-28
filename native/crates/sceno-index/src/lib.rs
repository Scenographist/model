//! A symbol index for the languages that the TypeScript compiler does not read.
//!
//! It never opens a file or a socket. The control plane sends the bytes of blobs
//! that policy already allowed, and each one is checked against its Git ID.
//! Extraction is per blob, so a new commit parses only what changed. Queries go
//! through a scope: the files that one principal may read at one commit.

pub mod extract;
pub mod language;
pub mod protocol;
pub mod scope;
pub mod store;

pub use extract::{Extract, Relation, State, Symbol};
pub use language::Language;

pub const CONTRACT: &str = "scenographist-model.native-index/v1";

/// The largest file that is parsed. The product index has the same limit.
pub const MAX_FILE_BYTES: usize = 1024 * 1024;
pub const MAX_LINE_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_FILES: usize = 50_000;
pub const MAX_SYMBOLS_PER_FILE: usize = 20_000;
/// Scopes nest deeper than this only in hostile or generated files.
pub const MAX_DEPTH: usize = 100;
/// No real name with its containers is as long. A longer one is left out.
pub const MAX_NAME_BYTES: usize = 1_000;
/// What one file may cost after the parse: the names it is copied into, and the bytes hashed for its spans.
pub const MAX_TEXT_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_HASHED_BYTES: usize = 64 * 1024 * 1024;
pub const PARSE_MS: u64 = 2_000;

/// What went wrong, as a code. It never repeats input text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Refused(pub &'static str);
pub type Result<T> = std::result::Result<T, Refused>;
