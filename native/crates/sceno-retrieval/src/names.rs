//! Declarations that a question spells out: `path#name`, a path, `moveLamp`, `move_lamp` or `SceneGraph.commit`.
use std::collections::HashMap;

use crate::Document;
use crate::words::identifiers;

/// More declarations of one name than this, and the name says too little.
const MOST: usize = 8;

#[derive(Debug, Default)]
pub struct Names {
    by_name: HashMap<String, Vec<u32>>,
    by_last: HashMap<String, Vec<u32>>,
    by_path: HashMap<String, Vec<u32>>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Named {
    pub rows: Vec<u32>,
    /// Names that look like code and that nothing here has. One answer for a name that is denied and one that doesn't exist.
    pub unknown: usize,
}

fn looks_like_code(w: &str) -> bool {
    let inner_capital = w.chars().zip(w.chars().skip(1)).any(|(a, b)| a.is_lowercase() && b.is_uppercase());
    inner_capital
        || w.contains('_')
        || w.contains('#')
        || w.contains('/')
        || w.split('.').filter(|p| !p.is_empty()).count() > 1
}

impl Names {
    #[must_use]
    pub fn build(documents: &[Document]) -> Self {
        let mut out = Self::default();
        for (row, d) in (0u32..).zip(documents) {
            out.by_name.entry(d.name.clone()).or_default().push(row);
            if let Some((_, last)) = d.name.rsplit_once('.') {
                out.by_last.entry(last.to_owned()).or_default().push(row);
            }
            out.by_path.entry(d.path.clone()).or_default().push(row);
        }
        out
    }

    fn whole(&self, documents: &[Document], name: &str) -> Vec<u32> {
        let rows = |m: &HashMap<String, Vec<u32>>, k: &str| m.get(k).cloned().unwrap_or_default();
        if let Some((path, own)) = name.split_once('#') {
            return rows(&self.by_path, path)
                .into_iter()
                .filter(|r| documents.get(*r as usize).is_some_and(|d| d.name == own))
                .collect();
        }
        let own = rows(&self.by_name, name);
        if own.is_empty() { rows(&self.by_last, name) } else { own }
    }

    /// In the order of the question. A member of a class that is listed only as a whole gives the class.
    #[must_use]
    pub fn find(&self, documents: &[Document], question: &str) -> Named {
        let mut out = Named::default();
        let words =
            question.split(|c: char| c.is_whitespace() || ",;:()\"'`<>[]{}?!".contains(c)).map(|w| w.trim_matches('.'));
        for word in words.filter(|w| looks_like_code(w)) {
            let mut found = self.whole(documents, word);
            if found.is_empty()
                && let Some((owner, member)) = word.rsplit_once('.')
            {
                found = self.whole(documents, owner);
                found.retain(|r| {
                    documents
                        .get(*r as usize)
                        .is_some_and(|d| identifiers(&d.text).contains(member) || member.len() < 4)
                });
            }
            if found.is_empty() && !self.by_path.contains_key(word) {
                out.unknown += 1;
            }
            if found.len() <= MOST {
                for r in found {
                    if !out.rows.contains(&r) {
                        out.rows.push(r);
                    }
                }
            }
        }
        out
    }
}
