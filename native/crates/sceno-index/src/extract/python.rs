//! Python: what each scope binds, and calls whose target the file itself names.
use std::collections::{HashMap, HashSet};

use tree_sitter::Node;

use super::{Builder, children};
use crate::MAX_DEPTH;

#[derive(Clone)]
enum Bound {
    Module(String),
    Member(String, String),
    Here(String),
    Local,
}

struct Scope {
    names: HashMap<String, Bound>,
    prefix: String,
    symbol: Option<usize>,
    class: bool,
}

pub(super) fn read(out: &mut Builder, root: Node) {
    let mut scopes = vec![];
    body(out, root, Scope { names: HashMap::new(), prefix: String::new(), symbol: None, class: false }, &mut scopes);
}

/// The names that a target binds. An attribute or a subscript binds none.
fn targets<'t>(node: Node<'t>, into: &mut Vec<Node<'t>>) {
    match node.kind() {
        "identifier" => into.push(node),
        "pattern_list"
        | "tuple_pattern"
        | "list_pattern"
        | "list_splat_pattern"
        | "parenthesized_expression"
        | "tuple"
        | "list"
        | "as_pattern_target"
        | "expression_list" => {
            for child in children(node) {
                targets(child, into);
            }
        }
        _ => {}
    }
}

struct Def<'t> {
    whole: Node<'t>,
    node: Node<'t>,
}
#[derive(Default)]
struct Found<'t> {
    variables: Vec<(Node<'t>, Node<'t>)>,
    definitions: Vec<Def<'t>>,
    imports: Vec<Node<'t>>,
    calls: Vec<Node<'t>>,
    outer: HashSet<String>,
    caught: Vec<String>,
    too_deep: bool,
}

fn caught(out: &Builder, node: Node) -> Option<String> {
    let mut names = vec![];
    targets(node.child_by_field_name("alias")?, &mut names);
    names.first().map(|n| out.str(*n).to_owned())
}

/// Everything of one scope, without what nested functions and classes hold.
fn collect<'t>(out: &Builder, node: Node<'t>, statement: Node<'t>, depth: usize, found: &mut Found<'t>) {
    if depth > MAX_DEPTH * 4 {
        found.too_deep = true;
        return;
    }
    for child in children(node) {
        let statement = if node.kind() == "module" || node.kind() == "block" { child } else { statement };
        let bind = |field: &str, found: &mut Found<'t>| {
            let mut names = vec![];
            if let Some(target) = child.child_by_field_name(field) {
                targets(target, &mut names);
            }
            found.variables.extend(names.into_iter().map(|n| (n, statement)));
        };
        match child.kind() {
            "decorated_definition" => {
                if let Some(node) = child.child_by_field_name("definition") {
                    found.definitions.push(Def { whole: child, node });
                }
                // The arguments of a decorator are evaluated in this scope.
                for decorator in children(child).into_iter().filter(|c| c.kind() == "decorator") {
                    collect(out, decorator, statement, depth + 1, found);
                }
                continue;
            }
            "function_definition" | "class_definition" => {
                found.definitions.push(Def { whole: child, node: child });
                continue;
            }
            // Names inside these belong to a scope of their own. A call in there is not bound.
            "lambda" => continue,
            "import_statement" | "import_from_statement" | "future_import_statement" => {
                found.imports.push(child);
                continue;
            }
            "global_statement" | "nonlocal_statement" => {
                found.outer.extend(children(child).into_iter().map(|n| out.str(n).to_owned()));
                continue;
            }
            "assignment" | "for_statement" => bind("left", found),
            "named_expression" => bind("name", found),
            "type_alias_statement" => {
                if let Some(name) = child.child_by_field_name("left").and_then(|n| n.named_child(0))
                    && name.kind() == "identifier"
                {
                    found.variables.push((name, statement));
                }
            }
            // Python deletes the name of a caught error after its handler.
            "as_pattern" if node.kind().starts_with("except") => found.caught.extend(caught(out, child)),
            "as_pattern" => bind("alias", found),
            "call" => found.calls.push(child),
            _ => {}
        }
        collect(out, child, statement, depth + 1, found);
    }
}

fn imports(out: &mut Builder, node: Node, names: &mut HashMap<String, Bound>, within: Option<usize>) {
    let from = node.child_by_field_name("module_name");
    let mut cursor = node.walk();
    let items: Vec<Node> = node.children_by_field_name("name", &mut cursor).collect();
    if let (Some(from), true) = (from, items.is_empty()) {
        // `from x import *` binds names that this file does not say.
        return out.relation("import-all", Some(out.str(from).to_owned()), None, node.start_byte(), within);
    }
    for item in items {
        let (path, alias) = if item.kind() == "aliased_import" {
            (item.child_by_field_name("name"), item.child_by_field_name("alias"))
        } else {
            (Some(item), None)
        };
        let Some(path) = path.map(|p| out.str(p).to_owned()) else { continue };
        let alias = alias.map(|a| out.str(a).to_owned());
        if let Some(from) = from {
            let module = out.str(from).to_owned();
            names.insert(alias.unwrap_or_else(|| path.clone()), Bound::Member(module.clone(), path.clone()));
            out.relation("import", Some(module), Some(path), item.start_byte(), within);
        } else {
            // `import a.b` binds `a`, and `a.b.f()` is then a call into `a.b`.
            names.insert(alias.unwrap_or_else(|| path.clone()), Bound::Module(path.clone()));
            out.relation("import", Some(path), None, item.start_byte(), within);
        }
    }
}

fn body(out: &mut Builder, node: Node, mut scope: Scope, outer: &mut Vec<Scope>) {
    if outer.len() > MAX_DEPTH || out.full() {
        return out.partial();
    }
    let mut found = Found::default();
    collect(out, node, node, 0, &mut found);
    if found.too_deep {
        out.partial();
    }
    for node in &found.imports {
        imports(out, *node, &mut scope.names, scope.symbol);
    }

    let mut nested = vec![];
    for Def { whole, node } in found.definitions {
        let Some(named) = node.child_by_field_name("name") else { continue };
        let own = out.str(named).to_owned();
        let kind = if node.kind() == "class_definition" {
            "class"
        } else if scope.class {
            "method"
        } else {
            "function"
        };
        let name = format!("{}{own}", scope.prefix);
        let symbol = out.node(name.clone(), kind, whole, named, scope.symbol);
        scope.names.insert(own, Bound::Here(name.clone()));
        nested.push((node, name, symbol, kind == "class"));
    }
    for name in found.caught {
        scope.names.insert(name, Bound::Local);
    }
    let function = scope.symbol.is_some() && !scope.class;
    let mut seen = HashSet::new();
    for (name, statement) in found.variables {
        let own = out.str(name);
        if found.outer.contains(own) || !seen.insert(own) {
            continue;
        }
        // A name that is a definition or an import as well can hold either: a call to it is not bound.
        let twice = scope.names.insert(own.to_owned(), Bound::Local).is_some_and(|b| !matches!(b, Bound::Local));
        // The locals of a function are no declarations that anybody else can name.
        if !function && !twice {
            out.node(format!("{}{own}", scope.prefix), "variable", statement, name, scope.symbol);
        }
    }
    outer.push(scope);
    for call in found.calls {
        bind_call(out, call, outer);
    }
    for (node, name, symbol, class) in nested {
        let mut names = HashMap::new();
        if let Some(parameters) = node.child_by_field_name("parameters") {
            for p in children(parameters) {
                parameter(out, p, &mut names);
            }
        }
        if let Some(block) = node.child_by_field_name("body") {
            body(out, block, Scope { names, prefix: format!("{name}."), symbol: Some(symbol), class }, outer);
        }
    }
    outer.pop();
}

fn parameter(out: &Builder, node: Node, names: &mut HashMap<String, Bound>) {
    let named = if node.kind() == "identifier" {
        Some(node)
    } else {
        node.child_by_field_name("name")
            .or_else(|| children(node).into_iter().find(|c| c.kind() == "identifier" || c.kind().ends_with("_pattern")))
    };
    match named {
        Some(n) if n.kind() == "identifier" => {
            names.insert(out.str(n).to_owned(), Bound::Local);
        }
        Some(n) if n.id() != node.id() => parameter(out, n, names),
        _ => {}
    }
}

fn bind_call(out: &mut Builder, call: Node, scopes: &[Scope]) {
    let Some(function) = call.child_by_field_name("function") else { return };
    let within = scopes.last().and_then(|s| s.symbol);
    // A class body is no enclosing scope for the functions inside it.
    let find = |name: &str| {
        scopes
            .iter()
            .enumerate()
            .rev()
            .filter(|(i, s)| *i + 1 == scopes.len() || !s.class)
            .find_map(|(_, s)| s.names.get(name))
    };
    let text = out.str(function).to_owned();
    let target = match function.kind() {
        "identifier" => match find(&text) {
            Some(Bound::Here(name)) => Some((None, name.clone())),
            Some(Bound::Member(module, name)) => Some((Some(module.clone()), name.clone())),
            _ => None,
        },
        "attribute" => text.rsplit_once('.').and_then(|(object, member)| match find(object) {
            Some(Bound::Module(module)) => Some((Some(module.clone()), member.to_owned())),
            // `from package import module` and then `module.f()`: the resolver tries both readings.
            Some(Bound::Member(module, name)) => Some((Some(module.clone()), format!("{name}.{member}"))),
            Some(Bound::Here(name)) => Some((None, format!("{name}.{member}"))),
            _ => None,
        }),
        _ => None,
    };
    match target {
        Some((module, name)) => out.relation("call", module, Some(name), function.start_byte(), within),
        None => out.unbound_calls += 1,
    }
}
