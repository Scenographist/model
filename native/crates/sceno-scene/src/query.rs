use crate::scene::{Link, NONE, Scene, Trigger, WITHHELD};
use sceno_geometry::bounds::Overlap;
use sceno_geometry::obb::Gap;
use sceno_geometry::transform::dot;
use sceno_geometry::{Aabb, Affine};
use sceno_types::{Code, Digest, Error, Limits, P3, Result, SceneKey, Work};

/// A question about objects, named by their stable ids.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Query<'a> {
    /// Where it stands in the world.
    World(&'a str),
    /// The same, seen from its parent.
    Local(&'a str),
    /// The first, seen from the second along its own axes.
    Relative(&'a str, &'a str),
    /// A box along the world's axes that contains it.
    Bounds(&'a str),
    /// From the nearest to the farthest.
    Ancestors(&'a str),
    Children(&'a str),
    /// Between the middles of two boxes.
    CentreDistance(&'a str, &'a str),
    /// The shortest way between two boxes, also when they are turned.
    ClearGap(&'a str, &'a str),
    /// How the boxes along the world's axes stand to each other, and the way from the second middle to the first.
    Relation(&'a str, &'a str),
    /// Lights with the middle of this object in their beam. Nothing in the way is looked for.
    LitBy(&'a str),
    /// Cues that change it, in the order of the score.
    Cues(&'a str),
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Aim {
    Inside,
    /// Within 1e-6 degrees of the edge of the beam, or the light has no direction.
    Undecided,
}
#[derive(Clone, Debug, PartialEq)]
pub enum Fact {
    Transform(Affine),
    Box(Aabb),
    Objects(Vec<String>),
    Metres(f64),
    /// The boxes touch as closely as the numbers can tell, or one is in the other.
    Contact {
        overlapping: bool,
    },
    Relation {
        relation: Overlap,
        offset: P3,
    },
    /// Light, state, and the angle between its axis and the object, in degrees. Lights that surely miss it are left out.
    Lights(Vec<(String, Aim, Option<f64>)>),
    /// Cue, and its tick if it is known.
    Cues(Vec<(String, Option<u64>)>),
}
#[derive(Clone, Debug, PartialEq)]
pub struct Answer {
    pub fact: Fact,
    /// The objects whose records the fact rests on, in order of their ids.
    pub witnesses: Vec<String>,
    /// Whether nothing was left out for this reader. A list can be longer in truth if this is false.
    pub complete: bool,
}

/// The same band as in `src/scene/query/facts.ts`.
const EDGE_DEGREES: f64 = 1e-6;

impl Scene {
    /// Answers every question or refuses it, each on its own. If the revision or the rights are others than those
    /// that were asked about, nothing is answered.
    pub fn ask(
        &self,
        key: &SceneKey,
        view: &Digest,
        questions: &[Query<'_>],
        limits: &Limits,
        work: &mut Work,
    ) -> Result<Vec<Result<Answer>>> {
        self.key().require(key)?;
        if self.view() != view {
            return Err(Error::new(Code::Stale, "the rights of this reader have changed"));
        }
        Limits::check("questions", questions.len(), limits.objects)?;
        let mut out = Vec::with_capacity(questions.len());
        for q in questions {
            match self.one(q, work) {
                Err(e) if matches!(e.code, Code::WorkBudget | Code::Cancelled) => return Err(e),
                r => out.push(r),
            }
        }
        Ok(out)
    }

    fn one(&self, q: &Query<'_>, work: &mut Work) -> Result<Answer> {
        work.tick()?;
        let name = |i: u32| self.objects()[i as usize].id.clone();
        let answer = |fact: Fact, by: &[u32]| {
            // Numbers are in the order of the ids.
            let mut by = by.to_vec();
            by.sort_unstable();
            by.dedup();
            Ok(Answer { fact, witnesses: by.into_iter().map(name).collect(), complete: !self.partial() })
        };
        let withheld = || Error::new(Code::Withheld, "the answer depends on something you may not see");
        let pair = |a: &str, b: &str| -> Result<(u32, u32)> { Ok((self.number(a)?, self.number(b)?)) };
        match *q {
            Query::World(id) => {
                let i = self.number(id)?;
                answer(Fact::Transform(*self.place(i)?), &[i])
            }
            Query::Local(id) => {
                let i = self.number(id)?;
                match self.parent[i as usize] {
                    NONE => answer(Fact::Transform(*self.place(i)?), &[i]),
                    WITHHELD => Err(withheld()),
                    p => answer(Fact::Transform(self.place(p)?.inverse()?.after(self.place(i)?)?), &[i, p]),
                }
            }
            Query::Relative(a, b) => {
                let (a, b) = pair(a, b)?;
                answer(Fact::Transform(self.place(b)?.inverse()?.after(self.place(a)?)?), &[a, b])
            }
            Query::Bounds(id) => {
                let i = self.number(id)?;
                answer(Fact::Box(self.extent(i)?), &[i])
            }
            Query::Ancestors(id) => {
                let mut by = vec![self.number(id)?];
                loop {
                    match self.parent[by[by.len() - 1] as usize] {
                        NONE => break,
                        WITHHELD => return Err(withheld()),
                        p => by.push(p),
                    }
                    work.tick()?;
                }
                answer(Fact::Objects(by[1..].iter().map(|i| name(*i)).collect()), &by)
            }
            Query::Children(id) => {
                let i = self.number(id)?;
                let c = self.children(i);
                work.take(c.len() as u64)?;
                answer(Fact::Objects(c.iter().map(|i| name(*i)).collect()), &[&[i], c].concat())
            }
            Query::CentreDistance(a, b) => {
                let (a, b) = pair(a, b)?;
                let d = self.offset(a, b)?;
                answer(Fact::Metres(dot(&d, &d).sqrt()), &[a, b])
            }
            Query::ClearGap(a, b) => {
                let (a, b) = pair(a, b)?;
                let fact = match self.obb(a)?.gap(&self.obb(b)?) {
                    Gap::Apart { distance, .. } => Fact::Metres(distance),
                    Gap::Touching => Fact::Contact { overlapping: false },
                    Gap::Overlapping => Fact::Contact { overlapping: true },
                };
                answer(fact, &[a, b])
            }
            Query::Relation(a, b) => {
                let (a, b) = pair(a, b)?;
                let relation = self.extent(a)?.relation(&self.extent(b)?);
                answer(Fact::Relation { relation, offset: self.offset(a, b)? }, &[a, b])
            }
            Query::LitBy(id) => {
                let i = self.number(id)?;
                let (mut lit, mut by) = (vec![], vec![i]);
                work.take(self.lights().len() as u64)?;
                for l in self.lights().iter().filter(|l| l.object != id) {
                    let j = self.number(&l.object)?;
                    by.push(j);
                    let from = self.place(j)?.origin;
                    let aim = [0, 1, 2].map(|k| l.focus[k] - from[k]);
                    let to = self.offset(i, j)?;
                    let size = (dot(&aim, &aim) * dot(&to, &to)).sqrt();
                    if size == 0.0 {
                        lit.push((l.object.clone(), Aim::Undecided, None));
                        continue;
                    }
                    let off = (dot(&aim, &to) / size).clamp(-1.0, 1.0).acos().to_degrees();
                    let past = off - l.beam_degrees / 2.0;
                    if past <= EDGE_DEGREES {
                        let state = if past < -EDGE_DEGREES { Aim::Inside } else { Aim::Undecided };
                        lit.push((l.object.clone(), state, Some(off)));
                    }
                }
                lit.sort_by(|a, b| a.0.cmp(&b.0));
                answer(Fact::Lights(lit), &by)
            }
            Query::Cues(id) => {
                let i = self.number(id)?;
                let mut found = vec![];
                for c in self.cues() {
                    work.take(1 + c.targets.len() as u64)?;
                    if c.targets.iter().any(|t| matches!(t, Link::To(x) if x == id)) {
                        let tick = match c.trigger {
                            Trigger::Time(t) => Some(t),
                            Trigger::Waits => None,
                        };
                        found.push((c.id.clone(), tick));
                    }
                }
                answer(Fact::Cues(found), &[i])
            }
        }
    }
    /// From the middle of `b` to the middle of `a`.
    fn offset(&self, a: u32, b: u32) -> Result<P3> {
        let (a, b) = (self.place(a)?.origin, self.place(b)?.origin);
        Ok([a[0] - b[0], a[1] - b[1], a[2] - b[2]])
    }
    fn extent(&self, i: u32) -> Result<Aabb> {
        self.place(i)?;
        self.bounds[i as usize]
            .ok_or_else(|| Error::new(Code::Unsupported, format!("{} has no box", self.objects()[i as usize].id)))
    }
}
