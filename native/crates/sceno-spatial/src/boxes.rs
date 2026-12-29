use sceno_geometry::{Aabb, Contact, Sweep, Tree};
use sceno_scene::Scene;
use sceno_types::{
    Code, Digest, Error, Hasher, Keyed, Limits, MAX_COORDINATE_M, P3, Result, SceneKey, Work, check_point, reserve,
};

/// What an index was built from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Stamp {
    pub key: SceneKey,
    /// Digest of what the reader may see.
    pub view: Digest,
}
/// Which boxes count.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Filter {
    /// A box counts if it is in one of these 32 layers.
    pub layers: u32,
    /// A box that never counts, such as the one that asks.
    pub except: Option<u32>,
}
impl Filter {
    pub const ALL: Filter = Filter { layers: u32::MAX, except: None };
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Question {
    /// Every box with a point in common with this one, by number.
    Overlap { with: Aabb, filter: Filter },
    /// The `k` nearest within `far` metres, nearest first. Of two at the same distance the lower number is first.
    Nearest { to: Aabb, k: usize, far: f64, filter: Filter },
    /// The `k` that are met first, in that order. Of two at the same time the lower number is first.
    First { by: Sweep, k: usize, filter: Filter },
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Found {
    pub item: u32,
    /// Metres for `Nearest`, time for `First`, 0 for `Overlap`.
    pub value: f64,
    /// For `Overlap` and `First`: only the surfaces meet.
    pub touching: bool,
}

/// A tree over boxes, with a layer mask for each. It never changes what it was built from without saying so.
#[derive(Clone, Debug)]
pub struct BoxIndex {
    tree: Tree,
    layers: Vec<u32>,
    stamp: Stamp,
    content: Digest,
}
fn content(boxes: &[Aabb], layers: &[u32]) -> Digest {
    let mut h = Hasher::default();
    h.u64(boxes.len() as u64);
    for (b, l) in boxes.iter().zip(layers) {
        b.min.iter().chain(&b.max).for_each(|x| {
            h.f64(*x);
        });
        h.u64(u64::from(*l));
    }
    h.finish()
}
fn bounded(boxes: &[Aabb]) -> Result<()> {
    boxes.iter().enumerate().try_for_each(|(i, b)| check_point(&b.min, i).and_then(|()| check_point(&b.max, i)))
}
/// The middle of an object is within 10 km, but its box may stick out. Up to here, squares of distances are finite.
const WIDEST: f64 = 1e100;
impl BoxIndex {
    pub fn build(
        boxes: Vec<Aabb>,
        layers: Vec<u32>,
        stamp: Stamp,
        limits: &Limits,
        work: &mut Work,
    ) -> Result<BoxIndex> {
        Limits::check("boxes", boxes.len(), limits.triangles)?;
        if boxes.len() != layers.len() {
            return Err(Error::malformed(format!("{} boxes and {} layers", boxes.len(), layers.len())));
        }
        bounded(&boxes)?;
        BoxIndex::placed(boxes, layers, stamp, work)
    }
    fn placed(boxes: Vec<Aabb>, layers: Vec<u32>, stamp: Stamp, work: &mut Work) -> Result<BoxIndex> {
        let content = content(&boxes, &layers);
        Ok(BoxIndex { tree: Tree::build(boxes, work)?, layers, stamp, content })
    }
    /// The same things in other places, and whether the tree had to be built again. This takes the old index, so
    /// nobody can go on asking one that is half moved.
    pub fn refit(mut self, boxes: Vec<Aabb>, stamp: Stamp, work: &mut Work) -> Result<(BoxIndex, bool)> {
        bounded(&boxes)?;
        self.content = content(&boxes, &self.layers);
        let rebuilt = self.tree.refit(boxes, work)?;
        self.stamp = stamp;
        Ok((self, rebuilt))
    }
    pub fn stamp(&self) -> &Stamp {
        &self.stamp
    }
    /// Digest of the boxes and layers.
    pub fn content(&self) -> &Digest {
        &self.content
    }
    pub fn boxes(&self) -> &[Aabb] {
        self.tree.boxes()
    }
    pub fn len(&self) -> usize {
        self.tree.len()
    }
    pub fn is_empty(&self) -> bool {
        self.tree.is_empty()
    }
    /// Memory that it keeps.
    pub fn bytes(&self) -> usize {
        self.tree.bytes() + self.layers.capacity() * size_of::<u32>()
    }
    fn counts(&self, i: u32, f: &Filter) -> bool {
        self.layers[i as usize] & f.layers != 0 && f.except != Some(i)
    }
    fn require(&self, asked: &Stamp) -> Result<()> {
        self.stamp.key.require(&asked.key)?;
        if self.stamp.view != asked.view {
            return Err(Error::new(Code::Stale, "the rights of this reader have changed"));
        }
        Ok(())
    }
    /// Adds the answer to `out`. More than `cap` boxes refuse the question: a list that was cut would hide something.
    fn one(&self, q: &Question, cap: usize, work: &mut Work, out: &mut Vec<Found>) -> Result<()> {
        let from = out.len();
        let mut best: Vec<(u32, f64, bool)> = vec![];
        let few = |k: usize| Limits::check("things asked for", k, cap);
        match *q {
            Question::Overlap { with, ref filter } => {
                valid(&with)?;
                let mut hits = vec![];
                self.tree.meeting(&with, work, &mut hits)?;
                for item in hits.into_iter().filter(|i| self.counts(*i, filter)) {
                    if out.len() - from == cap {
                        return Err(too_many(cap));
                    }
                    let touching =
                        self.boxes()[item as usize].relation(&with) == sceno_geometry::bounds::Overlap::Touch;
                    out.push(Found { item, value: 0.0, touching });
                }
                return Ok(());
            }
            Question::Nearest { to, k, far, ref filter } => {
                valid(&to)?;
                few(k)?;
                if far.is_nan() || far < 0.0 {
                    return Err(Error::malformed(format!("a distance of {far}")));
                }
                // Monotone: what is inside a box is not nearer than the box.
                let near = |b: &Aabb| Some(b.distance_squared(&to).sqrt()).filter(|d| *d <= far);
                let value =
                    |i: u32, b: &Aabb, _: &mut Work| Ok(near(b).filter(|_| self.counts(i, filter)).map(|d| (d, false)));
                self.tree.best(k, near, value, work, &mut best)?;
            }
            Question::First { ref by, k, ref filter } => {
                few(k)?;
                let value = |i: u32, b: &Aabb, _: &mut Work| {
                    let c: Option<Contact> = if self.counts(i, filter) { by.meets(b) } else { None };
                    Ok(c.map(|c| (c.t, c.grazing)))
                };
                self.tree.best(k, |b| by.earliest(b), value, work, &mut best)?;
            }
        }
        out.extend(best.iter().map(|&(item, value, touching)| Found { item, value, touching }));
        Ok(())
    }
    /// All answers in one list, and where each ends. If one question is refused, all are.
    pub fn ask(
        &self,
        asked: &Stamp,
        questions: &[Question],
        limits: &Limits,
        work: &mut Work,
    ) -> Result<(Vec<Found>, Vec<u32>)> {
        self.require(asked)?;
        Limits::check("questions", questions.len(), limits.results)?;
        let (mut out, mut ends) = (vec![], reserve(questions.len(), "answers")?);
        for (i, q) in questions.iter().enumerate() {
            let left = limits.results.min(u32::MAX as usize) - out.len();
            self.one(q, left, work, &mut out).map_err(|e| Error::new(e.code, format!("question {i}: {}", e.detail)))?;
            ends.push(out.len() as u32);
        }
        Ok((out, ends))
    }
    /// All pairs with a point in common, the lower number first, in order. For both boxes `layers` has to fit.
    pub fn pairs(&self, asked: &Stamp, layers: u32, cap: usize, work: &mut Work) -> Result<Vec<[u32; 2]>> {
        self.require(asked)?;
        let (mut out, mut hits) = (vec![], vec![]);
        for i in 0..self.len() as u32 {
            if self.layers[i as usize] & layers == 0 {
                continue;
            }
            hits.clear();
            self.tree.meeting(&self.boxes()[i as usize], work, &mut hits)?;
            for j in hits.iter().filter(|j| **j > i && self.layers[**j as usize] & layers != 0) {
                if out.len() == cap {
                    return Err(too_many(cap));
                }
                out.push([i, *j]);
            }
        }
        Ok(out)
    }
}
fn too_many(cap: usize) -> Error {
    Error::new(Code::LimitExceeded, format!("more than {cap} boxes; ask about a smaller place"))
}
fn valid(b: &Aabb) -> Result<()> {
    Aabb::new(b.min, b.max)?;
    check_point(&b.min, 0)?;
    check_point(&b.max, 1)
}

/// The boxes of a scene. Objects without a box, or with one that this reader may not see, are not in it.
#[derive(Clone, Debug)]
pub struct SceneIndex {
    boxes: BoxIndex,
    /// Object numbers, ascending.
    objects: Vec<u32>,
}
impl SceneIndex {
    pub const SHOWN: u32 = 1;
    pub const HIDDEN: u32 = 2;
    pub const LOCKED: u32 = 4;

    pub fn of(scene: &Scene, limits: &Limits, work: &mut Work) -> Result<SceneIndex> {
        let mut parts = (vec![], vec![], vec![]);
        for ((i, b), o) in scene.bounds().iter().enumerate().zip(scene.objects()) {
            if let Some(b) = b {
                parts.0.push(i as u32);
                parts.1.push(*b);
                let shown = if o.visible { Self::SHOWN } else { Self::HIDDEN };
                parts.2.push(shown | if o.locked { Self::LOCKED } else { 0 });
            }
        }
        let stamp = Stamp { key: scene.key().clone(), view: *scene.view() };
        Limits::check("boxes", parts.1.len(), limits.triangles)?;
        // This is also false for a number that is none.
        let fits = |b: &Aabb| b.min.iter().chain(&b.max).all(|x| x.abs() <= WIDEST);
        if !parts.1.iter().all(fits) {
            return Err(Error::new(Code::OutOfBounds, "an object is too large"));
        }
        Ok(SceneIndex { boxes: BoxIndex::placed(parts.1, parts.2, stamp, work)?, objects: parts.0 })
    }
    /// The number of the object in the scene that a found item stands for.
    pub fn object(&self, item: u32) -> u32 {
        self.objects[item as usize]
    }
    /// The item of an object, if it has a box.
    pub fn item(&self, object: u32) -> Option<u32> {
        self.objects.binary_search(&object).ok().map(|i| i as u32)
    }
    pub fn boxes(&self) -> &BoxIndex {
        &self.boxes
    }
}
impl Keyed for SceneIndex {
    fn key(&self) -> &SceneKey {
        &self.boxes.stamp.key
    }
    fn view(&self) -> &Digest {
        &self.boxes.stamp.view
    }
    fn items(&self) -> usize {
        self.objects.len()
    }
}
impl Question {
    /// Everything that a straight line from one point to another passes, in order.
    pub fn along(from: P3, to: P3, k: usize, filter: Filter) -> Result<Question> {
        Ok(Question::First { by: Sweep::segment(from, to)?, k, filter })
    }
    /// What a box meets that moves and has to keep `clearance` metres free on every side. The corners of the free
    /// space are square and not round, so it can find something that is slightly farther away.
    pub fn clear_way(moving: Aabb, motion: P3, clearance: f64, k: usize, filter: Filter) -> Result<Question> {
        if !(0.0..=MAX_COORDINATE_M).contains(&clearance) {
            return Err(Error::malformed(format!("a clearance of {clearance}")));
        }
        Ok(Question::First { by: Sweep::new(moving, motion, 1.0)?.grown(clearance), k, filter })
    }
}
