use crate::scene::{Link, NONE, Need, Rule, Scene, Trigger, WITHHELD};
use sceno_geometry::bounds::Overlap;
use sceno_geometry::obb::Gap;
use sceno_geometry::transform::dot;
use sceno_geometry::{Aabb, Affine, Obb};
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
    /// `Touch` also stands for boxes that are apart or overlap by less than the rounding of their sides.
    Relation(&'a str, &'a str),
    /// Lights with the middle of this object in their beam. Nothing in the way is looked for.
    LitBy(&'a str),
    /// Cues that change it, in the order of the score.
    Cues(&'a str),
    /// How the box of the second stands to the frame of the camera that the first is. Nothing in the way is looked for.
    InFrame(&'a str, &'a str),
    /// Shown boxes that the straight line from the middle of the first to the middle of the second meets, nearest first.
    /// It is about boxes and one line, so it says neither that something is hidden nor that all of it is seen.
    OnLine(&'a str, &'a str),
    /// The rule of this name.
    Rule(&'a str),
    /// The rules that name this object.
    Rules(&'a str),
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kept {
    No,
    Yes,
    /// An object of the rule is not there, has no size, or may not be seen.
    Unknown,
}
#[derive(Clone, Debug, PartialEq)]
pub struct RuleState {
    pub id: String,
    pub kept: Kept,
    pub needed: f64,
    /// `None` where it is not known.
    pub actual: Option<f64>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Aim {
    Inside,
    /// Within 1e-6 degrees of the edge of the beam, or the light has no direction.
    Undecided,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Framed {
    Outside,
    /// Some of the box is outside, and some is or can be inside.
    Partly,
    Whole,
    /// Within a billionth of the edge.
    Undecided,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Crossing {
    Sure,
    /// It passes within 10 nm of the surface, or the box is no measurement, or it is sheared.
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
    /// And how far the middle is in front of the lens, along the view, in metres. Less than zero is behind it.
    Frame {
        state: Framed,
        depth: f64,
    },
    /// Object, how sure, and the metres from the first middle to where its box is entered. A box that is not in this
    /// list is surely not on the line.
    Line(Vec<(String, Crossing, f64)>),
    Rules(Vec<RuleState>),
}
#[derive(Clone, Debug, PartialEq)]
pub struct Answer {
    pub fact: Fact,
    /// The objects whose records the fact rests on, in order of their ids.
    pub witnesses: Vec<String>,
    /// Whether nothing was left out for this reader. A list can be longer in truth if this is false.
    pub complete: bool,
}

/// Counts what the answers hold before it is copied, so that a small batch cannot fill the memory.
struct Room {
    names: usize,
    bytes: usize,
    limits: Limits,
}
impl Room {
    fn add(&mut self, names: usize, bytes: usize) -> Result<()> {
        self.names = self.names.saturating_add(names);
        self.bytes = self.bytes.saturating_add(bytes);
        Limits::check("names in the answers", self.names, self.limits.results)?;
        Limits::check("bytes in the answers", self.bytes, self.limits.bytes)
    }
    fn take(&mut self, s: &Scene, ids: &[u32]) -> Result<()> {
        self.add(ids.len(), ids.iter().map(|i| s.objects()[*i as usize].id.len()).sum())
    }
}

/// The same band as in `src/scene/query/facts.ts`.
const EDGE_DEGREES: f64 = 1e-6;
/// The same as in `src/scene/query/facts.ts`: metres across the edge of a frame, or its slope.
const EDGE: f64 = 1e-9;
/// Far more than what is lost to rounding within 10 km.
pub(crate) const LINE: f64 = 1e-8;
/// The same as in the product's `shared/authoring-constraints.ts`: this much less still counts as kept.
const SPARE: f64 = 1e-7;

fn cross(u: &P3, v: &P3) -> P3 {
    [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
}
/// The coordinates of `p` along the axes of `b`, from its middle.
pub(crate) fn inside(b: &Obb, p: &P3) -> P3 {
    let d = [p[0] - b.centre[0], p[1] - b.centre[1], p[2] - b.centre[2]];
    [0, 1, 2].map(|k| (0..3).map(|r| b.rotation[r][k] * d[r]).sum())
}
/// A pinhole that looks along its own −Z with +Y up. `half` is half the width and height of its frame at one metre.
/// The definition is that of the scene query in TypeScript.
fn framed(camera: &Obb, half: [f64; 2], b: &Obb) -> (Framed, f64) {
    let corners = b.corners().map(|p| inside(camera, &p));
    let depth = -inside(camera, &b.centre)[2];
    // How far a corner is past the edge, as a slope.
    let past = corners
        .map(|[x, y, z]| if z >= -EDGE { f64::INFINITY } else { (x.abs() / -z - half[0]).max(y.abs() / -z - half[1]) });
    let outside = past.iter().any(|x| *x > EDGE);
    if !outside {
        return (if past.iter().any(|x| x.abs() <= EDGE) { Framed::Undecided } else { Framed::Whole }, depth);
    }
    if corners.iter().all(|c| c[2] >= 0.0) {
        return (Framed::Outside, depth);
    }
    // A large box can cross the frame with every corner outside. The frame is a cone of four rays from the lens. The two
    // are apart if a plane between them exists, and then one stands square to a side of either or to an edge of each.
    let [w, h] = half;
    let rays = [[w, h, -1.0], [-w, h, -1.0], [-w, -h, -1.0], [w, -h, -1.0]];
    let axes = [0, 1, 2].map(|k| {
        let a = [b.rotation[0][k], b.rotation[1][k], b.rotation[2][k]];
        [0, 1, 2].map(|j| (0..3).map(|r| camera.rotation[r][j] * a[r]).sum::<f64>())
    });
    let planes = (0..4)
        .map(|i| cross(&rays[i], &rays[(i + 1) % 4]))
        .chain(axes)
        .chain(axes.iter().flat_map(|a| rays.iter().map(|r| cross(a, r))));
    let mut apart = f64::NEG_INFINITY;
    for n in planes {
        let l = dot(&n, &n).sqrt();
        if l < 1e-12 {
            continue;
        }
        for n in [n.map(|x| x / l), n.map(|x| -x / l)] {
            if rays.iter().all(|r| dot(&n, r) <= 1e-12) {
                apart = apart.max(corners.iter().map(|c| dot(&n, c)).fold(f64::INFINITY, f64::min));
            }
        }
    }
    let state = if apart > EDGE {
        Framed::Outside
    } else if apart >= -EDGE {
        Framed::Undecided
    } else {
        Framed::Partly
    };
    (state, depth)
}
/// Whether the line from `from` along `way` meets the box, and after how many metres.
pub(crate) fn crossing(from: &P3, way: &P3, b: &Obb) -> Option<(Crossing, f64)> {
    let length = dot(way, way).sqrt();
    let (start, axes) = (inside(b, from), [0, 1, 2].map(|k| (0..3).map(|r| b.rotation[r][k] * way[r]).sum::<f64>()));
    let middle = [0, 1, 2].map(|k| start[k] + axes[k] / 2.0);
    // How far apart the shadows of both are on a line that is square to a side of the box, or to the way and an edge.
    let mut apart = (0..3).map(|k| middle[k].abs() - b.half[k] - axes[k].abs() / 2.0).fold(f64::NEG_INFINITY, f64::max);
    for (i, j) in [(1, 2), (2, 0), (0, 1)] {
        let l = axes[i].hypot(axes[j]);
        // A shorter one has no direction of its own, and then the line is as good as along the third axis.
        if l > LINE {
            let off = (middle[i] * axes[j] - middle[j] * axes[i]).abs();
            apart = apart.max((off - b.half[i] * axes[j].abs() - b.half[j] * axes[i].abs()) / l);
        }
    }
    if apart > LINE {
        return None;
    }
    let enter = (0..3)
        .filter(|k| axes[*k].abs() > LINE)
        .fold(0.0f64, |t, k| t.max((-b.half[k] * axes[k].signum() - start[k]) / axes[k]));
    Some((if apart < -LINE { Crossing::Sure } else { Crossing::Undecided }, enter.min(1.0) * length))
}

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
        let mut room = Room { names: 0, bytes: 0, limits: *limits };
        for q in questions {
            match self.one(q, &mut room, work) {
                Err(e) if matches!(e.code, Code::WorkBudget | Code::Cancelled | Code::LimitExceeded) => return Err(e),
                r => {
                    if let Err(e) = &r {
                        room.add(1, e.detail.len())?;
                    }
                    out.push(r);
                }
            }
        }
        Ok(out)
    }

    fn one(&self, q: &Query<'_>, room: &mut Room, work: &mut Work) -> Result<Answer> {
        work.tick()?;
        let name = |i: u32| self.objects()[i as usize].id.clone();
        let answer = |fact: Fact, by: &[u32], room: &mut Room| {
            // Numbers are in the order of the ids.
            let mut by = by.to_vec();
            by.sort_unstable();
            by.dedup();
            room.take(self, &by)?;
            Ok(Answer { fact, witnesses: by.into_iter().map(name).collect(), complete: !self.partial() })
        };
        let withheld = || Error::new(Code::Withheld, "the answer depends on something you may not see");
        let pair = |a: &str, b: &str| -> Result<(u32, u32)> { Ok((self.number(a)?, self.number(b)?)) };
        match *q {
            Query::World(id) => {
                let i = self.number(id)?;
                answer(Fact::Transform(*self.place(i)?), &[i], room)
            }
            Query::Local(id) => {
                let i = self.number(id)?;
                match self.parent[i as usize] {
                    NONE => answer(Fact::Transform(*self.place(i)?), &[i], room),
                    WITHHELD => Err(withheld()),
                    p => answer(Fact::Transform(self.place(p)?.inverse()?.after(self.place(i)?)?), &[i, p], room),
                }
            }
            Query::Relative(a, b) => {
                let (a, b) = pair(a, b)?;
                answer(Fact::Transform(self.place(b)?.inverse()?.after(self.place(a)?)?), &[a, b], room)
            }
            Query::Bounds(id) => {
                let i = self.number(id)?;
                answer(Fact::Box(self.extent(i)?), &[i], room)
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
                room.take(self, &by)?;
                answer(Fact::Objects(by[1..].iter().map(|i| name(*i)).collect()), &by, room)
            }
            Query::Children(id) => {
                let i = self.number(id)?;
                let c = self.children(i);
                work.take(c.len() as u64)?;
                room.take(self, c)?;
                answer(Fact::Objects(c.iter().map(|i| name(*i)).collect()), &[&[i], c].concat(), room)
            }
            Query::CentreDistance(a, b) => {
                let (a, b) = pair(a, b)?;
                let d = self.offset(a, b)?;
                answer(Fact::Metres(dot(&d, &d).sqrt()), &[a, b], room)
            }
            Query::ClearGap(a, b) => {
                let (a, b) = pair(a, b)?;
                let fact = match self.obb(a)?.gap(&self.obb(b)?) {
                    Gap::Apart { distance, .. } => Fact::Metres(distance),
                    Gap::Touching => Fact::Contact { overlapping: false },
                    Gap::Overlapping => Fact::Contact { overlapping: true },
                };
                answer(fact, &[a, b], room)
            }
            Query::Relation(a, b) => {
                let (a, b) = pair(a, b)?;
                let relation = self.relation(a, b)?;
                answer(Fact::Relation { relation, offset: self.offset(a, b)? }, &[a, b], room)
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
                        room.add(1, l.object.len())?;
                        lit.push((l.object.clone(), Aim::Undecided, None));
                        continue;
                    }
                    let off = (dot(&aim, &to) / size).clamp(-1.0, 1.0).acos().to_degrees();
                    let past = off - l.beam_degrees / 2.0;
                    if past <= EDGE_DEGREES {
                        room.add(1, l.object.len())?;
                        let state = if past < -EDGE_DEGREES { Aim::Inside } else { Aim::Undecided };
                        lit.push((l.object.clone(), state, Some(off)));
                    }
                }
                lit.sort_by(|a, b| a.0.cmp(&b.0));
                answer(Fact::Lights(lit), &by, room)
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
                        room.add(1, c.id.len())?;
                        found.push((c.id.clone(), tick));
                    }
                }
                answer(Fact::Cues(found), &[i], room)
            }
            Query::InFrame(camera, id) => {
                let (c, i) = pair(camera, id)?;
                let Some(lens) = self.cameras().iter().find(|x| x.object == camera) else {
                    return Err(if self.partial() {
                        withheld()
                    } else {
                        Error::new(Code::Unsupported, format!("{camera} is no camera with a frame"))
                    });
                };
                let half = lens.sensor_mm.map(|x| x / (2.0 * lens.focal_mm));
                let (state, depth) = framed(&self.obb(c)?, half, &self.obb(i)?);
                answer(Fact::Frame { state, depth }, &[c, i], room)
            }
            Query::OnLine(a, b) => {
                let (a, b) = pair(a, b)?;
                let (from, way) = (self.place(a)?.origin, self.offset(b, a)?);
                work.take(self.objects().len() as u64)?;
                let to = [0, 1, 2].map(|k| from[k] + way[k]);
                let reach = Aabb::of([&from, &to]).grow(LINE);
                let mut found = vec![];
                for (i, (o, bounds)) in self.objects().iter().zip(self.bounds()).enumerate() {
                    let i = i as u32;
                    if i == a || i == b || !o.visible || !bounds.is_some_and(|x| x.meets(&reach)) {
                        continue;
                    }
                    work.tick()?;
                    let hit = match self.obb(i) {
                        Ok(x) => crossing(&from, &way, &x),
                        // Sheared: only the box around it is known.
                        Err(_) => Some((Crossing::Undecided, 0.0)),
                    };
                    if let Some((sure, at)) = hit {
                        found.push((i, if o.measured { sure } else { Crossing::Undecided }, at));
                    }
                }
                found.sort_by(|x, y| x.2.total_cmp(&y.2).then(x.0.cmp(&y.0)));
                let by: Vec<u32> = found.iter().map(|x| x.0).chain([a, b]).collect();
                room.take(self, &by)?;
                answer(Fact::Line(found.into_iter().map(|(i, s, at)| (name(i), s, at)).collect()), &by, room)
            }
            Query::Rule(id) => {
                let at = self.rules().binary_search_by(|r| r.id.as_str().cmp(id));
                let at = at.map_err(|_| Error::new(Code::NotFound, "there is no such rule that you may see"))?;
                let (state, by) = self.state(&self.rules()[at]);
                room.add(1, id.len())?;
                answer(Fact::Rules(vec![state]), &by, room)
            }
            Query::Rules(id) => {
                let mut by = vec![self.number(id)?];
                let mut found = vec![];
                work.take(self.rules().len() as u64)?;
                for r in self.rules() {
                    if r.need.objects().iter().any(|l| matches!(l, Link::To(x) if x == id)) {
                        room.add(1, r.id.len())?;
                        let (state, of) = self.state(r);
                        found.push(state);
                        by.extend(of);
                    }
                }
                answer(Fact::Rules(found), &by, room)
            }
        }
    }
    /// The rule as it stands, and the objects that it rests on.
    fn state(&self, r: &Rule) -> (RuleState, Vec<u32>) {
        let number = |l: &Link| match l {
            Link::To(id) => self.number(id).ok(),
            _ => None,
        };
        let by: Vec<u32> = r.need.objects().iter().filter_map(number).collect();
        let actual = match (&r.need, &by[..]) {
            (Need::CentreDistance(_), &[a, b]) => self.offset(a, b).ok().map(|d| dot(&d, &d).sqrt()),
            (Need::Width(_), &[i]) => self.place(i).ok().and_then(|w| {
                let side = self.objects()[i as usize].size?[0];
                let along = [0, 1, 2].map(|k| w.linear[k][0]);
                // Turning changes no width. Without a scale the number stays as it was written.
                let scale = dot(&along, &along).sqrt();
                Some(if (scale - 1.0).abs() < 1e-12 { side } else { side * scale })
            }),
            _ => None,
        };
        let kept = match actual {
            None => Kept::Unknown,
            Some(x) if x + SPARE < r.metres => Kept::No,
            Some(_) => Kept::Yes,
        };
        (RuleState { id: r.id.clone(), kept, needed: r.metres, actual }, by)
    }
    /// Boxes are kept slightly too large. As seen from them, two that touch would overlap.
    fn relation(&self, a: u32, b: u32) -> Result<Overlap> {
        let (x, y, s, t) = (self.extent(a)?, self.extent(b)?, self.slack(a), self.slack(b));
        // How deep they are in each other along each axis, and how much of it can come from rounding.
        let deep = [0, 1, 2].map(|k| (x.max[k].min(y.max[k]) - x.min[k].max(y.min[k]), 2.0 * (s[k] + t[k])));
        if deep.iter().any(|(d, s)| *d < -s) {
            return Ok(Overlap::Disjoint);
        }
        Ok(if deep.iter().all(|(d, s)| d > s) { Overlap::Overlap } else { Overlap::Touch })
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
