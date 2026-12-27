//! Keys of JSON, TOML and YAML files, two levels deep. Values are never listed:
//! a configuration file can hold something that nobody meant to index.
use tree_sitter::Node;

use super::{Builder, children};

const LEVELS: usize = 2;

pub(super) fn read(out: &mut Builder, root: Node) {
    for top in children(root) {
        level(out, top, "", None, 0);
    }
}

fn key(out: &Builder, node: Node) -> String {
    out.str(node).trim_matches(['"', '\'']).to_owned()
}

fn level(out: &mut Builder, node: Node, prefix: &str, parent: Option<usize>, depth: usize) {
    if out.full() {
        return out.partial();
    }
    match node.kind() {
        // Wrappers without a key of their own.
        "object" | "document" | "block_node" | "block_mapping" | "flow_node" | "flow_mapping" => {
            for child in children(node) {
                level(out, child, prefix, parent, depth);
            }
        }
        "pair" | "block_mapping_pair" | "flow_pair" => {
            let parts = children(node);
            let named = node.child_by_field_name("key").or_else(|| parts.first().copied());
            let Some(named) = named else { return };
            let name = format!("{prefix}{}", key(out, named));
            let symbol = out.node(name.clone(), "key", node, named, parent);
            let value = node.child_by_field_name("value").or_else(|| parts.get(1).copied());
            if let (true, Some(value)) = (depth + 1 < LEVELS, value) {
                level(out, value, &format!("{name}."), Some(symbol), depth + 1);
            }
        }
        "table" | "table_array_element" => {
            let parts = children(node);
            let Some(named) = parts.first() else { return };
            let name = key(out, *named);
            let symbol = out.node(name.clone(), "table", node, *named, parent);
            for pair in &parts[1..] {
                if pair.kind() == "pair" {
                    level(out, *pair, &format!("{name}."), Some(symbol), LEVELS - 1);
                }
            }
        }
        _ => {}
    }
}
