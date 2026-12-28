//! What the first hits hold of a question, as plain numbers.
use serde::Serialize;

use crate::Document;
use crate::lexical::{Lexical, Scored};
use crate::words::proper_names;

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    /// Words of the question that say something, by their stems.
    pub asked: usize,
    /// How many of them nothing in the scope has, synonyms included.
    pub unknown: usize,
    /// The largest share of the question, by weight, that one of the first hits holds.
    pub held: f64,
    /// The same, counting only its name, path and comments: what it is about, and not what it mentions.
    pub about: f64,
    /// The same as `held`, without synonyms.
    pub literal: f64,
    /// The share that all of the first hits hold together.
    pub together: f64,
    /// The heaviest word of the question that no first hit holds, as a share of the question.
    pub gap: f64,
    /// The heaviest word that no first hit has in its name, path or comments. It may still be in the code.
    pub silent: f64,
    /// `held` as the mean of the first hits: a subject has more than one place, a chance match has one.
    pub mean: f64,
    /// How far the score falls from the first to the tenth, as a share of the first.
    pub lead: f64,
    /// What the best score is of the best possible one.
    pub support: f64,
}

/// `rows` are the first hits. The numbers speak only about texts of this scope.
#[must_use]
pub fn evidence(lexical: &Lexical, question: &str, rows: &[u32], support: f64, lead: f64) -> Evidence {
    let asked: Vec<String> = Lexical::terms(question).into_iter().filter(|t| !lexical.is_everyday(t)).collect();
    let mut out = Evidence { asked: asked.len(), support, lead, ..Evidence::default() };
    out.unknown = asked.iter().filter(|t| lexical.sources(t).next().is_none()).count()
        + proper_names(question).iter().filter(|n| !lexical.is_written(n)).count();
    let total: f64 = asked.iter().map(|t| lexical.idf(t)).sum();
    if total <= 0.0 {
        return out;
    }
    let mut sums = vec![[0.0f64; 3]; rows.len()];
    for t in &asked {
        let share = lexical.idf(t) / total;
        let mut best = vec![[0.0f64; 3]; rows.len()];
        for (word, worth) in lexical.sources(t) {
            for p in lexical.postings(word) {
                let Some(b) = rows.iter().position(|r| *r == p.row).and_then(|at| best.get_mut(at)) else { continue };
                let [name, path, note, comments, _, _] = p.counts;
                b[0] = b[0].max(worth);
                b[1] = b[1].max(if name + path + note + comments > 0 { worth } else { 0.0 });
                b[2] = b[2].max(if worth >= 1.0 { 1.0 } else { 0.0 });
            }
        }
        let any = best.iter().map(|b| b[0]).fold(0.0, f64::max);
        out.together += share * any;
        if any == 0.0 {
            out.gap = out.gap.max(share);
        }
        if best.iter().all(|b| b[1] == 0.0) {
            out.silent = out.silent.max(share);
        }
        for (s, b) in sums.iter_mut().zip(best) {
            for (s, b) in s.iter_mut().zip(b) {
                *s += share * b;
            }
        }
    }
    let most = |i: usize| sums.iter().filter_map(|s| s.get(i)).copied().fold(0.0, f64::max);
    #[allow(clippy::cast_precision_loss, reason = "a handful of hits")]
    let judged = rows.len().max(1) as f64;
    out.mean = sums.iter().map(|s| s[0]).sum::<f64>() / judged;
    (out.held, out.about, out.literal) = (most(0), most(1), most(2));
    out
}

/// The fall from the first score to the tenth. With fewer hits than ten nothing competes with the first.
#[must_use]
pub fn lead(ranked: &[Scored]) -> f64 {
    let at = |i: usize| ranked.get(i).map_or(0.0, |s| s.score);
    if at(0) > 0.0 { (at(0) - at(9)) / at(0) } else { 0.0 }
}

/// A document's own text for the caller to compare with its source. Kept here so that no other module hands out text.
#[must_use]
pub fn id_of(documents: &[Document], row: u32) -> &str {
    documents.get(row as usize).map_or("", |d| &d.id)
}
