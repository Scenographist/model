//! From the bytes of one file to its declarations and relations.
mod clike;
mod config;
mod python;
mod python_text;
mod rust;
mod sql;
mod tables;
mod texts;

use std::collections::{HashMap, HashSet};
use std::ops::{ControlFlow, Range};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tree_sitter::{Node, ParseOptions, ParseState, Parser};

use crate::{
    Language, MAX_FILE_BYTES, MAX_HASHED_BYTES, MAX_NAME_BYTES, MAX_SYMBOLS_PER_FILE, MAX_TEXT_BYTES, PARSE_MS,
    Refused, Result,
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
    /// Python: the file binds the name in another way as well, so it can hold something else than this.
    #[serde(skip)]
    pub twice: bool,
    /// Python: calling the class may give something else than an instance of it.
    #[serde(skip)]
    pub odd: bool,
    /// Python: how many bases the class has, resolved or not.
    #[serde(skip)]
    pub bases: usize,
}

/// How a relation is to be resolved, where its names alone do not say it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Via {
    #[default]
    Name,
    /// `self.method()`: `name` is `Class.method` of the class around it.
    Own,
    /// `x = Class()` and then `x.method()`.
    Made,
    /// `module` is a path from the folder of this file.
    Folder,
    /// `module` is a path from the folder where the program runs, which nobody wrote down.
    Anywhere,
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
    #[serde(skip)]
    pub via: Via,
}

/// A name that a file binds to something of another one, so that a third file can import it from here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pass {
    pub name: String,
    pub module: String,
    pub member: Option<String>,
}

/// What the caller's own parser found in a file of a language that is not parsed here.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "as", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Found {
    /// The pieces of a string as byte ranges of the file, `null` where something is put in.
    Text { parts: Vec<Option<(usize, usize)>> },
    /// A path that is given to something that starts a program (`starts`) or that only names a file (`path`).
    Path { at: usize, path: String, from: From, starts: bool },
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum From {
    Folder,
    Anywhere,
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
    /// Strings that begin as a query and could not be read, or whose table is put in while the program runs.
    pub unread_queries: usize,
    /// Tables that a string of this file creates. A query beside it may mean that one.
    #[serde(skip)]
    pub own_tables: HashSet<String>,
    #[serde(skip)]
    pub passes: Vec<Pass>,
}

impl Extract {
    pub(crate) fn empty(language: Language, state: State) -> Self {
        Self {
            language,
            parser: language.parser(),
            state,
            error_lines: vec![],
            symbols: vec![],
            relations: vec![],
            unbound_calls: 0,
            unread_queries: 0,
            own_tables: HashSet::new(),
            passes: vec![],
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

/// For a file whose strings the caller's parser found. Every range has to lie in the file, between two characters.
pub fn extract_found(language: Language, bytes: &[u8], found: &[Found], partial: bool) -> Result<Extract> {
    if bytes.len() > MAX_FILE_BYTES {
        return Ok(Extract::empty(language, State::TooLarge));
    }
    let Ok(text) = std::str::from_utf8(bytes) else { return Ok(Extract::empty(language, State::NotUtf8)) };
    let mut last = 0;
    for f in found {
        let ok = match f {
            Found::Path { at, path, .. } => {
                text.is_char_boundary(*at) && *at < text.len() && !path.is_empty() && path.len() <= MAX_NAME_BYTES
            }
            // In order and apart from each other, so all of them together are no longer than the file.
            Found::Text { parts } => parts.iter().flatten().all(|(from, to)| {
                let ok = last <= *from && from <= to && text.is_char_boundary(*from) && text.is_char_boundary(*to);
                last = *to;
                ok
            }),
        };
        if !ok {
            return Err(Refused("invalid-found"));
        }
    }
    let read = || {
        let mut out = Builder::new(bytes, 0);
        out.partial = partial;
        for f in found {
            match f {
                Found::Text { parts } => {
                    texts::read(&mut out, &texts::Text { parts: parts.clone(), escapes: true }, |_, _| None)
                }
                // A picture or a folder would only read `unknown`, whether it is there or not.
                Found::Path { path, .. } if Language::of(path).is_none() => {}
                Found::Path { at, path, from, starts } => {
                    let via = if *from == From::Folder { Via::Folder } else { Via::Anywhere };
                    let kind = if *starts { "starts" } else { "path" };
                    out.relate(kind, Some(path.clone()), None, *at, None, via);
                }
            }
        }
        out.finish(language)
    };
    Ok(std::panic::catch_unwind(read).unwrap_or_else(|_| Extract::empty(language, State::Failed)))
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
        Language::Sql | Language::Script => {}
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
    /// Bytes of queries that were given to the parser, in all readings.
    read_bytes: usize,
    unread_queries: usize,
    own_tables: HashSet<String>,
    passes: Vec<Pass>,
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
            read_bytes: 0,
            unread_queries: 0,
            own_tables: HashSet::new(),
            passes: vec![],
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
            twice: false,
            odd: false,
            bases: 0,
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
        self.relate(kind, module, name, at, within, Via::Name);
    }
    fn relate(
        &mut self,
        kind: &'static str,
        module: Option<String>,
        name: Option<String>,
        at: usize,
        within: Option<usize>,
        via: Via,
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
        self.relations.push(Relation { kind, module, name, start_byte, line: self.line(start_byte), within, via });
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
            unread_queries: self.unread_queries,
            own_tables: self.own_tables,
            passes: self.passes,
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
