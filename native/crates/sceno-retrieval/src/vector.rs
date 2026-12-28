//! Exact search over unit vectors: every one is compared.
//!
//! An approximate index was considered and left out. It would answer a question
//! wrongly now and then to save time that isn't missing: see the measurements in
//! docs/native/retrieval.md.
use std::cmp::Reverse;
use std::collections::BinaryHeap;

use crate::lexical::{Scored, best_first};
use crate::{MAX_VECTOR_BYTES, Refused, Result};

const LANES: usize = 8;

#[derive(Debug)]
pub struct Vectors {
    dimension: usize,
    /// Row by row. `None` for a document without a vector.
    values: Vec<f32>,
    rows: Vec<u32>,
}

/// Eight sums side by side, then added in one fixed order. No fused multiply-add,
/// so every machine gives the same bits.
#[must_use]
pub fn dot(a: &[f32], b: &[f32]) -> f32 {
    let (a_chunks, b_chunks) = (a.chunks_exact(LANES), b.chunks_exact(LANES));
    let rest: f32 = a_chunks.remainder().iter().zip(b_chunks.remainder()).map(|(x, y)| x * y).sum();
    let mut sums = [0.0f32; LANES];
    for (x, y) in a_chunks.zip(b_chunks) {
        for ((s, x), y) in sums.iter_mut().zip(x).zip(y) {
            *s += x * y;
        }
    }
    let [a, b, c, d, e, f, g, h] = sums;
    ((a + b) + (c + d)) + ((e + f) + (g + h)) + rest
}
fn is_unit(v: &[f32]) -> bool {
    // NaN and infinity fail this too.
    (v.iter().map(|x| f64::from(*x) * f64::from(*x)).sum::<f64>().sqrt() - 1.0).abs() <= 1e-3
}

/// So that a heap keeps the worst of the best on top.
#[derive(PartialEq)]
struct Worst(Scored);
impl Eq for Worst {}
impl PartialOrd for Worst {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Worst {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        best_first(&other.0, &self.0)
    }
}

impl Vectors {
    /// `rows[i]` is the document that vector i belongs to.
    ///
    /// # Errors
    /// Refuses a wrong shape, a row twice, and a vector that isn't finite and of length 1.
    pub fn new(dimension: usize, values: Vec<f32>, rows: Vec<u32>, documents: usize) -> Result<Self> {
        if !(1..=8192).contains(&dimension) || rows.len().checked_mul(dimension) != Some(values.len()) {
            return Err(Refused("vector-shape"));
        }
        if values.len() * size_of::<f32>() > MAX_VECTOR_BYTES {
            return Err(Refused("vectors-too-large"));
        }
        let mut seen = vec![false; documents];
        for r in &rows {
            match seen.get_mut(*r as usize) {
                Some(s) if !*s => *s = true,
                _ => return Err(Refused("vector-shape")),
            }
        }
        if !values.chunks_exact(dimension).all(is_unit) {
            return Err(Refused("vector-not-normal"));
        }
        Ok(Self { dimension, values, rows })
    }

    /// The nearest `limit` rows whose cosine is at least `least`. Equal ones come in the order of their documents.
    ///
    /// # Errors
    /// Refuses a question of another dimension or that isn't of length 1, and stops when `go_on` says so.
    pub fn search(
        &self,
        question: &[f32],
        limit: usize,
        least: f32,
        mut go_on: impl FnMut() -> bool,
    ) -> Result<Vec<Scored>> {
        if question.len() != self.dimension {
            return Err(Refused("vector-shape"));
        }
        if !is_unit(question) || !least.is_finite() {
            return Err(Refused("vector-not-normal"));
        }
        let mut best: BinaryHeap<Reverse<Worst>> = BinaryHeap::with_capacity(limit + 1);
        for (i, (v, row)) in self.values.chunks_exact(self.dimension).zip(&self.rows).enumerate() {
            if i % 4096 == 0 && !go_on() {
                return Err(Refused("cancelled"));
            }
            let score = dot(v, question);
            if score >= least {
                best.push(Reverse(Worst(Scored { row: *row, score: f64::from(score) })));
                if best.len() > limit {
                    best.pop();
                }
            }
        }
        let mut out: Vec<Scored> = best.into_iter().map(|Reverse(Worst(s))| s).collect();
        out.sort_by(best_first);
        Ok(out)
    }
    #[must_use]
    pub fn len(&self) -> usize {
        self.rows.len()
    }
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }
}
