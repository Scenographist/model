use crate::{Code, Digest, Error, Hasher, Result};

/// Which content an index or an answer belongs to. Two are the same only if every part is.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct SceneKey {
    pub project: String,
    pub scene: String,
    pub revision: u64,
    pub digest: Digest,
}
impl SceneKey {
    /// Refuses content of another project, scene, revision or digest. The text does not say what the other one is.
    pub fn require(&self, asked: &SceneKey) -> Result<()> {
        if self.project != asked.project || self.scene != asked.scene {
            return Err(Error::new(Code::NotFound, "there is no such scene here"));
        }
        if self.revision != asked.revision || self.digest != asked.digest {
            return Err(Error::new(Code::Stale, "this is not the revision that was asked about"));
        }
        Ok(())
    }
    /// One value for a cache.
    pub fn identity(&self) -> Digest {
        let mut h = Hasher::default();
        h.text(&self.project).text(&self.scene).u64(self.revision).bytes(&self.digest.0);
        h.finish()
    }
}
