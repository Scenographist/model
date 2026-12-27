//! Order, overlap and replay of cues.

use std::collections::{BTreeMap, BTreeSet};

use crate::{Refusal, clock::MAX_TICK};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cue {
    pub id: String,
    /// What it drives. Two cues can only be in each other's way on one target.
    pub target: String,
    pub at: u64,
    /// In ticks. 0 is a cue without length.
    pub length: u64,
    /// Decides between cues of the same tick. The id decides what is left.
    pub order: i64,
}

/// Cues in the one order in which they fire.
#[derive(Clone, Debug)]
pub struct Score(Vec<Cue>);

impl Score {
    /// # Errors
    /// For an id that appears twice, or a cue that ends past the last tick.
    pub fn new(mut cues: Vec<Cue>) -> Result<Self, Refusal> {
        if cues.iter().any(|c| c.at.checked_add(c.length).is_none_or(|end| end > MAX_TICK)) {
            return Err(Refusal::OutOfRange("cue"));
        }
        if cues.iter().map(|c| &c.id).collect::<BTreeSet<_>>().len() != cues.len() {
            return Err(Refusal::OutOfOrder("cue listed twice"));
        }
        cues.sort_by(|a, b| (a.at, a.order, &a.id).cmp(&(b.at, b.order, &b.id)));
        Ok(Self(cues))
    }
    #[must_use]
    pub fn cues(&self) -> &[Cue] {
        &self.0
    }
    /// Cues that start in `from..to`. Windows that join without a gap fire each cue once.
    #[must_use]
    pub fn due(&self, from: u64, to: u64) -> &[Cue] {
        let start = self.0.partition_point(|c| c.at < from);
        let end = self.0.partition_point(|c| c.at < to);
        &self.0[start..end.max(start)]
    }
    /// Pairs on one target that share time, as positions in [`Score::cues`], the earlier first.
    /// A cue that starts on the tick another ends on does not overlap it. Two that start together do.
    ///
    /// # Errors
    /// For more than `most` pairs. A list that was cut would hide something.
    pub fn overlaps(&self, most: usize) -> Result<Vec<(usize, usize)>, Refusal> {
        let mut running: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        let mut out = Vec::new();
        for (i, c) in self.0.iter().enumerate() {
            let open = running.entry(&c.target).or_default();
            open.retain(|k| self.0[*k].at + self.0[*k].length > c.at || self.0[*k].at == c.at);
            if open.len() > most - out.len() {
                return Err(Refusal::OutOfRange("overlaps"));
            }
            out.extend(open.iter().map(|k| (*k, i)));
            open.push(i);
        }
        out.sort_unstable();
        Ok(out)
    }
}
