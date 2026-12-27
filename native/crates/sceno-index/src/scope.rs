//! What one principal may read at one commit, and the answers from exactly that.
//!
//! Relations are resolved inside the scope. A target in a file that is not in it
//! looks the same as one that does not exist, so nothing tells a denied file from
//! a missing one.
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::extract::{Extract, State, Via, hex};
use crate::{Language, Refused, Result};

#[derive(Debug)]
pub struct File {
    pub path: String,
    pub blob: String,
    pub extract: Arc<Extract>,
}

/// File and symbol, by position.
type At = (usize, usize);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Target {
    Symbol(At),
    File(usize),
    Several,
    Unknown,
}

#[derive(Debug)]
pub struct Scope {
    pub project: String,
    pub principal: String,
    pub commit: String,
    pub epoch: u64,
    files: Vec<File>,
    by_path: HashMap<String, usize>,
    /// By full name and by last part.
    by_name: HashMap<String, Vec<At>>,
    by_id: HashMap<String, At>,
    incoming: HashMap<At, Vec<At>>,
    /// Relations that point at a whole file.
    importers: HashMap<usize, Vec<At>>,
    targets: Vec<Vec<Target>>,
    dropped: HashSet<At>,
    ordered: HashSet<usize>,
    unsure: HashSet<usize>,
    /// What a declaration is called after later migrations renamed it, and the file and line that did.
    renamed: HashMap<At, (String, usize, usize)>,
    /// Tables and views that are there after all files ran, by their name in small letters.
    tables: HashMap<String, Vec<At>>,
    /// Python classes that name another one as a base.
    children: HashMap<At, Vec<At>>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    /// The same at every commit, as long as path, language, name, kind and order stay the same.
    pub id: String,
    pub name: String,
    pub kind: &'static str,
    pub language: Language,
    pub path: String,
    pub blob: String,
    pub start_line: usize,
    pub end_line: usize,
    pub name_line: usize,
    pub start_byte: usize,
    pub end_byte: usize,
    pub digest: String,
    pub partial: bool,
    /// Whether a later migration removed it. `None` where files are not run in order, and
    /// where one of them could not be read to its end: what that one removes is not known.
    pub dropped: Option<bool>,
    /// Its name after the last migration, when that is another one than is written here.
    pub renamed_to: Option<String>,
    /// The statement that gave it that name.
    pub renamed_at: Option<Place>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct Place {
    pub path: String,
    pub line: usize,
}

/// What test files say about a declaration. It is read from the text: no test ran.
#[derive(Serialize, Debug, Default)]
pub struct Tests {
    /// They name the declaration itself.
    pub names: Vec<Reference>,
    /// They import its whole file and do not say which part they use.
    pub modules: Vec<Reference>,
    pub truncated: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Reference {
    pub path: String,
    pub blob: String,
    pub line: usize,
    pub kind: &'static str,
    pub within: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Outgoing {
    pub kind: &'static str,
    pub line: usize,
    pub module: Option<String>,
    pub name: Option<String>,
    pub within: Option<String>,
    /// `resolved`, `ambiguous`, or `unknown`: outside, missing or not allowed.
    pub status: &'static str,
    pub path: Option<String>,
    pub symbol: Option<String>,
}

/// A file whose declarations may be missing, and the lines of its first syntax errors.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotComplete {
    pub path: String,
    pub state: State,
    pub error_lines: Vec<usize>,
}

#[derive(Serialize, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Tally {
    pub files: usize,
    pub symbols: usize,
    pub relations: usize,
    pub unbound_calls: usize,
    pub unread_queries: usize,
    pub states: BTreeMap<String, usize>,
    pub not_complete: Vec<NotComplete>,
}

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(d, _)| d)
}
fn join(dir: &str, rest: &str) -> String {
    if dir.is_empty() { rest.to_owned() } else { format!("{dir}/{rest}") }
}
/// A test by the name that its language's runner looks for.
fn is_test(path: &str) -> bool {
    let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
    let Some((stem, ext)) = name.rsplit_once('.') else { return false };
    match ext {
        "py" => stem.starts_with("test_") || stem.ends_with("_test"),
        "rs" => dir.rsplit('/').next() == Some("tests"),
        "ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs" => {
            stem.ends_with(".test") || stem.ends_with(".spec")
        }
        _ => false,
    }
}
fn last(name: &str) -> &str {
    name.rsplit(['.', ':']).next().unwrap_or(name)
}

/// How many names one run of migrations may look through for its drops and renames. A real one needs thousands.
const MAX_WORK: usize = 50_000_000;

impl Scope {
    pub fn new(project: String, principal: String, commit: String, epoch: u64, mut files: Vec<File>) -> Result<Self> {
        files.sort_by(|a, b| a.path.cmp(&b.path));
        let by_path: HashMap<_, _> = files.iter().enumerate().map(|(i, f)| (f.path.clone(), i)).collect();
        if by_path.len() != files.len() {
            return Err(Refused("duplicate-path"));
        }
        let mut scope = Self {
            project,
            principal,
            commit,
            epoch,
            files,
            by_path,
            by_name: HashMap::new(),
            by_id: HashMap::new(),
            incoming: HashMap::new(),
            importers: HashMap::new(),
            targets: vec![],
            dropped: HashSet::new(),
            ordered: HashSet::new(),
            unsure: HashSet::new(),
            renamed: HashMap::new(),
            tables: HashMap::new(),
            children: HashMap::new(),
        };
        for f in 0..scope.files.len() {
            for s in 0..scope.files[f].extract.symbols.len() {
                let name = scope.files[f].extract.symbols[s].name.clone();
                let short = last(&name).to_owned();
                if short != name {
                    scope.by_name.entry(short).or_default().push((f, s));
                }
                scope.by_name.entry(name).or_default().push((f, s));
                scope.by_id.insert(scope.id((f, s)), (f, s));
            }
        }
        scope.targets = scope.files.iter().map(|f| vec![Target::Unknown; f.extract.relations.len()]).collect();
        scope.migrations();
        for (at, (name, ..)) in scope.renamed.clone() {
            if let Some(short) = name.split_once('.').map(|(_, c)| c.to_owned()) {
                scope.also(short, at);
            }
            scope.also(name, at);
        }
        // What a class inherits has to be known before calls of its methods can be followed.
        for f in 0..scope.files.len() {
            for r in 0..scope.files[f].extract.relations.len() {
                if scope.files[f].extract.relations[r].kind == "inherits" {
                    scope.targets[f][r] = scope.resolve(f, r);
                    if let (Target::Symbol(base), Some(own)) =
                        (scope.targets[f][r], scope.files[f].extract.relations[r].within)
                    {
                        scope.children.entry(base).or_default().push((f, own));
                    }
                }
            }
        }
        for f in 0..scope.files.len() {
            for r in 0..scope.files[f].extract.relations.len() {
                let language = scope.files[f].extract.language;
                if language != Language::Sql {
                    scope.targets[f][r] = scope.resolve(f, r);
                }
                match scope.targets[f][r] {
                    Target::Symbol(at) => scope.incoming.entry(at).or_default().push((f, r)),
                    Target::File(to) => scope.importers.entry(to).or_default().push((f, r)),
                    _ => {}
                }
            }
        }
        Ok(scope)
    }

    fn also(&mut self, name: String, at: At) {
        let list = self.by_name.entry(name).or_default();
        if !list.contains(&at) {
            list.push(at);
        }
    }
    fn id(&self, (f, s): At) -> String {
        let file = &self.files[f];
        let symbol = &file.extract.symbols[s];
        let text =
            serde_json::json!([file.path, file.extract.language, symbol.kind, symbol.name, symbol.ordinal]).to_string();
        format!("n_{}", &hex(&Sha256::digest(text))[..32])
    }
    fn row(&self, at: At) -> Row {
        let file = &self.files[at.0];
        let s = &file.extract.symbols[at.1];
        Row {
            id: self.id(at),
            name: s.name.clone(),
            kind: s.kind,
            language: file.extract.language,
            path: file.path.clone(),
            blob: file.blob.clone(),
            start_line: s.start_line,
            end_line: s.end_line,
            name_line: s.name_line,
            start_byte: s.start_byte,
            end_byte: s.end_byte,
            digest: s.digest.clone(),
            partial: s.partial,
            dropped: match self.dropped.contains(&at) {
                true => Some(true),
                false => (self.ordered.contains(&at.0) && !self.unsure.contains(&at.0)).then_some(false),
            }
            .filter(|_| self.ordered.contains(&at.0)),
            renamed_to: self.renamed.get(&at).map(|(name, ..)| name.clone()),
            renamed_at: self
                .renamed
                .get(&at)
                .map(|(_, f, line)| Place { path: self.files[*f].path.clone(), line: *line }),
        }
    }

    // ---- questions

    /// An exact name, whole or its last part. Never picks one of several.
    pub fn lookup(&self, name: &str, path: Option<&str>, kind: Option<&str>, limit: usize) -> (Vec<Row>, bool) {
        let mut found: Vec<At> = self
            .by_name
            .get(name)
            .into_iter()
            .flatten()
            .copied()
            .filter(|(f, s)| {
                path.is_none_or(|p| self.files[*f].path == p)
                    && kind.is_none_or(|k| self.files[*f].extract.symbols[*s].kind == k)
            })
            .collect();
        found.sort_unstable();
        (found.iter().take(limit).map(|at| self.row(*at)).collect(), found.len() > limit)
    }
    pub fn list(&self, from: usize, limit: usize) -> (Vec<Row>, Option<usize>) {
        let mut left = from;
        let mut rows = vec![];
        for (f, file) in self.files.iter().enumerate() {
            let n = file.extract.symbols.len();
            if left >= n {
                left -= n;
                continue;
            }
            for s in left..n {
                if rows.len() == limit {
                    return (rows, Some(from + limit));
                }
                rows.push(self.row((f, s)));
            }
            left = 0;
        }
        (rows, None)
    }
    /// The innermost declaration around a line.
    pub fn at(&self, path: &str, line: usize) -> Option<Row> {
        let f = *self.by_path.get(path)?;
        let all = &self.files[f].extract.symbols;
        (0..all.len())
            .filter(|s| all[*s].start_line <= line && line <= all[*s].end_line)
            .min_by_key(|s| (all[*s].end_byte - all[*s].start_byte, *s))
            .map(|s| self.row((f, s)))
    }
    pub fn references(&self, id: &str, limit: usize) -> Result<(Vec<Reference>, bool)> {
        // One that this scope does not hold and one that does not exist get the same answer.
        let at = self.by_id.get(id).ok_or(Refused("unknown-symbol"))?;
        let found = self.incoming.get(at).map_or(&[][..], |v| v);
        Ok((found.iter().take(limit).map(|r| self.reference(*r)).collect(), found.len() > limit))
    }
    fn reference(&self, (f, r): At) -> Reference {
        let file = &self.files[f];
        let relation = &file.extract.relations[r];
        Reference {
            path: file.path.clone(),
            blob: file.blob.clone(),
            line: relation.line,
            kind: relation.kind,
            within: relation.within.map(|s| self.id((f, s))),
        }
    }
    pub fn tests(&self, id: &str, limit: usize) -> Result<Tests> {
        let at = self.by_id.get(id).ok_or(Refused("unknown-symbol"))?;
        let pick = |all: Option<&Vec<At>>| {
            let own = |(f, _): &&At| *f != at.0 && is_test(&self.files[*f].path);
            let mut rows: Vec<Reference> =
                all.into_iter().flatten().filter(own).take(limit + 1).map(|r| self.reference(*r)).collect();
            let cut = rows.len() > limit;
            rows.truncate(limit);
            (rows, cut)
        };
        let (names, a) = pick(self.incoming.get(at));
        let (modules, b) = pick(self.importers.get(&at.0));
        Ok(Tests { names, modules, truncated: a || b })
    }
    /// A call through an object that could not be followed says nothing more than that it is unbound.
    fn quiet(&self, f: usize, r: usize) -> bool {
        matches!(self.files[f].extract.relations[r].via, Via::Own | Via::Made) && self.targets[f][r] == Target::Unknown
    }
    pub fn outgoing(&self, path: &str, limit: usize) -> Result<(Vec<Outgoing>, bool)> {
        let f = *self.by_path.get(path).ok_or(Refused("unknown-path"))?;
        let all = &self.files[f].extract.relations;
        let shown: Vec<usize> = (0..all.len()).filter(|r| !self.quiet(f, *r)).collect();
        let rows = shown
            .iter()
            .take(limit)
            .map(|i| (&all[*i], &self.targets[f][*i]))
            .map(|(r, t)| {
                let (status, path, symbol) = match *t {
                    Target::Symbol(at) => ("resolved", Some(self.files[at.0].path.clone()), Some(self.id(at))),
                    Target::File(f) => ("resolved", Some(self.files[f].path.clone()), None),
                    Target::Several => ("ambiguous", None, None),
                    Target::Unknown => ("unknown", None, None),
                };
                Outgoing {
                    kind: r.kind,
                    line: r.line,
                    module: r.module.clone(),
                    name: r.name.clone(),
                    within: r.within.map(|s| self.id((f, s))),
                    status,
                    path,
                    symbol,
                }
            })
            .collect();
        Ok((rows, shown.len() > limit))
    }
    pub fn tally(&self) -> BTreeMap<Language, Tally> {
        let mut out: BTreeMap<Language, Tally> = BTreeMap::new();
        for (i, f) in self.files.iter().enumerate() {
            let quiet = (0..f.extract.relations.len()).filter(|r| self.quiet(i, *r)).count();
            let t = out.entry(f.extract.language).or_default();
            t.files += 1;
            t.symbols += f.extract.symbols.len();
            t.relations += f.extract.relations.len() - quiet;
            t.unbound_calls += f.extract.unbound_calls + quiet;
            t.unread_queries += f.extract.unread_queries;
            let state = serde_json::to_value(f.extract.state)
                .ok()
                .and_then(|v| v.as_str().map(str::to_owned))
                .unwrap_or_default();
            *t.states.entry(state).or_default() += 1;
            if f.extract.state != State::Complete {
                t.not_complete.push(NotComplete {
                    path: f.path.clone(),
                    state: f.extract.state,
                    error_lines: f.extract.error_lines.clone(),
                });
            }
        }
        out
    }

    // ---- resolution

    /// A declaration of exactly this full name in one file.
    fn named(&self, file: usize, name: &str) -> Target {
        let mut found = self
            .by_name
            .get(name)
            .into_iter()
            .flatten()
            .filter(|(f, s)| *f == file && self.files[*f].extract.symbols[*s].name == name);
        match (found.next(), found.next()) {
            (Some(at), None) => Target::Symbol(*at),
            (Some(_), Some(_)) => Target::Several,
            _ => Target::Unknown,
        }
    }
    fn resolve(&self, f: usize, r: usize) -> Target {
        let relation = &self.files[f].extract.relations[r];
        let (module, name) = (relation.module.as_deref(), relation.name.as_deref());
        match (relation.via, module, name) {
            (Via::Folder, Some(path), _) => return self.include(f, path),
            (Via::Anywhere, Some(path), _) => return self.anywhere(f, path),
            (Via::Own | Via::Made, _, Some(name)) => return self.member(f, relation.via, module, name),
            _ => {}
        }
        if let ("reads" | "writes", Some(name)) = (relation.kind, name) {
            return self.query(f, name);
        }
        match (self.files[f].extract.language, module, name) {
            (_, None, Some(name)) => self.named(f, name),
            (Language::Python, Some(module), name) => self.python(f, module, name),
            (Language::Rust, Some(path), _) => self.rust(f, relation.kind, path, relation.within),
            (_, Some(path), _) if relation.kind == "include" => self.include(f, path),
            _ => Target::Unknown,
        }
    }
    fn include(&self, f: usize, path: &str) -> Target {
        self.below(parent(&self.files[f].path), path).map_or(Target::Unknown, Target::File)
    }
    /// The file at a path from a folder. One that leaves the repository names none.
    fn below(&self, dir: &str, path: &str) -> Option<usize> {
        let mut parts: Vec<&str> = dir.split('/').filter(|p| !p.is_empty()).collect();
        for p in path.split('/') {
            match p {
                "." | "" => {}
                ".." => {
                    parts.pop()?;
                }
                p => parts.push(p),
            }
        }
        self.by_path.get(&parts.join("/")).copied()
    }
    /// A path from where the program runs. That is the root or the folder of the file, or nobody can say:
    /// it resolves only when exactly one of the two readings is a file.
    fn anywhere(&self, f: usize, path: &str) -> Target {
        match (self.below("", path), self.below(parent(&self.files[f].path), path)) {
            (Some(a), Some(b)) if a != b => Target::Several,
            (Some(a), _) | (None, Some(a)) => Target::File(a),
            _ => Target::Unknown,
        }
    }
    /// The table that a query in another language names. A string says no database, so it is certain only
    /// when one table of this name is left after all SQL files, and the file itself creates none.
    fn query(&self, f: usize, name: &str) -> Target {
        let name = name.to_lowercase();
        match self.tables.get(&name).map_or(&[][..], |v| v) {
            [] => Target::Unknown,
            [one] if !self.files[f].extract.own_tables.contains(&name) && !self.unsure.contains(&one.0) => {
                Target::Symbol(*one)
            }
            _ => Target::Several,
        }
    }

    // ---- methods of Python

    /// The declaration of a method that a class or its only line of bases has.
    /// `None` where any step is not certain.
    fn method(&self, class: At, name: &str) -> Option<At> {
        let mut at = class;
        for _ in 0..32 {
            let file = &self.files[at.0].extract;
            let class = &file.symbols[at.1];
            let own = |n: &str| self.named(at.0, &format!("{}.{n}", class.name));
            if own("__getattribute__") != Target::Unknown {
                return None;
            }
            match own(name) {
                Target::Symbol(found) => {
                    let s = &self.files[found.0].extract.symbols[found.1];
                    return (matches!(s.kind, "method" | "class") && !s.twice).then_some(found);
                }
                Target::Unknown => {}
                _ => return None,
            }
            if class.bases != 1 {
                return None;
            }
            let base = (0..file.relations.len())
                .find(|r| file.relations[*r].kind == "inherits" && file.relations[*r].within == Some(at.1))?;
            match self.targets[at.0][base] {
                Target::Symbol(next) if self.files[next.0].extract.symbols[next.1].kind == "class" => at = next,
                _ => return None,
            }
        }
        None
    }
    fn member(&self, f: usize, via: Via, module: Option<&str>, name: &str) -> Target {
        let Some((class, method)) = name.rsplit_once('.') else { return Target::Unknown };
        let found = module.map_or_else(|| self.named(f, class), |m| self.python(f, m, Some(class)));
        let Target::Symbol(class) = found else { return Target::Unknown };
        let symbol = &self.files[class.0].extract.symbols[class.1];
        if symbol.kind != "class" {
            return Target::Unknown;
        }
        if via == Via::Made && (symbol.odd || symbol.twice || self.method(class, "__new__").is_some()) {
            return Target::Unknown;
        }
        let Some(target) = self.method(class, method) else { return Target::Unknown };
        // `self` can be an instance of a class below this one, which may have its own.
        if via == Via::Own {
            let (mut open, mut seen) = (vec![class], HashSet::from([class]));
            while let Some(at) = open.pop() {
                for child in self.children.get(&at).into_iter().flatten().filter(|c| seen.insert(**c)) {
                    let name = format!("{}.{method}", self.files[child.0].extract.symbols[child.1].name);
                    if self.named(child.0, &name) != Target::Unknown {
                        return Target::Several;
                    }
                    open.push(*child);
                }
            }
        }
        Target::Symbol(target)
    }

    /// The file of a module, for every folder that could be on the path.
    fn python_file(&self, f: usize, module: &str) -> Vec<usize> {
        let own = parent(&self.files[f].path);
        let dots = module.bytes().take_while(|b| *b == b'.').count();
        let rest = module[dots..].replace('.', "/");
        let mut dirs = vec![];
        let mut dir = Some(own);
        while let Some(d) = dir {
            dirs.push(d);
            dir = if d.is_empty() { None } else { Some(parent(d)) };
        }
        if dots > 0 {
            dirs = dirs.into_iter().skip(dots - 1).take(1).collect();
        } else {
            // The folder of a package is not on the path: `import json` in there is not its `json.py`.
            dirs.retain(|d| !self.by_path.contains_key(&join(d, "__init__.py")));
        }
        let mut found: Vec<usize> = dirs
            .into_iter()
            .filter_map(|d| {
                // A regular module and a package of one name: Python takes the package.
                let base = if rest.is_empty() { d.to_owned() } else { join(d, &rest) };
                self.by_path
                    .get(&join(&base, "__init__.py"))
                    .or_else(|| if rest.is_empty() { None } else { self.by_path.get(&format!("{base}.py")) })
                    .copied()
            })
            .collect();
        found.dedup();
        found
    }
    fn python(&self, f: usize, module: &str, name: Option<&str>) -> Target {
        self.python_from(f, module, name, 0)
    }
    fn python_from(&self, f: usize, module: &str, name: Option<&str>, depth: usize) -> Target {
        let files = self.python_file(f, module);
        let Some(name) = name else {
            return match files[..] {
                [one] => Target::File(one),
                [] => Target::Unknown,
                _ => Target::Several,
            };
        };
        if files.len() > 1 {
            return Target::Several;
        }
        let (head, tail) = name.split_once('.').map_or((name, None), |(h, t)| (h, Some(t)));
        if let [one] = files[..] {
            let found = self.named(one, name);
            if let Target::Symbol((f, s)) = found
                && self.files[f].extract.symbols[s].twice
            {
                return Target::Several;
            }
            if found != Target::Unknown {
                return found;
            }
            // The file only passes the name on.
            if let Some(p) = self.files[one].extract.passes.iter().find(|p| p.name == head)
                && depth < 16
            {
                let rest = [p.member.as_deref(), tail].into_iter().flatten().collect::<Vec<_>>().join(".");
                return self.python_from(
                    one,
                    &p.module,
                    Some(&rest).filter(|r| !r.is_empty()).map(|r| &**r),
                    depth + 1,
                );
            }
        }
        // The name can be a module inside a package.
        let inner = if module.ends_with('.') { format!("{module}{head}") } else { format!("{module}.{head}") };
        match self.python_file(f, &inner)[..] {
            [one] => tail.map_or(Target::File(one), |t| self.named(one, t)),
            [] => Target::Unknown,
            _ => Target::Several,
        }
    }

    /// The inline modules (`mod name { }`) around a relation, from the outside in, by full name.
    fn inline(&self, f: usize, mut within: Option<usize>) -> Vec<&str> {
        let symbols = &self.files[f].extract.symbols;
        let mut out = vec![];
        while let Some(s) = within {
            if symbols[s].kind == "module" {
                out.push(symbols[s].name.as_str());
            }
            within = symbols[s].parent;
        }
        out.reverse();
        out
    }
    fn rust(&self, f: usize, kind: &str, path: &str, within: Option<usize>) -> Target {
        let own = &self.files[f].path;
        let (dir, file) = own.rsplit_once('/').unwrap_or(("", own));
        let root = matches!(file, "main.rs" | "lib.rs");
        // Where the children of this file's module live.
        let mut base = if root || file == "mod.rs" { dir.to_owned() } else { join(dir, file.trim_end_matches(".rs")) };
        let module = |base: &str, parts: &[&str]| -> Option<usize> {
            let path = join(base, &parts.join("/"));
            [format!("{path}.rs"), format!("{path}/mod.rs")].iter().find_map(|p| self.by_path.get(p)).copied()
        };
        let parts: Vec<&str> = path.split("::").collect();
        if kind == "module" {
            return module(&base, &parts).map_or(Target::Unknown, Target::File);
        }
        let mut inline = self.inline(f, within);
        let mut skip = 0;
        let mut at = Some(f);
        match parts[0] {
            "crate" => {
                let mut up = dir;
                at = loop {
                    if let Some(f) = ["lib.rs", "main.rs"].iter().find_map(|n| self.by_path.get(&join(up, n))) {
                        break Some(*f);
                    }
                    if up.is_empty() {
                        return Target::Unknown;
                    }
                    up = parent(up);
                };
                base = up.to_owned();
                inline.clear();
                skip = 1;
            }
            "self" | "super" => {
                let mut top = root;
                skip = usize::from(parts[0] == "self");
                while parts.get(skip) == Some(&"super") {
                    skip += 1;
                    if inline.pop().is_some() {
                        continue;
                    }
                    if top {
                        return Target::Unknown;
                    }
                    let up = parent(&base).to_owned();
                    let of = |n: &&str| self.by_path.get(&join(&up, n)).copied();
                    let crated = ["lib.rs", "main.rs"].iter().find_map(of);
                    at = of(&"mod.rs").or(crated).or_else(|| self.by_path.get(&format!("{up}.rs")).copied());
                    top = crated.is_some();
                    base = up;
                }
            }
            // A crate from outside, or a module beside this one.
            _ => at = None,
        }
        let parts = &parts[skip..];
        for m in &inline {
            base = join(&base, last(m));
        }
        let mut rest = 0;
        let mut around = inline.last().copied();
        for n in (1..=parts.len()).rev() {
            if let Some(f) = module(&base, &parts[..n]) {
                (at, rest, around) = (Some(f), n, None);
                break;
            }
        }
        match (at, &parts[rest..], around) {
            (None, _, _) => Target::Unknown,
            (Some(f), [] | ["*"], None) => Target::File(f),
            (Some(f), [] | ["*"], Some(m)) => self.named(f, m),
            (Some(f), names, None) => self.named(f, &names.join("::")),
            (Some(f), names, Some(m)) => self.named(f, &format!("{m}::{}", names.join("::"))),
        }
    }

    /// SQL names mean what they mean when the statement runs. The files of a `migrations`
    /// folder run in order of their names, one after the other. Any other file runs alone.
    fn migrations(&mut self) {
        let mut runs: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        for (f, file) in self.files.iter().enumerate().filter(|(_, f)| f.extract.language == Language::Sql) {
            let dir = parent(&file.path);
            let together = dir.rsplit('/').next() == Some("migrations");
            runs.entry(if together { dir.to_owned() } else { file.path.clone() }).or_default().push(f);
            if together {
                self.ordered.insert(f);
            }
        }
        for files in runs.into_values() {
            if files.iter().any(|f| self.files[*f].extract.state != State::Complete) {
                self.unsure.extend(&files);
            }
            self.run(&files);
        }
    }
    fn run(&mut self, files: &[usize]) {
        // Names of SQLite are not case sensitive. Tables, views, indexes and triggers share one space.
        let mut live: HashMap<String, At> = HashMap::new();
        let mut names: HashMap<At, (String, usize, usize)> = HashMap::new();
        // The file and line of the last rename of a column.
        let mut again: HashMap<At, (usize, usize)> = HashMap::new();
        let mut owner: HashMap<At, At> = HashMap::new();
        // The table of a column that was added later.
        let mut home: HashMap<At, At> = HashMap::new();
        // The columns of each table, by the name they have at that moment.
        let mut columns: HashMap<At, HashMap<String, (At, String)>> = HashMap::new();
        // A foreign key, a view and a trigger keep names, not tables: a table that is built again under the
        // old name is meant from then on, and a rename is written into them.
        let mut kept: Vec<Kept> = vec![];
        // The statements that did nothing, because the name was there already.
        let mut idle: HashSet<At> = HashSet::new();
        let mut work = 0;
        'run: for &f in files {
            let extract = self.files[f].extract.clone();
            // By position, a declaration before what it relates to.
            let mut steps: Vec<(usize, bool, usize)> = extract
                .symbols
                .iter()
                .enumerate()
                .filter(|(_, s)| s.kind != "column")
                .map(|(i, s)| (s.start_byte, false, i))
                .collect();
            steps.extend(extract.relations.iter().enumerate().map(|(i, r)| (r.start_byte, true, i)));
            steps.sort_unstable();
            for (_, relates, i) in steps {
                if !relates {
                    // Only `IF NOT EXISTS` can meet a name that exists, and then it does nothing.
                    let name = extract.symbols[i].name.to_lowercase();
                    if let std::collections::hash_map::Entry::Vacant(e) = live.entry(name) {
                        e.insert((f, i));
                        let own = extract
                            .symbols
                            .iter()
                            .enumerate()
                            .filter(|(_, c)| c.kind == "column" && c.parent == Some(i));
                        columns.insert(
                            (f, i),
                            own.filter_map(|(s, c)| {
                                c.name.split_once('.').map(|(_, c)| (c.to_lowercase(), ((f, s), c.to_owned())))
                            })
                            .collect(),
                        );
                    } else {
                        self.dropped.insert((f, i));
                        idle.insert((f, i));
                    }
                    continue;
                }
                let r = &extract.relations[i];
                let around = r.within.map(|s| {
                    if extract.symbols[s].kind == "column" { extract.symbols[s].parent.unwrap_or(s) } else { s }
                });
                if around.is_some_and(|s| idle.contains(&(f, s))) {
                    continue;
                }
                let holds = around.is_some_and(|s| matches!(extract.symbols[s].kind, "view" | "trigger"));
                if r.kind == "references" || (holds && matches!(r.kind, "reads" | "writes")) {
                    let name = r.name.as_deref().unwrap_or_default().to_lowercase();
                    let (table, column) = match name.split_once('.') {
                        Some((t, c)) if r.kind == "references" => (t.to_owned(), Some(c.to_owned())),
                        _ => (name, None),
                    };
                    kept.push(Kept {
                        relation: (f, i),
                        holder: around.map(|s| (f, s)),
                        within: r.within.map(|s| (f, s)),
                        table,
                        column,
                        done: false,
                    });
                    continue;
                }
                if matches!(r.kind, "reads" | "writes") {
                    if let Some(at) = r.name.as_ref().and_then(|n| live.get(&n.to_lowercase())) {
                        self.targets[f][i] = Target::Symbol(*at);
                    }
                    continue;
                }
                let from = r.module.as_ref().or(r.name.as_ref()).map(|n| n.to_lowercase()).unwrap_or_default();
                let table = from.split_once('.').map_or(from.as_str(), |(t, _)| t);
                let Some(&at) = live.get(table) else { continue };
                let column = from.split_once('.').map(|(_, c)| c);
                if matches!(r.kind, "drops" | "renames") {
                    work += kept.len() + owner.len() + live.len();
                    if work > MAX_WORK {
                        // Like a file that can't be read: what comes after it is not known.
                        self.unsure.extend(files);
                        for f in files {
                            self.targets[*f].fill(Target::Unknown);
                        }
                        kept.clear();
                        break 'run;
                    }
                }
                self.targets[f][i] = Target::Symbol(at);
                match (r.kind, column) {
                    ("index-on" | "trigger-on", None) => {
                        if let Some(s) = r.within {
                            owner.insert((f, s), at);
                        }
                    }
                    ("index-on", Some(c)) => {
                        // `rowid` and the like are columns that nobody declared.
                        self.targets[f][i] = columns
                            .get(&at)
                            .and_then(|of| of.get(c))
                            .map_or(Target::Unknown, |(s, _)| Target::Symbol(*s));
                    }
                    ("alters", _) => {
                        if let Some(s) = r.within
                            && let Some((_, c)) = extract.symbols[s].name.split_once('.')
                        {
                            columns.entry(at).or_default().insert(c.to_lowercase(), ((f, s), c.to_owned()));
                            home.insert((f, s), at);
                        }
                    }
                    ("renames", None) => {
                        if let Some(to) = &r.name {
                            live.remove(table);
                            live.insert(to.to_lowercase(), at);
                            names.insert(at, (to.clone(), f, r.line));
                            kept.iter_mut().filter(|k| k.table == table).for_each(|k| k.table = to.to_lowercase());
                        }
                    }
                    ("renames", Some(c)) => {
                        if let (Some(of), Some((_, to))) =
                            (columns.get_mut(&at), r.name.as_deref().and_then(|n| n.split_once('.')))
                            && let Some((s, _)) = of.remove(c)
                        {
                            of.insert(to.to_lowercase(), (s, to.to_owned()));
                            again.insert(s, (f, r.line));
                            for k in kept.iter_mut().filter(|k| k.table == table && k.column.as_deref() == Some(c)) {
                                k.column = Some(to.to_lowercase());
                            }
                            self.targets[f][i] = Target::Symbol(s);
                        }
                    }
                    ("drops", Some(c)) => {
                        if let Some((s, _)) = columns.get(&at).and_then(|of| of.get(c)).cloned() {
                            self.settle(&mut kept, &live, &columns, |k| k.within == Some(s));
                            if let Some(of) = columns.get_mut(&at) {
                                of.remove(c);
                            }
                            self.dropped.insert(s);
                            self.targets[f][i] = Target::Symbol(s);
                        }
                    }
                    ("drops", None) => {
                        // What goes keeps the meaning that it had until now.
                        let goes = |h: At| h == at || owner.get(&h) == Some(&at) || home.get(&h) == Some(&at);
                        self.settle(&mut kept, &live, &columns, |k| k.holder.is_some_and(goes));
                        live.remove(table);
                        self.dropped.insert(at);
                        // What hangs on a table goes with it.
                        self.dropped.extend(owner.iter().filter(|(_, t)| **t == at).map(|(s, _)| *s));
                        self.dropped.extend(columns.remove(&at).into_iter().flatten().map(|(_, (s, _))| s));
                        live.retain(|_, s| owner.get(s) != Some(&at));
                    }
                    _ => {}
                }
            }
        }
        self.settle(&mut kept, &live, &columns, |_| true);
        for (table, of) in columns {
            let written = |at: At| &self.files[at.0].extract.symbols[at.1].name;
            let given = names.get(&table);
            let now = given.map_or(written(table), |(n, ..)| n).clone();
            let fresh: Vec<(At, (String, usize, usize))> = of
                .into_values()
                .map(|(s, c)| (s, format!("{now}.{c}")))
                .chain([(table, now.clone())])
                .filter(|(at, n)| written(*at) != n)
                .map(|(at, n)| {
                    // The later of the two renames: of the column, or of its table.
                    let by = again.get(&at).copied().max(given.map(|(_, f, line)| (*f, *line)));
                    let (f, line) = by.unwrap_or((at.0, self.files[at.0].extract.symbols[at.1].name_line));
                    (at, (n, f, line))
                })
                .collect();
            self.renamed.extend(fresh);
        }
        for (name, at) in live {
            if matches!(self.files[at.0].extract.symbols[at.1].kind, "table" | "view") {
                self.tables.entry(name).or_default().push(at);
            }
        }
    }
    /// Gives the relations that `which` picks the target that their names have now.
    fn settle(
        &mut self,
        kept: &mut [Kept],
        live: &HashMap<String, At>,
        columns: &HashMap<At, HashMap<String, (At, String)>>,
        which: impl Fn(&Kept) -> bool,
    ) {
        for k in kept.iter_mut().filter(|k| !k.done && which(k)) {
            k.done = true;
            let (f, r) = k.relation;
            let Some(table) = live.get(&k.table) else { continue };
            self.targets[f][r] = match &k.column {
                None => Target::Symbol(*table),
                Some(c) => {
                    columns.get(table).and_then(|of| of.get(c)).map_or(Target::Unknown, |(s, _)| Target::Symbol(*s))
                }
            };
        }
    }
}

/// A relation of a declaration that stays in the schema, by the names it holds.
struct Kept {
    relation: At,
    holder: Option<At>,
    /// The innermost declaration, which for a foreign key is its column.
    within: Option<At>,
    table: String,
    column: Option<String>,
    done: bool,
}
