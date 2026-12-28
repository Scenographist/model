use sceno_geometry::{Aabb, Affine, Obb, Placement, transform::rotation_xyz};
use sceno_types::{Code, Digest, Error, Limits, P3, Result, SceneKey, Work, check_point, reserve};
use std::collections::BTreeSet;

/// A reference to another record.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Link {
    None,
    To(String),
    /// There is one, and this reader may not know which.
    Withheld,
}
/// What a stored placement is relative to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Space {
    /// World metres, as in the product: a parent groups its children and does not move them.
    World,
    /// The parent, as in glTF.
    Parent,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Object {
    pub id: String,
    pub parent: Link,
    pub kind: String,
    /// The middle of its box, and how it is turned. `None` if this reader may not know.
    pub placement: Option<Placement>,
    /// Width, height and depth in metres along its own axes, before the scale. `None` for a group.
    pub size: Option<P3>,
    pub material: Link,
    pub visible: bool,
    pub locked: bool,
    /// Whether the box is a measurement, or only for show.
    pub measured: bool,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Light {
    pub object: String,
    pub mounted_on: Link,
    /// The full angle of the cone.
    pub beam_degrees: f64,
    /// The world point it is aimed at.
    pub focus: P3,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Camera {
    pub object: String,
    pub sensor_mm: [f64; 2],
    pub focal_mm: f64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Trigger {
    /// At this tick of the score.
    Time(u64),
    /// Waits for a person. It is not known when.
    Waits,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cue {
    pub id: String,
    pub order: u32,
    pub trigger: Trigger,
    /// What its tracks change.
    pub targets: Vec<Link>,
}
/// What somebody wrote down as a requirement of the scene. It is a record of the scene, and no rule of a code or a norm.
#[derive(Clone, Debug, PartialEq)]
pub enum Need {
    /// At least this far between the middles of two boxes.
    CentreDistance([Link; 2]),
    /// At least this wide, along its own x axis.
    Width(Link),
}
impl Need {
    pub(crate) fn objects(&self) -> &[Link] {
        match self {
            Need::CentreDistance(both) => both,
            Need::Width(one) => std::slice::from_ref(one),
        }
    }
}
#[derive(Clone, Debug, PartialEq)]
pub struct Rule {
    pub id: String,
    pub need: Need,
    pub metres: f64,
}
#[derive(Clone, Debug, PartialEq)]
pub struct SceneInput {
    pub key: SceneKey,
    /// Digest of what this reader may see. Another reader, or the same one after a change of rights, has another one.
    pub view: Digest,
    /// Something was left out for this reader.
    pub partial: bool,
    pub space: Space,
    pub objects: Vec<Object>,
    pub lights: Vec<Light>,
    pub cameras: Vec<Camera>,
    pub cues: Vec<Cue>,
    pub rules: Vec<Rule>,
}

pub(crate) const NONE: u32 = u32::MAX;
pub(crate) const WITHHELD: u32 = u32::MAX - 1;
const HIDDEN: Affine = Affine { linear: [[f64::NAN; 3]; 3], origin: [f64::NAN; 3] };
const MAX_ID: usize = 1024;

/// Objects are numbered in the order of their ids, compared byte by byte. The number holds for one scene only.
#[derive(Clone, Debug)]
pub struct Scene {
    pub(crate) input: SceneInput,
    /// Not a number where the place is withheld, so that a mistake cannot pass for a place.
    pub(crate) world: Vec<Affine>,
    pub(crate) bounds: Vec<Option<Aabb>>,
    /// An object number, `NONE` or `WITHHELD`.
    pub(crate) parent: Vec<u32>,
    child_start: Vec<u32>,
    child: Vec<u32>,
}

fn id_ok(id: &str) -> Result<()> {
    if id.is_empty() || id.len() > MAX_ID {
        return Err(Error::malformed(format!("an id has 1 to {MAX_ID} bytes, this has {}", id.len())));
    }
    Ok(())
}
fn once<'a>(ids: impl Iterator<Item = &'a str>, what: &str) -> Result<()> {
    let mut seen = BTreeSet::new();
    for id in ids {
        id_ok(id)?;
        if !seen.insert(id) {
            return Err(Error::malformed(format!("two {what} are called {id}")));
        }
    }
    Ok(())
}
fn positive(x: f64, what: &str, id: &str) -> Result<()> {
    if !(x.is_finite() && x > 0.0) {
        return Err(Error::malformed(format!("the {what} of {id} is {x}")));
    }
    Ok(())
}

impl sceno_types::Keyed for Scene {
    fn key(&self) -> &SceneKey {
        &self.input.key
    }
    fn view(&self) -> &Digest {
        &self.input.view
    }
    fn items(&self) -> usize {
        self.len()
    }
}
/// A box of this size around 0.
fn around(size: &P3) -> Aabb {
    Aabb { min: size.map(|x| -x / 2.0), max: size.map(|x| x / 2.0) }
}
fn long(l: &Link) -> usize {
    if let Link::To(s) = l { s.capacity() } else { 0 }
}
impl Scene {
    /// Memory that it keeps, without what the system adds to each piece.
    pub fn bytes(&self) -> usize {
        let i = &self.input;
        let objects: usize = i
            .objects
            .iter()
            .map(|o| size_of::<Object>() + o.id.capacity() + o.kind.capacity() + long(&o.parent) + long(&o.material))
            .sum();
        let lights: usize =
            i.lights.iter().map(|l| size_of::<Light>() + l.object.capacity() + long(&l.mounted_on)).sum();
        let cameras: usize = i.cameras.iter().map(|c| size_of::<Camera>() + c.object.capacity()).sum();
        let links = |all: &[Link]| all.iter().map(|l| size_of::<Link>() + long(l)).sum::<usize>();
        let cues: usize = i.cues.iter().map(|c| size_of::<Cue>() + c.id.capacity() + links(&c.targets)).sum();
        let rules: usize = i.rules.iter().map(|r| size_of::<Rule>() + r.id.capacity() + links(r.need.objects())).sum();
        let numbers = (self.parent.capacity() + self.child_start.capacity() + self.child.capacity()) * size_of::<u32>();
        size_of::<Scene>()
            + objects
            + lights
            + cameras
            + cues
            + rules
            + numbers
            + self.world.capacity() * size_of::<Affine>()
            + self.bounds.capacity() * size_of::<Option<Aabb>>()
    }
    pub fn build(mut input: SceneInput, limits: &Limits, work: &mut Work) -> Result<Scene> {
        let n = input.objects.len();
        let targets: usize = input.cues.iter().map(|c| c.targets.len()).sum();
        for (what, count) in [
            ("objects", n),
            ("lights", input.lights.len()),
            ("cameras", input.cameras.len()),
            ("cues", input.cues.len()),
            ("cue targets", targets),
            ("rules", input.rules.len()),
        ] {
            Limits::check(what, count, limits.objects)?;
        }
        work.take((n + targets) as u64)?;
        input.objects.sort_by(|a, b| a.id.cmp(&b.id));
        once(input.objects.iter().map(|o| o.id.as_str()), "objects")?;
        once(input.cues.iter().map(|c| c.id.as_str()), "cues")?;
        once(input.lights.iter().map(|l| l.object.as_str()), "lights")?;
        once(input.cameras.iter().map(|c| c.object.as_str()), "cameras")?;
        input.rules.sort_by(|a, b| a.id.cmp(&b.id));
        once(input.rules.iter().map(|r| r.id.as_str()), "rules")?;
        input.partial |=
            input.objects.iter().any(|o| o.placement.is_none() || [&o.parent, &o.material].contains(&&Link::Withheld))
                || input.lights.iter().any(|l| l.mounted_on == Link::Withheld)
                || input.cues.iter().any(|c| c.targets.contains(&Link::Withheld))
                || input.rules.iter().any(|r| r.need.objects().contains(&Link::Withheld));
        input.cues.sort_by(|a, b| (a.order, &a.id).cmp(&(b.order, &b.id)));

        let find = |id: &str| input.objects.binary_search_by(|o| o.id.as_str().cmp(id)).ok();
        let refer = |link: &Link, from: &str, what: &str| match link {
            Link::None => Ok(NONE),
            Link::Withheld => Ok(WITHHELD),
            Link::To(id) => find(id)
                .map(|i| i as u32)
                .ok_or_else(|| Error::malformed(format!("the {what} of {from} is {id}, which is not there"))),
        };
        let mut parent = reserve(n, "objects")?;
        for o in &input.objects {
            if let Some(p) = &o.placement {
                check_point(&p.position, 0)?;
            }
            if let Some(size) = o.size {
                check_point(&size, 0)?;
                if size.iter().any(|x| *x < 0.0) {
                    return Err(Error::malformed(format!("{} has a negative size", o.id)));
                }
            }
            parent.push(refer(&o.parent, &o.id, "parent")?);
        }
        for l in &input.lights {
            find(&l.object)
                .ok_or_else(|| Error::malformed(format!("there is no object for the light {}", l.object)))?;
            refer(&l.mounted_on, &l.object, "mount")?;
            check_point(&l.focus, 0)?;
            positive(l.beam_degrees, "beam", &l.object)?;
            if l.beam_degrees >= 360.0 {
                return Err(Error::malformed(format!("the beam of {} is {} degrees", l.object, l.beam_degrees)));
            }
        }
        for c in &input.cameras {
            find(&c.object)
                .ok_or_else(|| Error::malformed(format!("there is no object for the camera {}", c.object)))?;
            for x in [c.sensor_mm[0], c.sensor_mm[1], c.focal_mm] {
                positive(x, "optics", &c.object)?;
            }
        }
        for c in &input.cues {
            for t in &c.targets {
                if let Link::To(id) = t {
                    id_ok(id)?;
                }
            }
        }
        // A rule may name an object that was removed since. Then it cannot be checked, and that is an answer.
        for r in &input.rules {
            positive(r.metres, "length", &r.id)?;
            for l in r.need.objects() {
                match l {
                    Link::To(id) => id_ok(id)?,
                    Link::None => return Err(Error::malformed(format!("the rule {} names no object", r.id))),
                    Link::Withheld => {}
                }
            }
            if let Need::CentreDistance([Link::To(a), Link::To(b)]) = &r.need
                && a == b
            {
                return Err(Error::malformed(format!("the rule {} names {a} twice", r.id)));
            }
        }

        // Children of each object, in order of their ids.
        let mut start = reserve(n + 1, "children")?;
        start.resize(n + 1, 0u32);
        for p in parent.iter().filter(|p| **p < WITHHELD) {
            start[*p as usize + 1] += 1;
        }
        for i in 1..=n {
            start[i] += start[i - 1];
        }
        let mut child = reserve(start[n] as usize, "children")?;
        child.resize(start[n] as usize, 0u32);
        let mut at = start.clone();
        for (i, p) in parent.iter().enumerate().filter(|(_, p)| **p < WITHHELD) {
            child[at[*p as usize] as usize] = i as u32;
            at[*p as usize] += 1;
        }

        // From the top down, without recursion. What is never reached hangs in a loop.
        let mut world = reserve(n, "transforms")?;
        world.resize(n, HIDDEN);
        let mut order: Vec<u32> = reserve(n, "objects")?;
        order.extend((0..n as u32).filter(|i| parent[*i as usize] >= WITHHELD));
        let mut done = 0;
        while let Some(i) = order.get(done).copied() {
            work.tick()?;
            let (o, up) = (&input.objects[i as usize], parent[i as usize]);
            let own = match &o.placement {
                None => None,
                Some(p) => Some(p.affine().map_err(|e| Error::new(e.code, format!("{}: {}", o.id, e.detail)))?),
            };
            let place = match (input.space, up, own) {
                // Relative to something withheld, or withheld itself.
                (_, _, None) | (Space::Parent, WITHHELD, _) => None,
                (Space::Parent, NONE, own) | (Space::World, _, own) => own,
                (Space::Parent, p, Some(own)) => match &world[p as usize] {
                    w if w.origin[0].is_nan() => None,
                    w => Some(w.after(&own)?),
                },
            };
            if let Some(w) = place {
                check_point(&w.origin, 0)?;
                world[i as usize] = w;
            } else {
                input.partial = true;
            }
            order.extend(&child[start[i as usize] as usize..start[i as usize + 1] as usize]);
            done += 1;
        }
        if done < n {
            let mut reached = vec![false; n];
            order.iter().for_each(|i| reached[*i as usize] = true);
            let first = reached.iter().position(|r| !r).unwrap_or(0);
            return Err(Error::malformed(format!(
                "{} is above itself, or below something that is",
                input.objects[first].id
            )));
        }
        let bounds = input
            .objects
            .iter()
            .zip(&world)
            .map(|(o, w)| o.size.filter(|_| !w.origin[0].is_nan()).map(|s| w.bounds(&around(&s))));
        let bounds = bounds.collect();
        Ok(Scene { world, bounds, parent, child_start: start, child, input })
    }
    /// By how much each side of the box in [`Self::bounds`] may lie outside the true one.
    pub(crate) fn slack(&self, i: u32) -> P3 {
        self.input.objects[i as usize].size.map_or([0.0; 3], |s| self.world[i as usize].slack(&around(&s)))
    }
    pub fn key(&self) -> &SceneKey {
        &self.input.key
    }
    pub fn view(&self) -> &Digest {
        &self.input.view
    }
    /// Something was left out for this reader, so "none" means "none that you may see".
    pub fn partial(&self) -> bool {
        self.input.partial
    }
    pub fn len(&self) -> usize {
        self.input.objects.len()
    }
    pub fn is_empty(&self) -> bool {
        self.input.objects.is_empty()
    }
    /// All objects by number.
    pub fn objects(&self) -> &[Object] {
        &self.input.objects
    }
    pub fn lights(&self) -> &[Light] {
        &self.input.lights
    }
    pub fn cameras(&self) -> &[Camera] {
        &self.input.cameras
    }
    pub fn cues(&self) -> &[Cue] {
        &self.input.cues
    }
    /// By id.
    pub fn rules(&self) -> &[Rule] {
        &self.input.rules
    }
    /// World transforms by number, in one piece of memory. All numbers of one that is withheld are NaN.
    pub fn worlds(&self) -> &[Affine] {
        &self.world
    }
    /// World boxes by number. They contain the object and can be slightly larger. `None` for a group, and
    /// for one whose place is withheld.
    pub fn bounds(&self) -> &[Option<Aabb>] {
        &self.bounds
    }
    pub fn children(&self, i: u32) -> &[u32] {
        &self.child[self.child_start[i as usize] as usize..self.child_start[i as usize + 1] as usize]
    }
    /// The number of an object, or `NOT_FOUND` for one that is not there or may not be seen.
    pub fn number(&self, id: &str) -> Result<u32> {
        self.input
            .objects
            .binary_search_by(|o| o.id.as_str().cmp(id))
            .map(|i| i as u32)
            .map_err(|_| Error::new(Code::NotFound, "there is no such object that you may see"))
    }
    /// Where an object stands, or `WITHHELD`.
    pub fn place(&self, i: u32) -> Result<&Affine> {
        let w = &self.world[i as usize];
        if w.origin[0].is_nan() {
            return Err(Error::new(Code::Withheld, "the answer depends on something you may not see"));
        }
        Ok(w)
    }
    /// The turned box of an object, if its world transform is a turn with a scale along its own axes.
    pub fn obb(&self, i: u32) -> Result<Obb> {
        let (o, w) = (&self.input.objects[i as usize], self.place(i)?);
        let size = o.size.ok_or_else(|| Error::new(Code::Unsupported, format!("{} has no box", o.id)))?;
        let half = |scale: P3| [0, 1, 2].map(|k| size[k] * scale[k].abs() / 2.0);
        let own = self.input.space == Space::World || self.parent[i as usize] == NONE;
        if let Some(p) = o.placement.as_ref().filter(|_| own) {
            // Straight from the stored turn, without a detour through a product.
            return Ok(Obb { centre: w.origin, half: half(p.scale), rotation: rotation_xyz(p.rotation)? });
        }
        let column = |k: usize| [w.linear[0][k], w.linear[1][k], w.linear[2][k]];
        let dot = |a: P3, b: P3| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        let c = [0, 1, 2].map(column);
        let l = c.map(|c| dot(c, c).sqrt());
        if [(0, 1), (0, 2), (1, 2)].iter().any(|(i, j)| dot(c[*i], c[*j]).abs() > 1e-9 * l[*i] * l[*j]) {
            return Err(Error::new(Code::Unsupported, format!("{} is sheared, so it is no box any more", o.id)));
        }
        Ok(Obb {
            centre: w.origin,
            half: half(l),
            rotation: [0, 1, 2].map(|r| [0, 1, 2].map(|k| w.linear[r][k] / l[k])),
        })
    }
}
