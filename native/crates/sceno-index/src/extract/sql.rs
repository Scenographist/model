//! SQL as SQLite reads it, with SQLite's own grammar. One statement that fails
//! ends the file: the parser cannot tell where the next one begins.
use std::collections::HashMap;

use bumpalo::Bump;
use fallible_iterator::FallibleIterator;
use sqlite3_parser::ast::{
    AlterTableBody, Cmd, ColumnConstraint, ColumnDefinition, CreateTableBody, Expr, ForeignKeyClause, Id, Name, Stmt,
    TableConstraint,
};
use sqlite3_parser::lexer::sql::Parser;

use super::Builder;
use super::tables::{Tables, places};

/// Every statement of a text with the place of its first and last byte. `Err` is where the first one that
/// cannot be read begins and where the parser stopped; nothing comes after it. `each` says whether to go on.
pub(super) fn statements(text: &[u8], mut each: impl FnMut(&Stmt, usize, usize) -> bool) -> Result<(), (usize, usize)> {
    let lines: Vec<usize> =
        std::iter::once(0).chain(text.iter().enumerate().filter(|(_, b)| **b == b'\n').map(|(i, _)| i + 1)).collect();
    let bump = Bump::new();
    let mut parser = Parser::new(&bump, text);
    let mut from = 0;
    loop {
        let next = parser.next();
        let at = parser.position();
        let to = (lines.get(at.line - 1).copied().unwrap_or(text.len()) + at.column - 1).min(text.len());
        let start = skip(text, from);
        match next {
            Ok(None) => return Ok(()),
            Err(_) => return Err((start, to)),
            Ok(Some(Cmd::Stmt(_))) if to < start => return Err((start, to)),
            Ok(Some(Cmd::Stmt(statement))) => {
                if !each(&statement, start, to) {
                    return Ok(());
                }
            }
            Ok(Some(_)) => {}
        }
        from = to;
    }
}

pub(super) fn read(out: &mut Builder) {
    let text = out.text();
    let ended = statements(text, |statement, start, to| {
        one(out, statement, start, to);
        if out.full() {
            out.partial();
        }
        !out.full()
    });
    if let Err((start, _)) = ended {
        out.error(start);
    }
}

/// Past white space and comments, and past the semicolon of the statement before.
pub(super) fn skip(text: &[u8], mut at: usize) -> usize {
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

pub(super) fn unquote(name: &str) -> String {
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
                let mut made = HashMap::new();
                for (i, column) in columns.iter().enumerate() {
                    // The span is used only if it begins with the name of this column.
                    let span = spans.get(i).filter(|(f, _)| out.text()[*f..].starts_with(column.col_name.0.as_bytes()));
                    let (f, t) = span.copied().unwrap_or((start, end));
                    let own = out.symbol(
                        format!("{}.{}", unquote(tbl_name.name.0), unquote(column.col_name.0)),
                        "column",
                        f..t,
                        f,
                        Some(table),
                        false,
                    );
                    if own.is_some() {
                        out.relation("column-of", None, Some(unquote(tbl_name.name.0)), f, own);
                        made.insert(unquote(column.col_name.0).to_lowercase(), own);
                    }
                    foreign(out, column, f, own);
                }
                for c in constraints.iter().flat_map(|c| c.iter()) {
                    if let TableConstraint::ForeignKey { columns, clause, .. } = &c.constraint {
                        point(out, "references", clause.tbl_name.0, Some(table));
                        // The columns pair up in order. Without a list they are the parent's key, which stands elsewhere.
                        for (own, to) in columns.iter().zip(clause.columns.unwrap_or_default()) {
                            let within = made.get(&unquote(own.col_name.0).to_lowercase()).copied().flatten();
                            point(out, "references", &column_name(clause, to.col_name.0), within.or(Some(table)));
                        }
                    }
                }
            }
        }
        Stmt::CreateVirtualTable { tbl_name, .. } => {
            add(out, tbl_name.name.0, "table");
        }
        Stmt::CreateIndex { idx_name, tbl_name, columns, .. } => {
            let s = add(out, idx_name.name.0, "index");
            point(out, "index-on", tbl_name.0, s);
            for c in columns.iter() {
                let mut e = &c.expr;
                while let Expr::Collate(inner, _) = e {
                    e = inner;
                }
                // An index on an expression names no column of its own.
                if let Expr::Id(Id(name)) | Expr::Name(Name(name)) = e {
                    point(out, "index-on", &format!("{}.{}", unquote(tbl_name.0), unquote(name)), s);
                }
            }
        }
        Stmt::CreateView { view_name, .. } => {
            let s = add(out, view_name.name.0, "view");
            uses(out, statement, start, end, s);
        }
        Stmt::CreateTrigger { trigger_name, tbl_name, .. } => {
            let s = add(out, trigger_name.name.0, "trigger");
            point(out, "trigger-on", tbl_name.name.0, s);
            uses(out, statement, start, end, s);
        }
        Stmt::AlterTable(table, body) => match body {
            AlterTableBody::AddColumn(column) => {
                let s = add(out, &format!("{}.{}", unquote(table.name.0), unquote(column.col_name.0)), "column");
                point(out, "alters", table.name.0, s);
                point(out, "column-of", table.name.0, s);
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
        Stmt::Select(_) | Stmt::Insert { .. } | Stmt::Update { .. } | Stmt::Delete { .. } => {
            uses(out, statement, start, end, None)
        }
        _ => {}
    }
    if let Stmt::CreateTable { body: CreateTableBody::AsSelect(_), .. } = statement {
        let table = out.symbols.len().checked_sub(1);
        uses(out, statement, start, end, table);
    }
}

/// What a statement reads and writes, each at the place where its name stands.
fn uses(out: &mut Builder, statement: &Stmt, start: usize, end: usize, within: Option<usize>) {
    let tables = Tables::of(statement);
    if tables.deep {
        out.partial();
    }
    if tables.found.is_empty() {
        return;
    }
    let places = places(out.text(), start, end);
    for (kind, name) in tables.found {
        let at = places.of(&name);
        out.relation(kind, None, Some(name), at, within);
    }
}

fn column_name(clause: &ForeignKeyClause, column: &str) -> String {
    format!("{}.{}", unquote(clause.tbl_name.0), unquote(column))
}

fn foreign(out: &mut Builder, column: &ColumnDefinition, at: usize, within: Option<usize>) {
    for c in column.constraints.iter() {
        if let ColumnConstraint::ForeignKey { clause, .. } = &c.constraint {
            out.relation("references", None, Some(unquote(clause.tbl_name.0)), at, within);
            for to in clause.columns.unwrap_or_default() {
                out.relation("references", None, Some(column_name(clause, to.col_name.0)), at, within);
            }
        }
    }
}
