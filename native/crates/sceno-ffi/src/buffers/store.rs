//! What a caller sent once and may ask about again, until it is released, withdrawn, too old or thrown out.
//!
//! A handle opens nothing by itself. Every use says again who asks, for which project, scene, revision, purpose and
//! epoch, and all of it has to be what it was when the thing was sent. The answer to a wrong use never says what was wrong.

use sceno_types::{Digest, Hasher};
use std::hash::{BuildHasher, Hasher as _, RandomState};
use std::sync::Arc;

/// Bytes of everything that is held together. `benchmarks/native/buffer-reuse.v1.json` fixed it.
pub const MAX_HELD_BYTES: usize = 256 << 20;
pub const MAX_HELD_THINGS: usize = 64;
/// Projects whose epoch is remembered. The one asked about longest ago is forgotten first, with all it holds.
pub const MAX_PROJECTS: usize = 256;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Owner {
    pub account: String,
    pub project: String,
}
/// Everything that a use has to repeat.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Bond {
    pub owner: Owner,
    /// Id, revision and digest of the frozen scene.
    pub scene: (String, u64, String),
    /// SHA-256 of the profile that was admitted.
    pub profile: String,
    pub purpose: String,
    /// Goes up when rights change. A lower one than the last is never served.
    pub epoch: u64,
}
#[derive(Debug)]
struct Held<T> {
    handle: String,
    bond: Bond,
    capabilities: Vec<String>,
    content: String,
    bytes: usize,
    thing: Arc<T>,
}
/// There is nothing for this request. It does not say whether there is something for another one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NotHeld;
/// One thing is larger than everything may be together.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TooLarge;

#[derive(Debug)]
pub struct Store<T> {
    /// Used last at the end.
    held: Vec<Held<T>>,
    /// The highest epoch that was seen for each project, asked about last at the end.
    epochs: Vec<(Owner, u64)>,
    most_bytes: usize,
    most_things: usize,
    /// Differs from process to process, so an old handle never fits a new process.
    life: Digest,
    given: u64,
    evicted: u64,
}
impl<T> Store<T> {
    pub fn new(most_bytes: usize, most_things: usize) -> Store<T> {
        let mut h = Hasher::default();
        // The standard library takes its seeds from the system.
        (0..4).for_each(|i| {
            let mut one = RandomState::new().build_hasher();
            one.write_u64(i);
            h.u64(one.finish());
        });
        h.u64(u64::from(std::process::id()));
        Store { held: vec![], epochs: vec![], most_bytes, most_things, life: h.finish(), given: 0, evicted: 0 }
    }
    /// Whether this epoch still counts. A higher one than the last ends everything that was sent before it.
    fn current(&mut self, owner: &Owner, epoch: u64) -> bool {
        let known = self.epochs.iter().position(|e| e.0 == *owner).map(|i| self.epochs.remove(i));
        let highest = known.as_ref().map_or(epoch, |k| k.1.max(epoch));
        if known.is_some_and(|k| k.1 < epoch) {
            self.held.retain(|h| h.bond.owner != *owner);
        }
        self.epochs.push((owner.clone(), highest));
        if self.epochs.len() > MAX_PROJECTS {
            let (gone, _) = self.epochs.remove(0);
            self.held.retain(|h| h.bond.owner != gone);
        }
        epoch == highest
    }
    /// The handle of the very same thing, if it is still here.
    pub fn find(&mut self, bond: &Bond, capabilities: &[String], content: &str) -> Result<Option<String>, NotHeld> {
        if !self.current(&bond.owner, bond.epoch) {
            return Err(NotHeld);
        }
        let same = |h: &Held<T>| h.bond == *bond && h.capabilities == capabilities && h.content == content;
        Ok(self.held.iter().position(same).map(|i| {
            let h = self.held.remove(i);
            let handle = h.handle.clone();
            self.held.push(h);
            handle
        }))
    }
    /// Keeps a thing and gives its handle. Older revisions of the same scene end, and then whatever was used longest
    /// ago, until there is room.
    pub fn hold(
        &mut self,
        bond: Bond,
        capabilities: Vec<String>,
        content: String,
        bytes: usize,
        thing: T,
    ) -> Result<Result<String, NotHeld>, TooLarge> {
        if bytes > self.most_bytes || self.most_things == 0 {
            return Err(TooLarge);
        }
        // While the thing was read, the epoch may have gone up.
        match self.find(&bond, &capabilities, &content) {
            Err(NotHeld) => return Ok(Err(NotHeld)),
            Ok(Some(handle)) => return Ok(Ok(handle)),
            Ok(None) => {}
        }
        self.held
            .retain(|h| h.bond.owner != bond.owner || h.bond.scene.0 != bond.scene.0 || h.bond.scene.1 >= bond.scene.1);
        while self.held.len() >= self.most_things || self.bytes() > self.most_bytes - bytes {
            self.held.remove(0);
            self.evicted += 1;
        }
        self.given += 1;
        let mut h = Hasher::default();
        h.bytes(&self.life.0).u64(self.given).text(&content);
        let handle = h.finish().to_string();
        self.held.push(Held { handle: handle.clone(), bond, capabilities, content, bytes, thing: Arc::new(thing) });
        Ok(Ok(handle))
    }
    /// The thing, to read. It stays alive for this one answer also if it is thrown out in the meantime.
    pub fn get(&mut self, handle: &str, content: &str, bond: &Bond, capability: &str) -> Result<Arc<T>, NotHeld> {
        if !self.current(&bond.owner, bond.epoch) {
            return Err(NotHeld);
        }
        let fits = |h: &Held<T>| {
            h.handle == handle
                && h.content == content
                && h.bond == *bond
                && h.capabilities.iter().any(|c| c == capability)
        };
        let i = self.held.iter().position(fits).ok_or(NotHeld)?;
        let h = self.held.remove(i);
        let thing = h.thing.clone();
        self.held.push(h);
        Ok(thing)
    }
    /// Lets one thing go. Only for the project that sent it. Says whether there was one.
    pub fn release(&mut self, owner: &Owner, handle: &str) -> bool {
        let before = self.held.len();
        self.held.retain(|h| h.bond.owner != *owner || h.handle != handle);
        self.held.len() < before
    }
    /// Ends everything of a project, also when its epoch did not change. Says how many things there were.
    pub fn withdraw(&mut self, owner: &Owner, epoch: u64) -> usize {
        let before = self.held.len();
        self.held.retain(|h| h.bond.owner != *owner);
        let gone = before - self.held.len();
        self.current(owner, epoch);
        gone
    }
    pub fn bytes(&self) -> usize {
        self.held.iter().map(|h| h.bytes).sum()
    }
    /// Things and bytes of one project. Of others nobody learns anything.
    pub fn of(&self, owner: &Owner) -> (usize, usize) {
        let own = self.held.iter().filter(|h| h.bond.owner == *owner);
        own.fold((0, 0), |(n, b), h| (n + 1, b + h.bytes))
    }
    pub fn evicted(&self) -> u64 {
        self.evicted
    }
    pub fn len(&self) -> usize {
        self.held.len()
    }
    pub fn is_empty(&self) -> bool {
        self.held.is_empty()
    }
}
