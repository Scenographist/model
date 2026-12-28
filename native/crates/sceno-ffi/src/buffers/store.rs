//! Checked geometry that stays in this process between questions (#326).
//!
//! Nothing here can be changed once it is stored, and nothing leaves the process. A name (`Held::id`) is no
//! right: each use says again who asks, for which project, scene, revision and purpose, and in which epoch of
//! rights, and all of it has to fit. docs/native-migration/buffer-reuse.md has the rules.

use crate::ops;
use sceno_geometry::FrozenMesh;
use sceno_spatial::BoxIndex;
use sceno_types::{Code, Digest, Error, Result};
use std::collections::{BTreeMap, BTreeSet};
use std::hash::{BuildHasher, RandomState};
use std::sync::Arc;

#[derive(Debug)]
pub enum Kept {
    Mesh(FrozenMesh),
    Boxes(BoxIndex),
}
impl Kept {
    pub fn bytes(&self) -> usize {
        match self {
            Kept::Mesh(m) => m.bytes(),
            Kept::Boxes(b) => b.bytes(),
        }
    }
    pub fn answers(&self, what: u32) -> bool {
        match self {
            Kept::Mesh(_) => matches!(what, ops::MESH_DIGEST | ops::MESH_TOPOLOGY | ops::MESH_SOLID),
            Kept::Boxes(_) => what == ops::BOXES_ASK,
        }
    }
}

/// The most that is held at one time.
#[derive(Clone, Copy, Debug)]
pub struct Caps {
    pub bytes: usize,
    pub names: usize,
    /// Projects whose epoch is remembered. It cannot be forgotten: an older epoch would count again.
    pub projects: usize,
    /// Withdrawn contents of one project and epoch. With one more, the whole project is withdrawn.
    pub withdrawn: usize,
}
impl Caps {
    pub const DEFAULT: Caps = Caps { bytes: 256 << 20, names: 64, projects: 4096, withdrawn: 1024 };
}

/// Whose rights count.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Owner {
    pub account: String,
    pub project: String,
}
/// For what something was stored. Each use has to say the same.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    pub owner: Owner,
    pub scene: String,
    pub revision: u64,
    pub snapshot: String,
    pub purpose: String,
}

#[derive(Debug)]
struct Held {
    id: String,
    place: Place,
    content: Digest,
    what: Arc<Kept>,
}
#[derive(Debug, Default)]
struct Rights {
    epoch: u64,
    withdrawn: BTreeSet<Digest>,
    everything: bool,
}

#[derive(Debug)]
pub struct Store {
    caps: Caps,
    /// Differs from process to process, so that a name from before a restart means nothing here.
    process: String,
    named: u64,
    /// Used last at the end. What was not used for longest goes first: a count of uses decides, and no clock.
    held: Vec<Held>,
    rights: BTreeMap<Owner, Rights>,
}
fn unknown() -> Error {
    Error::new(Code::NotFound, "nothing is held under this name for this caller")
}
fn withdrawn() -> Error {
    Error::new(Code::Withheld, "the right to this content was withdrawn")
}
fn old(what: &str) -> Error {
    Error::new(Code::Stale, format!("this belongs to another {what}"))
}

impl Store {
    pub fn new(caps: Caps) -> Store {
        // The standard library seeds each `RandomState` from the system.
        let part = || RandomState::new().hash_one("sceno-native");
        let process = format!("{:016x}{:016x}", part(), part());
        Store { caps, process, named: 0, held: vec![], rights: BTreeMap::new() }
    }
    /// Takes note of the epoch. A newer one ends everything that the project had before; an older one is refused.
    fn enter(&mut self, owner: &Owner, epoch: u64) -> Result<&mut Rights> {
        if !self.rights.contains_key(owner) && self.rights.len() >= self.caps.projects {
            return Err(Error::new(Code::LimitExceeded, "too many projects for one process; start a new one"));
        }
        let rights = self.rights.entry(owner.clone()).or_insert_with(|| Rights { epoch, ..Rights::default() });
        if epoch < rights.epoch {
            return Err(old("epoch of rights"));
        }
        if epoch > rights.epoch {
            *rights = Rights { epoch, ..Rights::default() };
            self.held.retain(|h| h.place.owner != *owner);
        }
        Ok(rights)
    }
    /// Whether this content may be stored and used now. Ask before reading it.
    pub fn allowed(&mut self, owner: &Owner, epoch: u64, content: &Digest) -> Result<()> {
        let rights = self.enter(owner, epoch)?;
        if rights.everything || rights.withdrawn.contains(content) { Err(withdrawn()) } else { Ok(()) }
    }
    /// Stores it and gives its name. The same content for the same place keeps the name that it has.
    pub fn keep(&mut self, place: Place, epoch: u64, content: Digest, what: Kept) -> Result<String> {
        self.allowed(&place.owner, epoch, &content)?;
        if what.bytes() > self.caps.bytes {
            let (n, most) = (what.bytes(), self.caps.bytes);
            return Err(Error::new(Code::LimitExceeded, format!("{n} bytes to hold, at most {most}")));
        }
        Ok(self.name(place, content, Arc::new(what)))
    }
    /// Gives a name for content that this owner already has here for this purpose, in this or another revision.
    pub fn again(&mut self, place: Place, epoch: u64, content: Digest) -> Result<String> {
        self.allowed(&place.owner, epoch, &content)?;
        let same = |h: &&Held| h.content == content && h.place.owner == place.owner && h.place.purpose == place.purpose;
        let what = self.held.iter().find(same).map(|h| h.what.clone()).ok_or_else(unknown)?;
        Ok(self.name(place, content, what))
    }
    fn name(&mut self, place: Place, content: Digest, what: Arc<Kept>) -> String {
        if let Some(i) = self.held.iter().position(|h| h.content == content && h.place == place) {
            let h = self.held.remove(i);
            let id = h.id.clone();
            self.held.push(h);
            return id;
        }
        self.named += 1;
        let id = format!("{}-{}", self.process, self.named);
        self.held.push(Held { id: id.clone(), place, content, what });
        while self.held.len() > self.caps.names || self.bytes() > self.caps.bytes {
            self.held.remove(0);
        }
        id
    }
    /// The geometry of this name, if every word about it is still true.
    pub fn find(&mut self, id: &str, place: &Place, epoch: u64, content: &Digest) -> Result<Arc<Kept>> {
        self.allowed(&place.owner, epoch, content)?;
        // A name of somebody else, a name from before a restart and one that had to make room all look the same.
        let mine = |h: &Held| {
            h.id == id
                && h.place.owner == place.owner
                && h.place.scene == place.scene
                && h.place.purpose == place.purpose
        };
        let i = self.held.iter().position(mine).ok_or_else(unknown)?;
        if self.held[i].place != *place {
            return Err(old("revision of the scene"));
        }
        if self.held[i].content != *content {
            return Err(old("content"));
        }
        let h = self.held.remove(i);
        let what = h.what.clone();
        self.held.push(h);
        Ok(what)
    }
    /// Makes room. The content may be stored again.
    pub fn release(&mut self, owner: &Owner, epoch: u64, content: &Digest) -> Result<()> {
        self.enter(owner, epoch)?;
        self.held.retain(|h| h.place.owner != *owner || h.content != *content);
        Ok(())
    }
    /// Ends the right to one content, or to all of them, until the next epoch.
    pub fn withdraw(&mut self, owner: &Owner, epoch: u64, content: Option<Digest>) -> Result<()> {
        let most = self.caps.withdrawn;
        let rights = self.enter(owner, epoch)?;
        if let Some(c) = content {
            rights.withdrawn.insert(c);
        }
        rights.everything |= content.is_none() || rights.withdrawn.len() > most;
        if rights.everything {
            rights.withdrawn.clear();
            self.held.retain(|h| h.place.owner != *owner);
        } else {
            self.held.retain(|h| h.place.owner != *owner || Some(h.content) != content);
        }
        Ok(())
    }
    pub fn names(&self) -> usize {
        self.held.len()
    }
    /// Memory of all that is held. Two names for one content count once.
    pub fn bytes(&self) -> usize {
        let first = |i: usize| !self.held[..i].iter().any(|h| Arc::ptr_eq(&h.what, &self.held[i].what));
        (0..self.held.len()).filter(|i| first(*i)).map(|i| self.held[i].what.bytes()).sum()
    }
}
