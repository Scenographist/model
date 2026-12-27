//! Extracts by project, blob and language. One is never changed after it was made.
use std::collections::HashMap;
use std::sync::Arc;

use sha1::{Digest, Sha1};

use crate::extract::{Extract, Found, extract, extract_found, hex};
use crate::{Language, MAX_FILE_BYTES, Refused, Result};

/// The project is part of the key, so no project can tell from the time a query takes what another one holds.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Key {
    project: String,
    blob: String,
    language: Language,
}

#[derive(Debug, Default)]
pub struct Store {
    extracts: HashMap<Key, Arc<Extract>>,
    parsed: usize,
}

pub fn is_oid(text: &str) -> bool {
    text.len() == 40 && text.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn blob_id(bytes: &[u8]) -> String {
    let mut hash = Sha1::new();
    hash.update(format!("blob {}\0", bytes.len()));
    hash.update(bytes);
    hex(&hash.finalize())
}

impl Store {
    pub fn get(&self, project: &str, blob: &str, language: Language) -> Option<Arc<Extract>> {
        self.extracts.get(&Key { project: project.to_owned(), blob: blob.to_owned(), language }).cloned()
    }
    /// Parses once per blob. The bytes must be the blob they are said to be.
    pub fn put(&mut self, project: &str, blob: &str, language: Language, bytes: &[u8]) -> Result<Arc<Extract>> {
        self.hold(project, blob, language, bytes, || Ok(extract(language, bytes)))
    }
    /// The same for a file that the caller's parser read.
    pub fn put_found(
        &mut self,
        project: &str,
        blob: &str,
        bytes: &[u8],
        found: &[Found],
        partial: bool,
    ) -> Result<Arc<Extract>> {
        self.hold(project, blob, Language::Script, bytes, || extract_found(Language::Script, bytes, found, partial))
    }
    fn hold(
        &mut self,
        project: &str,
        blob: &str,
        language: Language,
        bytes: &[u8],
        make: impl FnOnce() -> Result<Extract>,
    ) -> Result<Arc<Extract>> {
        if blob_id(bytes) != blob {
            return Err(Refused("blob-mismatch"));
        }
        if let Some(held) = self.get(project, blob, language) {
            return Ok(held);
        }
        let made = Arc::new(make()?);
        self.parsed += 1;
        self.extracts.insert(Key { project: project.to_owned(), blob: blob.to_owned(), language }, made.clone());
        Ok(made)
    }
    /// For a file that is too large to be worth sending.
    pub fn put_too_large(&mut self, project: &str, blob: &str, language: Language, size: usize) -> Result<()> {
        if size <= MAX_FILE_BYTES {
            return Err(Refused("not-too-large"));
        }
        let made = Arc::new(Extract::empty(language, crate::State::TooLarge));
        self.extracts.insert(Key { project: project.to_owned(), blob: blob.to_owned(), language }, made);
        Ok(())
    }
    pub fn forget(&mut self, project: &str) {
        self.extracts.retain(|k, _| k.project != project);
    }
    pub fn len(&self) -> usize {
        self.extracts.len()
    }
    pub fn is_empty(&self) -> bool {
        self.extracts.is_empty()
    }
    /// How many files were parsed since the start. An incremental run shows here.
    pub fn parsed(&self) -> usize {
        self.parsed
    }
}
