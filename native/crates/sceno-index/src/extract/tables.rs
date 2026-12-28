//! Which tables a statement reads and writes, from the tree that SQLite's grammar gives.
//! A name that a `WITH` of the statement defines is no table.
use std::collections::{HashMap, HashSet};

use sqlite3_parser::ast::{
    Expr, FromClause, FunctionCallOrder, FunctionTail, InsertBody, JoinConstraint, Limit, OneSelect, Over,
    QualifiedName, ResultColumn, Select, SelectTable, Set, SortedColumn, Stmt, TriggerCmd, Upsert, UpsertDo, With,
};

use super::sql::{skip, unquote};
use crate::MAX_DEPTH;

#[derive(Default)]
pub(super) struct Tables {
    /// `reads` or `writes`, and the name. Each pair once, in the order of the text.
    pub found: Vec<(&'static str, String)>,
    /// It nests deeper than is followed, so something may be missing.
    pub deep: bool,
    seen: HashSet<(&'static str, String)>,
    /// Names of `WITH`, and how many are open around this place.
    hidden: HashMap<String, usize>,
    depth: usize,
}

impl Tables {
    pub fn of(statement: &Stmt) -> Self {
        let mut t = Self::default();
        t.statement(statement);
        t
    }
    fn add(&mut self, kind: &'static str, name: &QualifiedName) {
        let own = unquote(name.name.0);
        let name = match &name.db_name {
            Some(db) if !db.0.eq_ignore_ascii_case("main") => format!("{}.{own}", unquote(db.0)),
            None if self.hidden.get(&own.to_lowercase()).is_some_and(|n| *n > 0) => return,
            _ => own,
        };
        if self.seen.insert((kind, name.to_lowercase())) {
            self.found.push((kind, name));
        }
    }
    fn into<T>(&mut self, body: impl FnOnce(&mut Self) -> T) -> Option<T> {
        if self.depth >= 2 * MAX_DEPTH {
            self.deep = true;
            return None;
        }
        self.depth += 1;
        let made = body(self);
        self.depth -= 1;
        Some(made)
    }
    /// What stands inside `body` sees the names of `with`.
    fn with(&mut self, with: Option<&With>, body: impl FnOnce(&mut Self)) {
        let names: Vec<String> =
            with.iter().flat_map(|w| w.ctes).map(|c| unquote(c.tbl_name.0).to_lowercase()).collect();
        for n in &names {
            *self.hidden.entry(n.clone()).or_default() += 1;
        }
        for c in with.iter().flat_map(|w| w.ctes) {
            self.select(c.select);
        }
        body(self);
        for n in names {
            self.hidden.entry(n).and_modify(|held| *held -= 1);
        }
    }

    fn statement(&mut self, statement: &Stmt) {
        match statement {
            Stmt::Select(s) => self.select(s),
            Stmt::CreateView { select, .. } => self.select(select),
            Stmt::CreateTable { body: sqlite3_parser::ast::CreateTableBody::AsSelect(s), .. } => self.select(s),
            Stmt::Insert { with, tbl_name, body, returning, .. } => self.with(with.as_ref(), |t| {
                t.add("writes", tbl_name);
                if let InsertBody::Select(s, upsert) = body {
                    t.select(s);
                    t.upsert(*upsert);
                }
                t.columns(returning.unwrap_or_default());
            }),
            Stmt::Delete { with, tbl_name, where_clause, returning, order_by, limit, .. } => {
                self.with(with.as_ref(), |t| {
                    t.add("writes", tbl_name);
                    t.maybe(where_clause.as_ref());
                    t.columns(returning.unwrap_or_default());
                    t.sorted(*order_by);
                    t.limit(*limit);
                })
            }
            Stmt::Update { with, tbl_name, sets, from, where_clause, returning, order_by, limit, .. } => {
                self.with(with.as_ref(), |t| {
                    t.add("writes", tbl_name);
                    t.sets(sets);
                    t.from(from.as_ref());
                    t.maybe(where_clause.as_ref());
                    t.columns(returning.unwrap_or_default());
                    t.sorted(*order_by);
                    t.limit(*limit);
                })
            }
            Stmt::CreateTrigger { when_clause, commands, .. } => {
                self.maybe(when_clause.as_ref());
                for c in commands.iter() {
                    match c {
                        TriggerCmd::Update { tbl_name, sets, from, where_clause, .. } => {
                            self.add("writes", tbl_name);
                            self.sets(sets);
                            self.from(from.as_ref());
                            self.maybe(where_clause.as_ref());
                        }
                        TriggerCmd::Insert { tbl_name, select, upsert, .. } => {
                            self.add("writes", tbl_name);
                            self.select(select);
                            self.upsert(*upsert);
                        }
                        TriggerCmd::Delete { tbl_name, where_clause } => {
                            self.add("writes", tbl_name);
                            self.maybe(where_clause.as_ref());
                        }
                        TriggerCmd::Select(s) => self.select(s),
                    }
                }
            }
            _ => {}
        }
    }
    fn select(&mut self, s: &Select) {
        self.into(|t| {
            t.with(s.with.as_ref(), |t| {
                t.one(&s.body.select);
                for c in s.body.compounds.iter().flatten() {
                    t.one(&c.select);
                }
                t.sorted(s.order_by);
                t.limit(s.limit);
            });
        });
    }
    fn one(&mut self, s: &OneSelect) {
        match s {
            OneSelect::Select { columns, from, where_clause, group_by, having, window_clause, .. } => {
                self.columns(columns);
                self.from(from.as_ref());
                self.maybe(*where_clause);
                self.all(group_by.unwrap_or_default());
                self.maybe(*having);
                for w in window_clause.unwrap_or_default() {
                    self.all(w.window.partition_by.unwrap_or_default());
                    self.sorted(w.window.order_by);
                }
            }
            OneSelect::Values(rows) => {
                for row in rows.iter() {
                    self.all(row);
                }
            }
        }
    }
    fn from(&mut self, from: Option<&FromClause>) {
        let Some(from) = from else { return };
        if let Some(t) = from.select {
            self.table(t);
        }
        for j in from.joins.iter().flatten() {
            self.table(&j.table);
            if let Some(JoinConstraint::On(e)) = &j.constraint {
                self.expression(e);
            }
        }
    }
    fn table(&mut self, table: &SelectTable) {
        match table {
            SelectTable::Table(name, ..) => self.add("reads", name),
            // `json_each(x)` is a function, not a table.
            SelectTable::TableCall(_, args, _) => self.all(args.unwrap_or_default()),
            SelectTable::Select(s, _) => self.select(s),
            SelectTable::Sub(from, _) => {
                self.into(|t| t.from(Some(from)));
            }
        }
    }
    fn columns(&mut self, columns: &[ResultColumn]) {
        for c in columns {
            if let ResultColumn::Expr(e, _) = c {
                self.expression(e);
            }
        }
    }
    fn sets(&mut self, sets: &[Set]) {
        sets.iter().for_each(|s| self.expression(&s.expr));
    }
    fn sorted(&mut self, by: Option<&[SortedColumn]>) {
        by.unwrap_or_default().iter().for_each(|c| self.expression(&c.expr));
    }
    fn limit(&mut self, limit: Option<&Limit>) {
        if let Some(l) = limit {
            self.expression(&l.expr);
            self.maybe(l.offset.as_ref());
        }
    }
    fn upsert(&mut self, mut upsert: Option<&Upsert>) {
        while let Some(u) = upsert {
            if let Some(i) = &u.index {
                self.sorted(Some(i.targets));
                self.maybe(i.where_clause.as_ref());
            }
            if let UpsertDo::Set { sets, where_clause } = &u.do_clause {
                self.sets(sets);
                self.maybe(where_clause.as_ref());
            }
            upsert = u.next;
        }
    }
    fn all(&mut self, all: &[Expr]) {
        all.iter().for_each(|e| self.expression(e));
    }
    fn maybe(&mut self, e: Option<&Expr>) {
        if let Some(e) = e {
            self.expression(e);
        }
    }
    fn tail(&mut self, tail: Option<&FunctionTail>) {
        let Some(tail) = tail else { return };
        self.maybe(tail.filter_clause);
        if let Some(Over::Window(w)) = tail.over_clause {
            self.all(w.partition_by.unwrap_or_default());
            self.sorted(w.order_by);
        }
    }
    fn expression(&mut self, mut e: &Expr) {
        // `a AND b AND c` leans to the left. Going down there in a loop keeps a long chain from counting as deep.
        while let Expr::Binary(left, _, right) = e {
            self.expression(right);
            e = left;
        }
        self.into(|t| match e {
            Expr::Between { lhs, start, end, .. } => {
                for e in [lhs, start, end] {
                    t.expression(e);
                }
            }
            Expr::Case { base, when_then_pairs, else_expr } => {
                t.maybe(*base);
                for (when, then) in when_then_pairs.iter() {
                    t.expression(when);
                    t.expression(then);
                }
                t.maybe(*else_expr);
            }
            Expr::Cast { expr, .. } => t.expression(expr),
            Expr::Collate(e, _) | Expr::IsNull(e) | Expr::NotNull(e) | Expr::Unary(_, e) => t.expression(e),
            Expr::Exists(s) | Expr::Subquery(s) => t.select(s),
            Expr::FunctionCall { args, order_by, filter_over, .. } => {
                t.all(args.unwrap_or_default());
                if let Some(FunctionCallOrder::SortList(by)) = order_by {
                    t.sorted(Some(by));
                }
                t.tail(filter_over.as_ref());
            }
            Expr::FunctionCallStar { filter_over, .. } => t.tail(filter_over.as_ref()),
            Expr::InList { lhs, rhs, .. } => {
                t.expression(lhs);
                t.all(rhs.unwrap_or_default());
            }
            Expr::InSelect { lhs, rhs, .. } => {
                t.expression(lhs);
                t.select(rhs);
            }
            Expr::InTable { lhs, rhs, args, .. } => {
                t.expression(lhs);
                match args {
                    Some(args) => t.all(args),
                    None => t.add("reads", rhs),
                }
            }
            Expr::Like { lhs, rhs, escape, .. } => {
                t.expression(lhs);
                t.expression(rhs);
                t.maybe(*escape);
            }
            Expr::Parenthesized(all) => t.all(all),
            Expr::Raise(_, e) => t.maybe(*e),
            _ => {}
        });
    }
}

/// Where each name stands in a statement. One after `FROM` and the like goes before any other.
pub(super) struct Places(HashMap<String, usize>, usize);
impl Places {
    /// The place of a table's name, or the start of the statement for one that is written in an odd way.
    pub fn of(&self, name: &str) -> usize {
        let name = name.to_lowercase();
        let own = name.rsplit('.').next().unwrap_or(&name);
        self.0.get(&name).or_else(|| self.0.get(own)).copied().unwrap_or(self.1)
    }
}
pub(super) fn places(text: &[u8], start: usize, end: usize) -> Places {
    let mut out: HashMap<String, (bool, usize)> = HashMap::new();
    let (mut at, mut after) = (start, false);
    while at < end {
        let next = skip(text, at);
        if next > at {
            at = next;
            continue;
        }
        let from = at;
        let word = |b: u8| b.is_ascii_alphanumeric() || b == b'_' || b == b'$' || b >= 0x80;
        match text[at] {
            q @ (b'"' | b'`' | b'[' | b'\'') => {
                let close = if q == b'[' { b']' } else { q };
                at += 1;
                while at < end && (text[at] != close || (q != b'[' && text.get(at + 1) == Some(&close))) {
                    at += if text[at] == close { 2 } else { 1 };
                }
                at += 1;
            }
            b if word(b) => {
                while at < end && word(text[at]) {
                    at += 1;
                }
            }
            _ => {
                at += 1;
                after &= text[from] == b'.' || text[from] == b'(';
                continue;
            }
        }
        let Ok(written) = std::str::from_utf8(&text[from..at.min(end)]) else { continue };
        let name = unquote(written).to_lowercase();
        let held = out.entry(name.clone()).or_insert((after, from));
        if after && !held.0 {
            *held = (true, from);
        }
        after = matches!(name.as_str(), "from" | "join" | "into" | "update" | "references" | "in");
    }
    Places(out.into_iter().map(|(name, (_, at))| (name, at)).collect(), start)
}
