//! Keys of JSON, TOML and YAML files, two levels deep. Values are never listed:
//! a configuration file can hold something that nobody meant to index. So a key is
//! listed only where the grammar is sure that it is one.
use tree_sitter::Node;

use super::{Builder, children};
use crate::MAX_DEPTH;

const LEVELS: usize = 2;

pub(super) fn read(out: &mut Builder, root: Node) {
    for top in children(root) {
        level(out, top, "", None, 0, 0);
    }
}

/// The name of a pair or table: one plain or quoted word, never a value that stands alone or a nested key.
fn key(out: &Builder, node: Node) -> Option<String> {
    let named = match node.kind() {
        "block_mapping_pair" | "flow_pair" => {
            let parts = children(node.child_by_field_name("key")?);
            let last = parts.last().copied()?;
            matches!(last.kind(), "plain_scalar" | "double_quote_scalar" | "single_quote_scalar").then_some(last)?
        }
        _ => node.child_by_field_name("key").or_else(|| {
            let first = children(node).first().copied()?;
            matches!(first.kind(), "bare_key" | "quoted_key" | "dotted_key").then_some(first)
        })?,
    };
    // Where the grammar lost its way, a value can stand in the place of a key.
    (!node.has_error()).then(|| plain(out, named))
}
fn plain(out: &Builder, node: Node) -> String {
    out.str(node).trim_matches(['"', '\'']).to_owned()
}

fn level(out: &mut Builder, node: Node, prefix: &str, parent: Option<usize>, depth: usize, nested: usize) {
    if out.full() || nested > MAX_DEPTH {
        return out.partial();
    }
    match node.kind() {
        // Wrappers without a key of their own.
        "object" | "document" | "block_node" | "block_mapping" | "flow_node" | "flow_mapping" => {
            for child in children(node) {
                level(out, child, prefix, parent, depth, nested + 1);
            }
        }
        "pair" | "block_mapping_pair" | "flow_pair" => {
            let Some(own) = key(out, node) else { return };
            let parts = children(node);
            let named = node.child_by_field_name("key").unwrap_or(parts[0]);
            let name = format!("{prefix}{own}");
            let Some(symbol) = out.node(name.clone(), "key", node, named, parent) else { return };
            let value = node.child_by_field_name("value").or_else(|| parts.get(1).copied());
            if let (true, Some(value)) = (depth + 1 < LEVELS, value) {
                level(out, value, &format!("{name}."), Some(symbol), depth + 1, nested + 1);
            }
        }
        "table" | "table_array_element" => {
            let Some(name) = key(out, node) else { return };
            let parts = children(node);
            let Some(symbol) = out.node(name.clone(), "table", node, parts[0], parent) else { return };
            for pair in &parts[1..] {
                if pair.kind() == "pair" {
                    level(out, *pair, &format!("{name}."), Some(symbol), LEVELS - 1, nested + 1);
                }
            }
        }
        _ => {}
    }
}
