//! WGSL, GLSL, C and C++: declarations at module, namespace and class level.
//! A preprocessor is not run, so every branch of an `#if` is read.
use tree_sitter::Node;

use super::{Builder, children};
use crate::{MAX_DEPTH, MAX_NAME_BYTES};

pub(super) fn read(out: &mut Builder, root: Node) {
    level(out, root, "", None, None, 0);
}

/// Follows pointers, arrays and initialisers down to the name. True when it declares a function.
fn declarator(node: Node) -> Option<(Node, bool)> {
    let mut at = node;
    let mut function = false;
    for _ in 0..MAX_DEPTH {
        match at.kind() {
            "identifier"
            | "field_identifier"
            | "type_identifier"
            | "qualified_identifier"
            | "destructor_name"
            | "operator_name"
            | "operator_cast" => return Some((at, function)),
            "function_declarator" => function = true,
            _ => {}
        }
        at = at.child_by_field_name("declarator").or_else(|| children(at).into_iter().next())?;
    }
    None
}
/// `Mesh<int>::add` is a member of `Mesh`.
fn plain(name: &str) -> String {
    let (mut depth, mut out) = (0usize, String::new());
    for c in name.chars() {
        match c {
            '<' => depth += 1,
            '>' => depth = depth.saturating_sub(1),
            c if depth == 0 && !c.is_whitespace() => out.push(c),
            _ => {}
        }
    }
    if out.contains("operator") { name.split_whitespace().collect::<Vec<_>>().join(" ") } else { out }
}

fn level(out: &mut Builder, node: Node, prefix: &str, parent: Option<usize>, class: Option<&str>, depth: usize) {
    if depth > MAX_DEPTH || prefix.len() > MAX_NAME_BYTES || out.full() {
        return out.partial();
    }
    for item in children(node) {
        one(out, item, item, prefix, parent, class, depth);
    }
}

fn one(
    out: &mut Builder,
    item: Node,
    whole: Node,
    prefix: &str,
    parent: Option<usize>,
    class: Option<&str>,
    depth: usize,
) {
    if depth > MAX_DEPTH {
        return out.partial();
    }
    let simple = match item.kind() {
        "struct_decl" => Some("struct"),
        "type_alias_decl" | "alias_declaration" | "concept_definition" => Some("type"),
        "global_value_decl" => Some("constant"),
        "preproc_def" | "preproc_function_def" => Some("macro"),
        _ => None,
    };
    if let (Some(kind), Some(named)) = (simple, item.child_by_field_name("name")) {
        let prefix = if kind == "macro" { "" } else { prefix };
        out.node(format!("{prefix}{}", out.str(named)), kind, whole, named, parent);
        return;
    }
    match item.kind() {
        "global_decl" => {
            for child in children(item) {
                one(out, child, item, prefix, parent, class, depth + 1);
            }
        }
        "global_variable_decl" => {
            if let Some(named) = item
                .child_by_field_name("name")
                .or_else(|| children(item).into_iter().find_map(|c| c.child_by_field_name("name")))
            {
                out.node(out.str(named).to_owned(), "variable", whole, named, parent);
            }
        }
        "function_decl" => {
            if let Some(named) = children(item).into_iter().find_map(|c| c.child_by_field_name("name")) {
                out.node(out.str(named).to_owned(), "function", whole, named, parent);
            }
        }
        "function_definition" => {
            if let Some((named, _)) = item.child_by_field_name("declarator").and_then(declarator) {
                let name = plain(out.str(named));
                let kind = if class.is_some() || name.contains("::") { "method" } else { "function" };
                out.node(format!("{prefix}{name}"), kind, whole, named, parent);
            }
        }
        "namespace_definition" => {
            let name = item.child_by_field_name("name").map(|n| out.str(n).to_owned());
            if let Some(body) = item.child_by_field_name("body") {
                level(
                    out,
                    body,
                    &name.map_or(prefix.to_owned(), |n| format!("{prefix}{n}::")),
                    parent,
                    None,
                    depth + 1,
                );
            }
        }
        "linkage_specification" => {
            if let Some(body) = item.child_by_field_name("body") {
                if body.kind() == "declaration_list" {
                    level(out, body, prefix, parent, None, depth + 1);
                } else {
                    one(out, body, body, prefix, parent, None, depth + 1);
                }
            }
        }
        "template_declaration" => {
            if let Some(inner) = children(item).pop() {
                one(out, inner, item, prefix, parent, class, depth + 1);
            }
        }
        "preproc_ifdef" | "preproc_if" | "preproc_else" | "preproc_elif" => {
            level(out, item, prefix, parent, class, depth + 1)
        }
        "preproc_include" => {
            if let Some(path) = item.child_by_field_name("path") {
                let local = path.kind() == "string_literal";
                out.relation(
                    if local { "include" } else { "include-system" },
                    Some(out.str(path).trim_matches(['"', '<', '>']).to_owned()),
                    None,
                    item.start_byte(),
                    parent,
                );
            }
        }
        "struct_specifier" | "class_specifier" | "union_specifier" | "enum_specifier" => {
            types(out, item, whole, prefix, parent, depth)
        }
        "declaration" | "field_declaration" | "type_definition" => {
            if let Some(inner) = item.child_by_field_name("type") {
                types(out, inner, whole, prefix, parent, depth);
            }
            let typedef = item.kind() == "type_definition";
            let mut cursor = item.walk();
            let names: Vec<_> = item.children_by_field_name("declarator", &mut cursor).filter_map(declarator).collect();
            if names.is_empty() {
                block(out, item, whole, prefix, parent);
            }
            for (named, function) in names {
                let kind = if typedef {
                    "type"
                } else if function {
                    if class.is_some() { "method" } else { "function" }
                } else if class.is_some() {
                    "field"
                } else {
                    "variable"
                };
                // A field of a struct is part of its struct. Listing each would drown the declarations.
                if kind != "field" {
                    out.node(format!("{prefix}{}", plain(out.str(named))), kind, whole, named, parent);
                }
            }
        }
        _ => {}
    }
}

/// `uniform Name { ... } instance;` has no declarator. Its first identifier is the name of the block.
fn block(out: &mut Builder, item: Node, whole: Node, prefix: &str, parent: Option<usize>) {
    let parts = children(item);
    if parts.iter().any(|p| p.kind() == "field_declaration_list")
        && let Some(named) = parts.iter().find(|p| p.kind() == "identifier")
    {
        out.node(format!("{prefix}{}", out.str(*named)), "block", whole, *named, parent);
    }
}

fn types(out: &mut Builder, item: Node, whole: Node, prefix: &str, parent: Option<usize>, depth: usize) {
    let kind = match item.kind() {
        "struct_specifier" => "struct",
        "class_specifier" => "class",
        "union_specifier" => "union",
        "enum_specifier" => "enum",
        _ => return,
    };
    // Without a body it only mentions a type.
    let (Some(named), Some(body)) = (item.child_by_field_name("name"), item.child_by_field_name("body")) else {
        return;
    };
    let name = format!("{prefix}{}", plain(out.str(named)));
    let Some(symbol) = out.node(name.clone(), kind, whole, named, parent) else { return };
    if kind != "enum" {
        level(out, body, &format!("{name}::"), Some(symbol), Some(&name), depth + 1);
    }
}
