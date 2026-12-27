//! SQL as SQLite reads it, with SQLite's own grammar. One statement that fails
//! ends the file: the parser cannot tell where the next one begins.
use bumpalo::Bump;
use fallible_iterator::FallibleIterator;
use sqlite3_parser::ast::{
    AlterTableBody, Cmd, ColumnConstraint, ColumnDefinition, CreateTableBody, Stmt, TableConstraint, TriggerCmd,
};
use sqlite3_parser::lexer::sql::Parser;

use super::Builder;

pub(super) fn read(out: &mut Builder) {
    let text = out.text();
    let lines: Vec<usize> =
        std::iter::once(0).chain(text.iter().enumerate().filter(|(_, b)| **b == b'\n').map(|(i, _)| i + 1)).collect();
    let bump = Bump::new();
    let mut parser = Parser::new(&bump, text);
    let mut from = 0;
    loop {
        let next = parser.next();
        let at = parser.position();
        let to = (lines.get(at.line - 1).copied().unwrap_or(text.len()) + at.column - 1).min(text.len());
        match next {
            Ok(None) => return,
            Err(_) => return out.error(skip(text, from)),
            Ok(Some(Cmd::Stmt(statement))) => {
                let start = skip(text, from);
                if to < start {
                    return out.error(start);
                }
                one(out, &statement, start, to);
            }
            Ok(Some(_)) => {}
        }
        from = to;
        if out.full() {
            return out.partial();
        }
    }
}

/// Past white space and comments, and past the semicolon of the statement before.
fn skip(text: &[u8], mut at: usize) -> usize {
    while at < text.len() {
        let rest = &text[at..];
        if rest[0].is_ascii_whitespace() || rest[0] == b';' {
            at += 1;
        } else if rest.starts_with(b"--") {
            at += rest.iter().position(|b| *b == b'\n').unwrap_or(rest.len());
        } else if rest.starts_with(b"/*") {
            at += rest.windows(2).skip(2).position(|w| w == b"*/").map_or(rest.len(), |i| i + 4);
        } else {
            break;
        }
    }
    at
}

fn unquote(name: &str) -> String {
    let b = name.as_bytes();
    if b.len() < 2 || !matches!((b[0], b[b.len() - 1]), (b'"', b'"') | (b'`', b'`') | (b'\'', b'\'') | (b'[', b']')) {
        return name.to_owned();
    }
    let q = name.chars().next_back().unwrap_or('"');
    name[1..name.len() - 1].replace(&format!("{q}{q}"), &q.to_string())
}

/// The items between the outer brackets: where each begins and ends.
fn items(text: &[u8], start: usize, end: usize) -> Vec<(usize, usize)> {
    let (mut at, mut depth, mut from, mut out) = (start, 0, None, vec![]);
    while at < end {
        let next = skip_blank(text, at);
        if next > at {
            at = next;
            continue;
        }
        match text[at] {
            q @ (b'"' | b'\'' | b'`' | b'[') => {
                if depth == 1 {
                    from.get_or_insert(at);
                }
                let close = if q == b'[' { b']' } else { q };
                at += 1;
                while at < end && text[at] != close {
                    at += 1;
                }
            }
            b'(' => {
                depth += 1;
            }
            b')' => {
                depth -= 1;
                if depth == 0 {
                    if let Some(f) = from {
                        out.push((f, at));
                    }
                    return out;
                }
            }
            b',' if depth == 1 => {
                if let Some(f) = from.take() {
                    out.push((f, at));
                }
            }
            _ => {
                if depth == 1 {
                    from.get_or_insert(at);
                }
            }
        }
        at += 1;
    }
    out
}
fn skip_blank(text: &[u8], at: usize) -> usize {
    if text[at] == b';' { at } else { skip(text, at) }
}

fn one(out: &mut Builder, statement: &Stmt, start: usize, end: usize) {
    let add = |out: &mut Builder, name: &str, kind| out.symbol(unquote(name), kind, start..end, start, None, false);
    let point =
        |out: &mut Builder, kind, name: &str, within| out.relation(kind, None, Some(unquote(name)), start, within);
    match statement {
        Stmt::CreateTable { tbl_name, body, .. } => {
            let Some(table) = add(out, tbl_name.name.0, "table") else { return };
            if let CreateTableBody::ColumnsAndConstraints { columns, constraints, .. } = body {
                let spans = items(out.text(), start, end);
                for (i, column) in columns.iter().enumerate() {
                    // The span is used only if it begins with the name of this column.
                    let span = spans.get(i).filter(|(f, _)| out.text()[*f..].starts_with(column.col_name.0.as_bytes()));
                    let (f, t) = span.copied().unwrap_or((start, end));
                    out.symbol(
                        format!("{}.{}", unquote(tbl_name.name.0), unquote(column.col_name.0)),
                        "column",
                        f..t,
                        f,
                        Some(table),
                        false,
                    );
                    foreign(out, column, f, Some(table));
                }
                for c in constraints.iter().flat_map(|c| c.iter()) {
                    if let TableConstraint::ForeignKey { clause, .. } = &c.constraint {
                        point(out, "references", clause.tbl_name.0, Some(table));
                    }
                }
            }
        }
        Stmt::CreateVirtualTable { tbl_name, .. } => {
            add(out, tbl_name.name.0, "table");
        }
        Stmt::CreateIndex { idx_name, tbl_name, .. } => {
            let s = add(out, idx_name.name.0, "index");
            point(out, "index-on", tbl_name.0, s);
        }
        Stmt::CreateView { view_name, .. } => {
            add(out, view_name.name.0, "view");
        }
        Stmt::CreateTrigger { trigger_name, tbl_name, commands, .. } => {
            let s = add(out, trigger_name.name.0, "trigger");
            point(out, "trigger-on", tbl_name.name.0, s);
            for command in commands.iter() {
                let to = match command {
                    TriggerCmd::Update { tbl_name, .. }
                    | TriggerCmd::Insert { tbl_name, .. }
                    | TriggerCmd::Delete { tbl_name, .. } => tbl_name.name.0,
                    TriggerCmd::Select(_) => continue,
                };
                point(out, "writes", to, s);
            }
        }
        Stmt::AlterTable(table, body) => match body {
            AlterTableBody::AddColumn(column) => {
                let s = add(out, &format!("{}.{}", unquote(table.name.0), unquote(column.col_name.0)), "column");
                point(out, "alters", table.name.0, s);
                foreign(out, column, start, s);
            }
            AlterTableBody::RenameTo(name) => {
                out.relation("renames", Some(unquote(table.name.0)), Some(unquote(name.0)), start, None);
            }
            AlterTableBody::RenameColumn { old, new } => {
                let table = unquote(table.name.0);
                out.relation(
                    "renames",
                    Some(format!("{table}.{}", unquote(old.0))),
                    Some(format!("{table}.{}", unquote(new.0))),
                    start,
                    None,
                );
            }
            AlterTableBody::DropColumn(name) => {
                point(out, "drops", &format!("{}.{}", unquote(table.name.0), unquote(name.0)), None)
            }
            _ => {}
        },
        Stmt::DropTable { tbl_name: n, .. }
        | Stmt::DropView { view_name: n, .. }
        | Stmt::DropIndex { idx_name: n, .. }
        | Stmt::DropTrigger { trigger_name: n, .. } => point(out, "drops", n.name.0, None),
        _ => {}
    }
}

fn foreign(out: &mut Builder, column: &ColumnDefinition, at: usize, within: Option<usize>) {
    for c in column.constraints.iter() {
        if let ColumnConstraint::ForeignKey { clause, .. } = &c.constraint {
            out.relation("references", None, Some(unquote(clause.tbl_name.0)), at, within);
        }
    }
}
