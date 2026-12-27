use crate::{Digest, SceneKey};
use std::sync::Arc;

/// Something that was made from one revision as one reader may see it.
pub trait Keyed {
    fn key(&self) -> &SceneKey;
    fn view(&self) -> &Digest;
    /// Counted against the size of a cache.
    fn items(&self) -> usize;
}

/// The things that were used last. One is found only by its whole key and the view of the reader,
/// so another project, another revision or changed rights never get an old one.
#[derive(Clone, Debug)]
pub struct Cache<T> {
    /// Used last at the end.
    kept: Vec<Arc<T>>,
    things: usize,
    items: usize,
}
impl<T: Keyed> Cache<T> {
    /// Keeps at most this many things, and this many items in all of them together.
    pub fn new(things: usize, items: usize) -> Cache<T> {
        Cache { kept: vec![], things, items }
    }
    pub fn get(&mut self, key: &SceneKey, view: &Digest) -> Option<Arc<T>> {
        let i = self.kept.iter().position(|s| s.key() == key && s.view() == view)?;
        let s = self.kept.remove(i);
        self.kept.push(s.clone());
        Some(s)
    }
    /// Keeps a thing, and forgets every older revision that the same view could have asked for.
    pub fn put(&mut self, thing: Arc<T>) {
        let k = thing.key();
        self.kept.retain(|s| {
            let same = s.key().project == k.project && s.key().scene == k.scene;
            !(same && (s.key().revision < k.revision || (s.key() == k && s.view() == thing.view())))
        });
        self.kept.push(thing);
        while self.kept.len() > self.things || self.kept.iter().map(|s| s.items()).sum::<usize>() > self.items {
            if self.kept.is_empty() {
                break;
            }
            self.kept.remove(0);
        }
    }
    /// Forgets everything of a project, for example when a right was withdrawn.
    pub fn forget(&mut self, project: &str) {
        self.kept.retain(|s| s.key().project != project);
    }
    pub fn len(&self) -> usize {
        self.kept.len()
    }
    pub fn is_empty(&self) -> bool {
        self.kept.is_empty()
    }
}
