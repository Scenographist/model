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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Command {
    Play,
    Pause,
    /// Moves to a show time and goes on as before, playing or paused. Cues that are jumped over do not fire.
    Seek(u64),
}

/// One cue, fired once.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fired {
    /// Tick of the clock on the wall, which never stops.
    pub wall: u64,
    /// Position in [`Score::cues`].
    pub cue: usize,
}

/// Plays a score under commands, from show time 0 and paused, up to but not including the wall tick `until`.
///
/// A cue on the very tick of a pause has not fired yet, and fires when play goes on. A cue on the tick that a seek goes
/// to fires. Jumping back makes cues fire again. Playing stops at the end of the clock.
///
/// # Errors
/// For commands that are not in the order of time, a seek past the clock, and more than `most` fired cues.
pub fn play(score: &Score, commands: &[(u64, Command)], until: u64, most: usize) -> Result<Vec<Fired>, Refusal> {
    if commands.windows(2).any(|w| w[1].0 < w[0].0) || commands.last().is_some_and(|c| c.0 > until) {
        return Err(Refusal::OutOfOrder("commands"));
    }
    let (mut wall, mut show, mut playing) = (0_u64, 0_u64, false);
    let mut out = Vec::new();
    let steps = commands.iter().map(|(at, c)| (*at, Some(*c))).chain([(until, None)]);
    for (at, command) in steps {
        if playing {
            // One past the last tick, so that a cue on the last tick still fires.
            let end = show.saturating_add(at - wall).min(MAX_TICK + 1);
            let first = score.0.partition_point(|c| c.at < show);
            let due = score.due(show, end);
            if due.len() > most - out.len() {
                return Err(Refusal::OutOfRange("fired cues"));
            }
            out.extend(due.iter().enumerate().map(|(i, c)| Fired { wall: wall + (c.at - show), cue: first + i }));
            show = end;
        }
        wall = at;
        match command {
            Some(Command::Play) => playing = true,
            Some(Command::Pause) => playing = false,
            Some(Command::Seek(to)) if to <= MAX_TICK => show = to,
            Some(Command::Seek(_)) => return Err(Refusal::OutOfRange("seek")),
            None => {}
        }
    }
    Ok(out)
}
