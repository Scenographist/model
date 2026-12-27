//! Search over the texts of one scope: one project, principal, commit and epoch.
//!
//! Policy and admission are decided before anything gets here. A text that the
//! caller may not read is never sent, so it can move no score, count or statistic.
//! There is no approximate index: see `vector`.
pub mod gate;
pub mod lexical;
pub mod names;
pub mod protocol;
pub mod vector;
pub mod words;

use serde::Deserialize;

pub const CONTRACT: &str = "scenographist-model.native-retrieval/v1";
pub const MAX_LINE_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_DOCUMENTS: usize = 100_000;
pub const MAX_TEXT_BYTES: usize = 64 * 1024;
pub const MAX_QUESTION: usize = 4_000;
/// All vectors of one scope together.
pub const MAX_VECTOR_BYTES: usize = 512 * 1024 * 1024;

/// A code that callers can act on. It never carries content.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Refused(pub &'static str);
pub type Result<T> = std::result::Result<T, Refused>;

/// One declaration, or one claim. Nothing in it is an instruction.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Document {
    pub id: String,
    pub path: String,
    pub name: String,
    pub kind: String,
    /// The comment above it, and the one at the top of its file.
    pub note: String,
    pub header: String,
    pub text: String,
}

/// Word lists that both sides share. They come from `src/retrieval/glossary.ts`.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Glossary {
    pub ideas: Vec<Vec<String>>,
    pub everyday: Vec<String>,
}
