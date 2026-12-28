//! Python: what the strings of a file say to other languages, and what the file changes by hand.
use std::collections::{HashMap, HashSet};

use tree_sitter::Node;

use super::texts::{self, Text};
use super::{Builder, Via, children};
use crate::MAX_DEPTH;

/// Read once over the whole file, before the scopes.
#[derive(Default)]
pub(super) struct Whole<'t> {
    /// Attributes that are assigned somewhere, on whatever object. A method of that name can be another one by then.
    pub stored: HashSet<&'t str>,
    /// Names that are changed in a way that binds nothing new: `x += 1`, `del x`, `global x`, `case x:`.
    pub touched: HashSet<&'t str>,
    /// Names of a `global` statement.
    pub global: HashSet<&'t str>,
    strings: Vec<Node<'t>>,
    /// Outermost expressions that could be a path.
    paths: Vec<Node<'t>>,
    /// What a name of the module is assigned, and how often the name is bound anywhere in the file.
    constants: HashMap<&'t str, Node<'t>>,
    bound: HashMap<&'t str, usize>,
}

/// Whether an identifier stands where its parent binds it. `above` is the parent of that one.
fn binds(field: Option<&str>, parent: Node, above: Option<Node>) -> bool {
    let is = |name: &str| field == Some(name);
    match parent.kind() {
        "parameters" | "lambda_parameters" | "typed_parameter" | "list_splat_pattern" | "dictionary_splat_pattern" => {
            true
        }
        "default_parameter"
        | "typed_default_parameter"
        | "named_expression"
        | "function_definition"
        | "class_definition" => is("name"),
        "aliased_import" => is("alias"),
        "dotted_name" => above.is_some_and(|p| p.kind().starts_with("import") || p.kind().ends_with("_pattern")),
        _ => false,
    }
}

fn is_string(node: Node) -> bool {
    matches!(node.kind(), "string" | "concatenated_string")
}
fn operator(node: Node, wanted: &str) -> bool {
    node.kind() == "binary_operator" && node.child_by_field_name("operator").is_some_and(|o| o.kind() == wanted)
}
/// `"a" + b + "c"` with a string at its left end.
fn is_sum(mut node: Node) -> bool {
    while operator(node, "+") {
        let Some(left) = node.child_by_field_name("left") else { return false };
        if is_string(left) {
            return true;
        }
        node = left;
    }
    false
}

pub(super) fn survey<'t>(out: &Builder<'t>, root: Node<'t>) -> Whole<'t> {
    /// A node with what is above it. Asking a node for its parent walks down from the root each time.
    #[derive(Clone, Copy)]
    struct Step<'t> {
        node: Node<'t>,
        field: Option<&'t str>,
        parent: Option<Node<'t>>,
        above: Option<Node<'t>>,
        /// Something is assigned to it.
        target: bool,
        /// A string or a path around it was taken already.
        text: bool,
        path: bool,
    }
    let mut whole = Whole::default();
    let (field, parent, above) = (None, None, None);
    let mut open = vec![Step { node: root, field, parent, above, target: false, text: false, path: false }];
    while let Some(Step { node, field, parent, above, target, mut text, mut path }) = open.pop() {
        match node.kind() {
            "identifier" => {
                let name = out.str(node);
                if target || parent.is_some_and(|p| binds(field, p, above)) {
                    *whole.bound.entry(name).or_default() += 1;
                }
                let changes = match parent.map(|p| p.kind()) {
                    Some("delete_statement" | "case_pattern" | "splat_pattern") => true,
                    Some("dotted_name") => above.is_some_and(|p| p.kind().ends_with("_pattern")),
                    _ => false,
                };
                if changes {
                    whole.touched.insert(name);
                }
            }
            "attribute" if target => {
                whole.stored.extend(node.child_by_field_name("attribute").map(|n| out.str(n)));
            }
            "global_statement" | "nonlocal_statement" => {
                let names = children(node).into_iter().map(|n| out.str(n));
                whole.touched.extend(names.clone());
                if node.kind() == "global_statement" {
                    whole.global.extend(names);
                }
            }
            "augmented_assignment" => {
                whole.touched.extend(node.child_by_field_name("left").map(|n| out.str(n)));
            }
            // A string on its own is a comment.
            "expression_statement" if node.named_child_count() == 1 && node.named_child(0).is_some_and(is_string) => {
                continue;
            }
            "assignment" if above.is_some_and(|p| p.kind() == "module") => {
                if let Some(left) = node.child_by_field_name("left").filter(|l| l.kind() == "identifier") {
                    whole.constants.extend(node.child_by_field_name("right").map(|right| (out.str(left), right)));
                }
            }
            _ => {}
        }
        // The left end of a sum was looked at with the whole of it.
        let inner = field == Some("left") && parent.is_some_and(|p| operator(p, "+"));
        if !text && (is_string(node) || (!inner && is_sum(node))) {
            whole.strings.push(node);
            text = true;
        }
        if !path && (matches!(node.kind(), "call" | "attribute" | "subscript") || operator(node, "/")) {
            whole.paths.push(node);
            path = true;
        }
        let (text, path) = (text && node.kind() != "interpolation", path && node.kind() != "argument_list");
        let mut cursor = node.walk();
        let mut more = cursor.goto_first_child();
        while more {
            let field = cursor.field_name();
            let target = match node.kind() {
                "assignment" | "augmented_assignment" | "for_statement" | "for_in_clause" => field == Some("left"),
                "delete_statement" | "as_pattern_target" => true,
                "attribute" | "subscript" | "call" => false,
                _ => target,
            };
            // The arguments of a call are expressions of their own.
            open.push(Step { node: cursor.node(), field, parent: Some(node), above: parent, target, text, path });
            more = cursor.goto_next_sibling();
        }
    }
    // The stack gives them from the end.
    whole.strings.sort_unstable_by_key(|n| n.start_byte());
    whole.paths.sort_unstable_by_key(|n| n.start_byte());
    whole
}

pub(super) fn read(out: &mut Builder, whole: &Whole) {
    // The innermost declaration around a byte. Declarations come in the order in which they were found.
    let within = |out: &Builder, at: usize| {
        (0..out.symbols.len())
            .filter(|s| out.symbols[*s].kind != "variable" && out.symbols[*s].start_byte <= at + out.base)
            .filter(|s| at + out.base < out.symbols[*s].end_byte)
            .min_by_key(|s| out.symbols[*s].end_byte - out.symbols[*s].start_byte)
    };
    for node in &whole.strings {
        let mut text = Text { parts: vec![], escapes: true };
        if pieces(out, *node, &mut text, 0) {
            texts::read(out, &text, within);
        }
        if out.relations.len() >= crate::MAX_SYMBOLS_PER_FILE {
            return;
        }
    }
    for node in &whole.paths {
        // `path.read_text()` names what it is called on.
        let (mut node, mut found) = (*node, place(out, whole, *node, 0));
        for _ in 0..MAX_DEPTH {
            if found.is_some() {
                break;
            }
            let Some(inner) = node.child_by_field_name(if node.kind() == "call" { "function" } else { "object" })
            else {
                break;
            };
            node = inner;
            found = place(out, whole, node, 0);
        }
        if let Some(path) = found.filter(|p| super::Language::of(p).is_some()) {
            let at = node.start_byte();
            let around = within(out, at);
            out.relate("path", Some(path), None, at, around, Via::Folder);
        }
    }
}

/// The parts of a string. False when it is nothing that can be read, such as a mix of raw and other strings.
fn pieces(out: &Builder, node: Node, text: &mut Text, depth: usize) -> bool {
    if depth > MAX_DEPTH {
        return false;
    }
    match node.kind() {
        "string" => {
            let mut cursor = node.walk();
            for part in node.children(&mut cursor) {
                match part.kind() {
                    "string_start" => {
                        let raw = out.str(part).to_lowercase().contains('r');
                        if text.parts.iter().any(Option::is_some) && text.escapes == raw {
                            return false;
                        }
                        text.escapes = !raw;
                    }
                    "string_content" => text.parts.push(Some((part.start_byte(), part.end_byte()))),
                    "interpolation" => text.parts.push(None),
                    _ => {}
                }
            }
            true
        }
        "concatenated_string" => children(node).into_iter().all(|n| pieces(out, n, text, depth + 1)),
        "binary_operator" if operator(node, "+") => ["left", "right"]
            .iter()
            .all(|f| node.child_by_field_name(f).is_some_and(|n| pieces(out, n, text, depth + 1))),
        _ => {
            text.parts.push(None);
            true
        }
    }
}

/// A plain string, as written.
fn literal<'t>(out: &Builder<'t>, node: Node<'t>) -> Option<&'t str> {
    let parts = children(node);
    match parts[..] {
        [_, content, _] if node.kind() == "string" && content.kind() == "string_content" => {
            Some(out.str(content)).filter(|s| !s.contains('\\') && !s.starts_with('/'))
        }
        _ => None,
    }
}

/// A path that begins at `__file__` and goes on with plain strings only, from the folder of the file. `.` is
/// that folder and `None` anything else.
fn place(out: &Builder, whole: &Whole, node: Node, depth: usize) -> Option<String> {
    // The file itself, before `.parent` or `dirname` takes its name off.
    const FILE: &str = "\0";
    fn up(path: String) -> String {
        if path == FILE {
            return ".".into();
        }
        match path.rsplit_once('/') {
            _ if path == "." || path == ".." || path.ends_with("/..") => format!("{path}/.."),
            Some((dir, _)) => dir.to_owned(),
            None => ".".into(),
        }
    }
    let down = |path: String, more: &str| (path != FILE).then(|| format!("{path}/{more}"));
    fn go(
        out: &Builder,
        whole: &Whole,
        node: Node,
        depth: usize,
        down: &dyn Fn(String, &str) -> Option<String>,
    ) -> Option<String> {
        if depth > MAX_DEPTH {
            return None;
        }
        let next = |n: Node| go(out, whole, n, depth + 1, down);
        let clean = |s: &str| !s.is_empty() && !s.split('/').any(|p| p == ".." || p == "." || p.is_empty());
        match node.kind() {
            "identifier" => match out.str(node) {
                "__file__" => Some(FILE.into()),
                name if whole.touched.contains(name) || whole.bound.get(name) != Some(&1) => None,
                name => next(*whole.constants.get(name)?),
            },
            "parenthesized_expression" => next(node.named_child(0)?),
            "binary_operator" if operator(node, "/") => {
                let more = literal(out, node.child_by_field_name("right")?).filter(|s| clean(s))?;
                down(next(node.child_by_field_name("left")?)?, more)
            }
            "attribute" => {
                let object = node.child_by_field_name("object")?;
                (out.str(node.child_by_field_name("attribute")?) == "parent").then(|| next(object))?.map(up)
            }
            "subscript" => {
                let parents = node.child_by_field_name("value").filter(|v| v.kind() == "attribute")?;
                let times: usize = out.str(node.child_by_field_name("subscript")?).parse().ok().filter(|n| *n < 32)?;
                if out.str(parents.child_by_field_name("attribute")?) != "parents" {
                    return None;
                }
                (0..=times).try_fold(next(parents.child_by_field_name("object")?)?, |p, _| Some(up(p)))
            }
            "call" => {
                let function = node.child_by_field_name("function")?;
                let given = children(node.child_by_field_name("arguments")?);
                let rest = |from: usize| -> Option<String> {
                    let all: Option<Vec<&str>> =
                        given[from..].iter().map(|n| literal(out, *n).filter(|s| clean(s))).collect();
                    all.filter(|a| !a.is_empty()).map(|a| a.join("/"))
                };
                match out.str(function) {
                    "Path" | "pathlib.Path" | "str" | "os.path.abspath" | "os.path.realpath" | "os.fspath"
                        if given.len() == 1 =>
                    {
                        return next(given[0]);
                    }
                    "os.path.dirname" if given.len() == 1 => return next(given[0]).map(up),
                    "os.path.join" | "Path" | "pathlib.Path" if given.len() > 1 => {
                        return down(next(given[0])?, &rest(1)?);
                    }
                    _ => {}
                }
                let object = function.child_by_field_name("object")?;
                match out.str(function.child_by_field_name("attribute")?) {
                    "resolve" | "absolute" | "as_posix" if given.is_empty() => next(object),
                    "joinpath" => down(next(object)?, &rest(0)?),
                    "with_name" if given.len() == 1 => {
                        let name = rest(0).filter(|n| !n.contains('/'))?;
                        down(up(next(object)?), &name)
                    }
                    _ => None,
                }
            }
            _ => None,
        }
    }
    go(out, whole, node, depth, &down).filter(|p| p != FILE)
}
