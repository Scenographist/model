//! Rust: items, associated items, `mod` and `use`. Macros are not expanded.
use tree_sitter::Node;

use super::{Builder, children};
use crate::{MAX_DEPTH, MAX_NAME_BYTES, MAX_SYMBOLS_PER_FILE};

pub(super) fn read(out: &mut Builder, root: Node) {
    items(out, root, "", None, None, 0);
}

fn items(out: &mut Builder, node: Node, prefix: &str, parent: Option<usize>, holder: Option<&str>, depth: usize) {
    if depth > MAX_DEPTH || prefix.len() > MAX_NAME_BYTES || out.full() {
        return out.partial();
    }
    // Attributes stand before the item, as siblings.
    let mut from: Option<usize> = None;
    for item in children(node) {
        if item.kind() == "attribute_item" {
            from.get_or_insert(item.start_byte());
            continue;
        }
        let start = from.take().unwrap_or(item.start_byte());
        let kind = match item.kind() {
            "function_item" | "function_signature_item" => {
                if holder.is_some() {
                    "method"
                } else {
                    "function"
                }
            }
            "struct_item" => "struct",
            "enum_item" => "enum",
            "union_item" => "union",
            "trait_item" => "trait",
            "type_item" | "associated_type" => "type",
            "const_item" => "constant",
            "static_item" => "static",
            "macro_definition" => "macro",
            "mod_item" => "module",
            "impl_item" => {
                // The generics of `impl<T> Mesh<T>` say nothing about which type it is for.
                let named = item.child_by_field_name("type");
                let name = named
                    .map(|t| if t.kind() == "generic_type" { t.child_by_field_name("type").unwrap_or(t) } else { t })
                    .map(|t| out.str(t).to_owned());
                if let (Some(name), Some(body)) = (name, item.child_by_field_name("body")) {
                    items(out, body, &format!("{prefix}{name}::"), parent, Some(&name), depth + 1);
                }
                continue;
            }
            "foreign_mod_item" => {
                if let Some(body) = item.child_by_field_name("body") {
                    items(out, body, prefix, parent, None, depth + 1);
                }
                continue;
            }
            "use_declaration" => {
                let mut paths = vec![];
                if let Some(argument) = item.child_by_field_name("argument") {
                    uses(out, argument, String::new(), &mut paths, 0);
                }
                for (path, at) in paths {
                    out.relation("use", Some(path), None, at, parent);
                }
                continue;
            }
            _ => continue,
        };
        let Some(named) = item.child_by_field_name("name") else { continue };
        let name = format!("{prefix}{}", out.str(named));
        let whole = start..item.end_byte();
        let Some(symbol) = out.symbol(name.clone(), kind, whole, named.start_byte(), parent, item.has_error()) else {
            continue;
        };
        match (item.kind(), item.child_by_field_name("body")) {
            ("mod_item", None) => out.relation("module", Some(name), None, item.start_byte(), parent),
            ("mod_item", Some(body)) => items(out, body, &format!("{name}::"), Some(symbol), None, depth + 1),
            ("trait_item", Some(body)) => items(out, body, &format!("{name}::"), Some(symbol), Some(&name), depth + 1),
            // Items inside a function body.
            ("function_item", Some(body)) => items(out, body, &format!("{name}::"), Some(symbol), None, depth + 1),
            _ => {}
        }
    }
}

fn uses(out: &mut Builder, node: Node, prefix: String, into: &mut Vec<(String, usize)>, depth: usize) {
    let join = |tail: &str| if prefix.is_empty() { tail.to_owned() } else { format!("{prefix}::{tail}") };
    if depth > MAX_DEPTH || prefix.len() > MAX_NAME_BYTES || into.len() >= MAX_SYMBOLS_PER_FILE {
        return out.partial();
    }
    match node.kind() {
        "use_list" => {
            for child in children(node) {
                uses(out, child, prefix.clone(), into, depth + 1);
            }
        }
        "scoped_use_list" => {
            let prefix = node.child_by_field_name("path").map_or(prefix.clone(), |p| join(out.str(p)));
            if let Some(list) = node.child_by_field_name("list") {
                uses(out, list, prefix, into, depth + 1);
            }
        }
        "use_as_clause" => {
            if let Some(path) = node.child_by_field_name("path") {
                uses(out, path, prefix, into, depth + 1);
            }
        }
        "use_wildcard" => {
            if let Some(path) = node.named_child(0) {
                into.push((format!("{}::*", join(out.str(path))), node.start_byte()));
            }
        }
        "self" => into.push((prefix, node.start_byte())),
        _ => into.push((join(out.str(node)), node.start_byte())),
    }
}
