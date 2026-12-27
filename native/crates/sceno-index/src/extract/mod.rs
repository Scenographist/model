//! From the bytes of one file to its declarations and relations.
mod clike;
mod config;
mod python;
mod rust;
mod sql;

use std::collections::HashMap;
use std::ops::{ControlFlow, Range};
use std::time::{Duration, Instant};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tree_sitter::{Node, ParseOptions, ParseState, Parser};

use crate::{
    Language, MAX_FILE_BYTES, MAX_HASHED_BYTES, MAX_NAME_BYTES, MAX_SYMBOLS_PER_FILE, MAX_TEXT_BYTES, PARSE_MS,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum State {
    Complete,
    /// The grammar found an error, or a limit was reached. What is listed was parsed; something may be missing.
    Partial,
    TooLarge,
    NotUtf8,
    TimedOut,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Symbol {
    /// Name with its containers: `Class.method`, `module::function`, `table.column`.
    pub name: String,
    pub kind: &'static str,
    /// Decorators and attributes included. Bytes are half open, lines are 1-based and inclusive.
    pub start_byte: usize,
    pub end_byte: usize,
    pub start_line: usize,
    pub end_line: usize,
    pub name_line: usize,
    /// SHA-256 of exactly the bytes of the span.
    pub digest: String,
    /// The grammar found an error inside this declaration.
    pub partial: bool,
    pub parent: Option<usize>,
    /// Which one it is, of those with the same name and kind in this file.
    pub ordinal: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Relation {
    pub kind: &'static str,
    /// The file or module it points into, as written. `None` means this file.
    pub module: Option<String>,
    /// The declaration it points at, as written. `None` means the whole module.
    pub name: Option<String>,
    pub start_byte: usize,
    pub line: usize,
    /// The innermost declaration around it.
    pub within: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Extract {
    pub language: Language,
    pub parser: &'static str,
    pub state: State,
    /// Lines of the first syntax errors.
    pub error_lines: Vec<usize>,
    pub symbols: Vec<Symbol>,
    pub relations: Vec<Relation>,
    /// Calls whose target the syntax alone does not give.
    pub unbound_calls: usize,
}

impl Extract {
    fn empty(language: Language, state: State) -> Self {
        Self {
            language,
            parser: language.parser(),
            state,
            error_lines: vec![],
            symbols: vec![],
            relations: vec![],
            unbound_calls: 0,
        }
    }
}

/// Never panics on any input: a parser that does is reported as `Failed`.
pub fn extract(language: Language, bytes: &[u8]) -> Extract {
    if bytes.len() > MAX_FILE_BYTES {
        return Extract::empty(language, State::TooLarge);
    }
    if std::str::from_utf8(bytes).is_err() {
        return Extract::empty(language, State::NotUtf8);
    }
    std::panic::catch_unwind(|| run(language, bytes)).unwrap_or_else(|_| Extract::empty(language, State::Failed))
}

fn run(language: Language, bytes: &[u8]) -> Extract {
    // A byte order mark is no part of any grammar. Offsets still count it.
    let base = if bytes.starts_with(b"\xef\xbb\xbf") { 3 } else { 0 };
    let mut out = Builder::new(bytes, base);
    let Some(grammar) = language.grammar() else {
        sql::read(&mut out);
        return out.finish(language);
    };
    let mut parser = Parser::new();
    if parser.set_language(&grammar).is_err() {
        return Extract::empty(language, State::Failed);
    }
    let text = &bytes[base..];
    let end = Instant::now() + Duration::from_millis(PARSE_MS);
    let mut stop =
        |_: &ParseState| if Instant::now() > end { ControlFlow::Break(()) } else { ControlFlow::Continue(()) };
    let tree = parser.parse_with_options(
        &mut |at, _| text.get(at..).unwrap_or_default(),
        None,
        Some(ParseOptions::new().progress_callback(&mut stop)),
    );
    let Some(tree) = tree else { return Extract::empty(language, State::TimedOut) };
    let root = tree.root_node();
    if root.has_error() {
        out.errors(root);
    }
    match language {
        Language::Python => python::read(&mut out, root),
        Language::Rust => rust::read(&mut out, root),
        Language::Wgsl | Language::Glsl | Language::Cpp => clike::read(&mut out, root),
        Language::Json | Language::Toml | Language::Yaml => config::read(&mut out, root),
        Language::Sql => {}
    }
    out.finish(language)
}

pub(crate) struct Builder<'a> {
    bytes: &'a [u8],
    base: usize,
    /// Offset of the first byte of every line.
    lines: Vec<usize>,
    symbols: Vec<Symbol>,
    relations: Vec<Relation>,
    error_lines: Vec<usize>,
    partial: bool,
    unbound_calls: usize,
    ordinals: HashMap<(&'static str, String), usize>,
    /// Bytes of names kept, and bytes hashed.
    text_bytes: usize,
    hashed_bytes: usize,
}

impl<'a> Builder<'a> {
    fn new(bytes: &'a [u8], base: usize) -> Self {
        let lines = std::iter::once(0)
            .chain(bytes.iter().enumerate().filter(|(_, b)| **b == b'\n').map(|(i, _)| i + 1))
            .collect();
        Self {
            bytes,
            base,
            lines,
            symbols: vec![],
            relations: vec![],
            error_lines: vec![],
            partial: false,
            unbound_calls: 0,
            ordinals: HashMap::new(),
            text_bytes: 0,
            hashed_bytes: 0,
        }
    }
    /// What the grammar saw: the file without its byte order mark.
    fn text(&self) -> &'a [u8] {
        &self.bytes[self.base..]
    }
    fn str(&self, node: Node) -> &'a str {
        std::str::from_utf8(&self.text()[node.byte_range()]).unwrap_or("")
    }
    fn line(&self, byte: usize) -> usize {
        self.lines.partition_point(|start| *start <= byte)
    }
    fn full(&self) -> bool {
        self.symbols.len() >= MAX_SYMBOLS_PER_FILE
            || self.text_bytes >= MAX_TEXT_BYTES
            || self.hashed_bytes >= MAX_HASHED_BYTES
    }
    fn partial(&mut self) {
        self.partial = true;
    }

    fn error(&mut self, byte: usize) {
        self.partial = true;
        let line = self.line(byte + self.base);
        if self.error_lines.len() < 20 && self.error_lines.last() != Some(&line) {
            self.error_lines.push(line);
        }
    }
    fn errors(&mut self, root: Node) {
        let mut cursor = root.walk();
        // Down only where an error is, so a large valid file costs nothing.
        loop {
            let node = cursor.node();
            if node.is_error() || node.is_missing() {
                self.error(node.start_byte());
            }
            if self.error_lines.len() < 20 && !node.is_error() && node.has_error() && cursor.goto_first_child() {
                continue;
            }
            while !cursor.goto_next_sibling() {
                if !cursor.goto_parent() {
                    self.partial();
                    return;
                }
            }
        }
    }

    /// `span` and `name` are ranges in `text()`. `None` when it is left out: then nothing inside it is listed either.
    fn symbol(
        &mut self,
        name: String,
        kind: &'static str,
        span: Range<usize>,
        name_at: usize,
        parent: Option<usize>,
        broken: bool,
    ) -> Option<usize> {
        if self.full() || name.len() > MAX_NAME_BYTES {
            self.partial();
            return None;
        }
        let text = self.text();
        let trimmed = text[span.clone()].trim_ascii_end().len();
        let (start, end) = (span.start + self.base, span.start + trimmed + self.base);
        let next = self.ordinals.entry((kind, name.clone())).or_default();
        let ordinal = *next;
        *next += 1;
        self.text_bytes += name.len();
        // All names of one statement have its span.
        let digest = match self.symbols.last() {
            Some(s) if (s.start_byte, s.end_byte) == (start, end) => s.digest.clone(),
            _ => {
                self.hashed_bytes += end - start;
                hex(&Sha256::digest(&self.bytes[start..end]))
            }
        };
        self.symbols.push(Symbol {
            name,
            kind,
            start_byte: start,
            end_byte: end,
            start_line: self.line(start),
            end_line: self.line(end.saturating_sub(1).max(start)),
            name_line: self.line(name_at + self.base),
            digest,
            partial: broken,
            parent,
            ordinal,
        });
        Some(self.symbols.len() - 1)
    }
    fn node(
        &mut self,
        name: String,
        kind: &'static str,
        whole: Node,
        named: Node,
        parent: Option<usize>,
    ) -> Option<usize> {
        self.symbol(name, kind, whole.byte_range(), named.start_byte(), parent, whole.has_error())
    }
    fn relation(
        &mut self,
        kind: &'static str,
        module: Option<String>,
        name: Option<String>,
        at: usize,
        within: Option<usize>,
    ) {
        let size = module.as_ref().map_or(0, String::len) + name.as_ref().map_or(0, String::len);
        if self.relations.len() >= MAX_SYMBOLS_PER_FILE
            || self.text_bytes >= MAX_TEXT_BYTES
            || size > 2 * MAX_NAME_BYTES
        {
            return self.partial();
        }
        self.text_bytes += size;
        let start_byte = at + self.base;
        self.relations.push(Relation { kind, module, name, start_byte, line: self.line(start_byte), within });
    }
    fn finish(self, language: Language) -> Extract {
        let state = if self.partial { State::Partial } else { State::Complete };
        Extract {
            language,
            parser: language.parser(),
            state,
            error_lines: self.error_lines,
            symbols: self.symbols,
            relations: self.relations,
            unbound_calls: self.unbound_calls,
        }
    }
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Named children, without what the grammar could not read. Nothing is guessed from there.
pub(crate) fn children<'t>(node: Node<'t>) -> Vec<Node<'t>> {
    let mut cursor = node.walk();
    node.named_children(&mut cursor).filter(|n| !n.is_error() && !n.is_missing() && !n.is_extra()).collect()
}
