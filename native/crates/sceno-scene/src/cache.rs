use crate::Scene;
use sceno_types::{Digest, SceneKey};
use std::sync::Arc;

/// The scenes that were used last. A scene is found only by its whole key and the view of the reader,
/// so another project, another revision or changed rights never get an old one.
#[derive(Clone, Debug)]
pub struct SceneCache {
    /// Used last at the end.
    kept: Vec<Arc<Scene>>,
    scenes: usize,
    objects: usize,
}
impl SceneCache {
    /// Keeps at most this many scenes, and this many objects in all of them together.
    pub fn new(scenes: usize, objects: usize) -> SceneCache {
        SceneCache { kept: vec![], scenes, objects }
    }
    pub fn get(&mut self, key: &SceneKey, view: &Digest) -> Option<Arc<Scene>> {
        let i = self.kept.iter().position(|s| s.key() == key && s.view() == view)?;
        let s = self.kept.remove(i);
        self.kept.push(s.clone());
        Some(s)
    }
    /// Keeps a scene, and forgets every older revision that the same view could have asked for.
    pub fn put(&mut self, scene: Arc<Scene>) {
        let k = scene.key();
        self.kept.retain(|s| {
            let same = s.key().project == k.project && s.key().scene == k.scene;
            !(same && (s.key().revision < k.revision || (s.key() == k && s.view() == scene.view())))
        });
        self.kept.push(scene);
        while self.kept.len() > self.scenes || self.kept.iter().map(|s| s.len()).sum::<usize>() > self.objects {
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
