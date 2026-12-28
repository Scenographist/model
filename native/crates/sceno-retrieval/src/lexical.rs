//! BM25 over the parts of a declaration, with near synonyms and links between declarations.
//! The weights are those of `src/retrieval/code-index.ts`, which explains them.
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use crate::words::{comments, identifiers, stem, stems, tokens, written};
use crate::{Document, Glossary};

const PARTS: usize = 6;
/// Name, path, note, comments, text, header: weight and correction for length.
const WEIGHT: [f64; PARTS] = [2.0, 2.0, 5.0, 3.0, 1.0, 1.0];
const LENGTH: [f64; PARTS] = [0.3, 0.3, 0.5, 0.6, 0.75, 0.5];
const K1: f64 = 1.2;
const SYNONYM: f64 = 0.6;
const MINOR: f64 = 0.8;
const SAME_FILE: f64 = 0.9;
const LINK: f64 = 0.2;
const LINK_FROM: usize = 15;
const MANY_USERS: usize = 12;
const DEPTH: usize = 200;
/// The ranking uses no more words of a question than this, as on the TypeScript side.
const MAX_TERMS: usize = 64;

#[derive(Debug)]
struct Row {
    file: usize,
    minor: bool,
    length: [u32; PARTS],
    links: Vec<u32>,
}
#[derive(Debug, Clone, Copy)]
pub struct Posting {
    pub row: u32,
    pub counts: [u32; PARTS],
}

/// What this side adds to the ranking of `src/retrieval/code-index.ts`.
#[derive(Debug, Clone, Copy)]
pub struct Tuning {
    /// What a word such as "show" or "work" is worth. It says little about what is asked.
    pub everyday: f64,
    /// How much of what the rest of the file says counts for each of its declarations.
    pub file: f64,
}
impl Tuning {
    pub const NATIVE: Self = Self { everyday: 0.5, file: 0.15 };
    /// The ranking of the TypeScript side, for the test that compares both.
    pub const PLAIN: Self = Self { everyday: 1.0, file: 0.0 };
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Scored {
    pub row: u32,
    pub score: f64,
}
/// Higher first, then the smaller row. Rows are in the order of their IDs, so equal scores always come the same way.
pub fn best_first(a: &Scored, b: &Scored) -> Ordering {
    b.score.total_cmp(&a.score).then(a.row.cmp(&b.row))
}

#[derive(Debug)]
pub struct Lexical {
    rows: Vec<Row>,
    files: usize,
    postings: HashMap<String, Vec<Posting>>,
    average: [f64; PARTS],
    synonyms: HashMap<String, Vec<String>>,
    everyday: HashSet<String>,
    written: HashSet<String>,
}

impl Lexical {
    /// `documents` in the order of their IDs.
    #[must_use]
    pub fn build(documents: &[Document], glossary: &Glossary) -> Self {
        let mut by_name: HashMap<&str, Vec<u32>> = HashMap::new();
        for (i, d) in (0u32..).zip(documents) {
            by_name.entry(&d.name).or_default().push(i);
        }
        // Only a name that one declaration has says which one is meant.
        let mut uses: Vec<Vec<u32>> = vec![];
        let mut users: Vec<Vec<u32>> = vec![vec![]; documents.len()];
        for (i, d) in (0u32..).zip(documents) {
            let mut own: Vec<u32> = identifiers(&d.text)
                .into_iter()
                .filter_map(|w| match by_name.get(w).map(Vec::as_slice) {
                    Some([one]) if *one != i => Some(*one),
                    _ => None,
                })
                .collect();
            own.sort_unstable();
            for j in &own {
                if let Some(u) = users.get_mut(*j as usize) {
                    u.push(i);
                }
            }
            uses.push(own);
        }
        let mut files: HashMap<&str, usize> = HashMap::new();
        let mut out = Self {
            rows: Vec::with_capacity(documents.len()),
            files: 0,
            postings: HashMap::new(),
            average: [1.0; PARTS],
            synonyms: synonyms(&glossary.ideas),
            everyday: glossary.everyday.iter().flat_map(|w| [w.clone(), stem(w)]).collect(),
            written: HashSet::new(),
        };
        for (((row, d), mut links), many) in (0u32..).zip(documents).zip(uses).zip(users) {
            for part in [&d.text, &d.note, &d.header, &d.path] {
                out.written.extend(written(part));
            }
            let (folder, last) = d.path.rsplit_once('/').map_or(("", d.path.as_str()), |(f, l)| (f, l));
            let stemless = last.rsplit_once('.').map_or(last, |(s, _)| s);
            let parts = [
                stems(&d.name),
                stems(&format!("{folder}/{stemless}")),
                stems(&d.note),
                stems(&comments(&d.text)),
                stems(&d.text),
                stems(&format!("{} {}", d.header, d.path)),
            ];
            let mut counts: HashMap<String, [u32; PARTS]> = HashMap::new();
            let mut length = [0u32; PARTS];
            for (p, words) in parts.into_iter().enumerate() {
                if let Some(n) = length.get_mut(p) {
                    *n = u32::try_from(words.len()).unwrap_or(u32::MAX);
                }
                for w in words {
                    if let Some(n) = counts.entry(w).or_default().get_mut(p) {
                        *n += 1;
                    }
                }
            }
            for (w, counts) in counts {
                out.postings.entry(w).or_default().push(Posting { row, counts });
            }
            // What half the code uses says nothing about any of its users.
            if many.len() <= MANY_USERS {
                links.extend(many);
            }
            let next = files.len();
            let file = *files.entry(&d.path).or_insert(next);
            out.rows.push(Row { file, minor: minor(&d.kind), length, links });
        }
        out.files = files.len();
        #[allow(clippy::cast_precision_loss, reason = "counts of words are far below 2^52")]
        let n = documents.len().max(1) as f64;
        for (p, a) in out.average.iter_mut().enumerate() {
            let sum: f64 = out.rows.iter().filter_map(|r| r.length.get(p)).map(|l| f64::from(*l)).sum();
            *a = (sum / n).max(1.0);
        }
        out
    }

    #[must_use]
    pub fn postings(&self, word: &str) -> &[Posting] {
        self.postings.get(word).map_or(&[], Vec::as_slice)
    }
    #[must_use]
    pub fn is_written(&self, word: &str) -> bool {
        self.written.contains(word)
    }
    #[must_use]
    pub fn is_everyday(&self, word: &str) -> bool {
        self.everyday.contains(word)
    }
    #[must_use]
    pub fn idf(&self, word: &str) -> f64 {
        #[allow(clippy::cast_precision_loss, reason = "counts of documents are far below 2^52")]
        let (n, all) = (self.postings(word).len() as f64, self.rows.len() as f64);
        (1.0 + (all - n + 0.5) / (n + 0.5)).ln()
    }
    /// The word itself, then its near synonyms for less. Only those that are written somewhere.
    pub fn sources<'a>(&'a self, term: &'a str) -> impl Iterator<Item = (&'a str, f64)> {
        std::iter::once((term, 1.0))
            .chain(self.synonyms.get(term).into_iter().flatten().map(|w| (w.as_str(), SYNONYM)))
            .filter(|(w, _)| self.postings.contains_key(*w))
    }
    /// Different stems of a question, in its order. The gate has to see all of them: what is left out can't be missing.
    #[must_use]
    pub fn terms(question: &str) -> Vec<String> {
        let mut out: Vec<String> = vec![];
        for t in tokens(question) {
            let s = stem(&t);
            if !out.contains(&s) {
                out.push(s);
            }
        }
        out
    }

    /// The best rows, and the share that the first one reached of what the words could give.
    #[must_use]
    pub fn search(&self, question: &str, limit: usize, tuning: Tuning) -> (Vec<Scored>, f64) {
        let mut terms = Self::terms(question);
        terms.truncate(MAX_TERMS);
        let mut total = vec![0.0f64; self.rows.len()];
        let mut touched = vec![false; self.rows.len()];
        let mut best = vec![0.0f64; self.rows.len()];
        let mut in_file = vec![0.0f64; self.files];
        let mut best_in_file = vec![0.0f64; self.files];
        for term in &terms {
            let worth_of_term = if self.is_everyday(term) { tuning.everyday } else { 1.0 };
            let mut rows: Vec<u32> = vec![];
            // The best of a word and its synonyms counts, not their sum: they are one thing that was asked for.
            for (word, worth) in self.sources(term) {
                let idf = self.idf(word);
                for p in self.postings(word) {
                    let at = p.row as usize;
                    let (Some(row), Some(held)) = (self.rows.get(at), best.get_mut(at)) else { continue };
                    let mut tf = 0.0;
                    for ((((count, weight), b), length), average) in
                        p.counts.iter().zip(WEIGHT).zip(LENGTH).zip(row.length).zip(self.average)
                    {
                        if *count > 0 {
                            tf += weight * f64::from(*count) / (1.0 - b + b * f64::from(length) / average);
                        }
                    }
                    let gives = worth * idf * tf / (K1 + tf);
                    if *held == 0.0 {
                        rows.push(p.row);
                    }
                    *held = held.max(gives);
                }
            }
            for r in rows {
                let at = r as usize;
                if let (Some(b), Some(t), Some(seen)) = (best.get_mut(at), total.get_mut(at), touched.get_mut(at)) {
                    *b *= worth_of_term;
                    *t += *b;
                    if let Some(f) = self.rows.get(at).and_then(|r| best_in_file.get_mut(r.file)) {
                        *f = f.max(*b);
                    }
                    *b = 0.0;
                    *seen = true;
                }
            }
            for (sum, b) in in_file.iter_mut().zip(&mut best_in_file) {
                *sum += std::mem::take(b);
            }
        }
        let mut first: Vec<Scored> = (0u32..)
            .zip(total.iter().zip(&touched))
            .filter(|(_, (_, seen))| **seen)
            .map(|(row, (score, _))| {
                let (minor, file) = self.rows.get(row as usize).map_or((false, 0), |r| (r.minor, r.file));
                let around = in_file.get(file).copied().unwrap_or_default();
                Scored { row, score: score * if minor { MINOR } else { 1.0 } + tuning.file * around }
            })
            .collect();
        first.sort_by(best_first);
        first.truncate(DEPTH);
        let possible: f64 = terms.iter().map(|t| self.idf(t)).sum();
        let support = first.first().map_or(0.0, |f| if possible > 0.0 { f.score / possible } else { 0.0 });
        let mut linked: HashMap<u32, f64> = first.iter().map(|s| (s.row, s.score)).collect();
        for s in first.iter().take(LINK_FROM) {
            let Some(row) = self.rows.get(s.row as usize) else { continue };
            #[allow(clippy::cast_precision_loss, reason = "a declaration has few links")]
            let share = LINK * s.score / (1.0 + row.links.len() as f64).sqrt();
            for l in &row.links {
                *linked.entry(*l).or_default() += share;
            }
        }
        let mut out: Vec<Scored> = linked.into_iter().map(|(row, score)| Scored { row, score }).collect();
        out.sort_by(best_first);
        // One file must not fill the page.
        let mut seen: HashMap<usize, i32> = HashMap::new();
        for s in &mut out {
            let Some(row) = self.rows.get(s.row as usize) else { continue };
            let n = seen.entry(row.file).or_default();
            s.score *= SAME_FILE.powi(*n);
            *n += 1;
        }
        out.sort_by(best_first);
        out.truncate(limit);
        (out, support)
    }
}

fn minor(kind: &str) -> bool {
    matches!(kind, "variable" | "interface" | "type" | "column" | "index" | "schema")
}
fn synonyms(ideas: &[Vec<String>]) -> HashMap<String, Vec<String>> {
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    for idea in ideas {
        let stems: Vec<String> = idea.iter().map(|w| stem(w)).collect();
        for a in &stems {
            for b in &stems {
                let own = out.entry(a.clone()).or_default();
                if a != b && !own.contains(b) {
                    own.push(b.clone());
                }
            }
        }
    }
    out
}
