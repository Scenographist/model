//! What is different between two revisions of one scene, as one reader may see both.
//!
//! It compares records and says by how much they differ. It does not know who changed them or why, and it cannot
//! turn one revision into the other: that is the product's `SceneBatch`.
//!
//! A reader who may not see everything never learns that something was deleted. If the later view leaves something
//! out, a thing that is missing there is `Unseen`, whether it was deleted or hidden. The same holds for the earlier one.

use crate::scene::{Link, Need, Scene, Trigger};
use sceno_geometry::{Aabb, Affine, transform::rotation_xyz};
use sceno_types::{Code, Digest, Error, Limits, P3, Result, SceneKey, Work};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum What {
    Object,
    Light,
    Camera,
    Cue,
    Rule,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
    Added,
    Removed,
    /// In one of the two only, and the view of the other one leaves something out. So nothing is said about why.
    Unseen,
    Changed,
    /// Nothing that may be seen changed, but something may not be compared.
    Unknown,
}
/// One thing that is not the same in both.
#[derive(Clone, Debug, PartialEq)]
pub struct Change {
    pub what: What,
    pub id: String,
    pub how: How,
    /// The parts that differ, in the order of the record.
    pub fields: Vec<&'static str>,
    /// Parts that this reader cannot compare.
    pub unknown: Vec<&'static str>,
    /// Metres between its two places in the world, for an object. For a light, between the two points it aims at.
    pub moved: Option<f64>,
    /// Degrees of the one turn that takes the old orientation to the new one, 0 to 180.
    pub turned: Option<f64>,
    /// The box in the world, before and after.
    pub boxes: [Option<Aabb>; 2],
    /// Ticks from the old start of a cue to the new one.
    pub ticks: Option<i64>,
    /// What refers to this object in the later revision: its children, cues that change it and rules that name it.
    /// If the object is gone, these point at nothing.
    pub children: Vec<String>,
    pub cues: Vec<String>,
    pub rules: Vec<String>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Changes {
    pub list: Vec<Change>,
    /// Nothing was left out for this reader in either revision.
    pub complete: bool,
}

/// What two records have different, and what cannot be said.
#[derive(Default)]
struct Diff {
    fields: Vec<&'static str>,
    unknown: Vec<&'static str>,
}
impl Diff {
    fn see<T: PartialEq>(&mut self, name: &'static str, a: &T, b: &T) {
        if a != b {
            self.fields.push(name);
        }
    }
    fn link(&mut self, name: &'static str, a: &Link, b: &Link) {
        if *a == Link::Withheld || *b == Link::Withheld {
            self.unknown.push(name);
        } else {
            self.see(name, a, b);
        }
    }
    /// Names in any order. What may be seen is compared, and the rest is not known.
    fn links<'a>(
        &mut self,
        name: &'static str,
        a: impl Iterator<Item = &'a Link>,
        b: impl Iterator<Item = &'a Link>,
        any_order: bool,
    ) {
        let split = |links: &mut dyn Iterator<Item = &'a Link>| {
            let all: Vec<_> = links.collect();
            let hidden = all.iter().any(|l| **l == Link::Withheld);
            let mut seen: Vec<_> =
                all.iter().filter_map(|l| if let Link::To(id) = l { Some(id) } else { None }).collect();
            if any_order {
                seen.sort_unstable();
                seen.dedup();
            }
            (seen.into_iter().cloned().collect::<Vec<_>>(), hidden)
        };
        let ((a, x), (b, y)) = (split(&mut { a }), split(&mut { b }));
        if x || y {
            self.unknown.push(name);
        } else {
            self.see(name, &a, &b);
        }
    }
}

fn apart(a: &P3, b: &P3) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1]).hypot(a[2] - b[2])
}
/// The angle between two orientations, within 1e-5 degrees. It comes from the lengths of `A - B` and `A + B`: a cosine
/// alone would lose small turns. |A - B|² is 8 sin²(angle / 2), and |A + B|² is 4 + 8 cos²(angle / 2).
fn turn(a: P3, b: P3) -> Result<f64> {
    let (a, b) = (rotation_xyz(a)?, rotation_xyz(b)?);
    let square = |sign: f64| -> f64 {
        a.iter().flatten().zip(b.iter().flatten()).map(|(x, y)| (x + sign * y) * (x + sign * y)).sum()
    };
    Ok(2.0 * square(-1.0).sqrt().atan2((square(1.0) - 4.0).max(0.0).sqrt()).to_degrees())
}

/// Two sorted lists side by side.
fn both<'a, T>(a: &'a [T], b: &'a [T], id: impl Fn(&'a T) -> &'a str) -> BTreeMap<&'a str, [Option<&'a T>; 2]> {
    let mut out: BTreeMap<&str, [Option<&T>; 2]> = BTreeMap::new();
    for (k, list) in [a, b].into_iter().enumerate() {
        for x in list {
            out.entry(id(x)).or_default()[k] = Some(x);
        }
    }
    out
}

impl Scene {
    /// What `later` has different. `asked` names both revisions and the digest of both views, as the caller believes
    /// them to be; if one is another, nothing is answered.
    pub fn changes(
        &self,
        later: &Scene,
        asked: [(&SceneKey, &Digest); 2],
        limits: &Limits,
        work: &mut Work,
    ) -> Result<Changes> {
        for (scene, (key, view)) in [self, later].into_iter().zip(asked) {
            scene.key().require(key)?;
            if scene.view() != view {
                return Err(Error::new(Code::Stale, "the rights of this reader have changed"));
            }
        }
        let (a, b) = (self.key(), later.key());
        if (&a.project, &a.scene) != (&b.project, &b.scene) {
            return Err(Error::new(Code::NotFound, "the two revisions belong to different scenes"));
        }
        if a.revision > b.revision {
            return Err(Error::malformed(format!("revision {} is older than {}", b.revision, a.revision)));
        }
        if a.revision == b.revision && a.digest != b.digest {
            return Err(Error::malformed(format!("two different documents claim revision {}", a.revision)));
        }
        if self.input.space != later.input.space {
            return Err(Error::malformed("the places of the two revisions do not mean the same"));
        }

        let refers = {
            let mut cues: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
            for c in later.cues() {
                for t in &c.targets {
                    work.tick()?;
                    if let Link::To(id) = t {
                        cues.entry(id).or_default().insert(&c.id);
                    }
                }
            }
            let mut rules: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
            for r in later.rules() {
                work.tick()?;
                for l in r.need.objects() {
                    if let Link::To(id) = l {
                        rules.entry(id).or_default().insert(&r.id);
                    }
                }
            }
            let mut children: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
            for o in later.objects() {
                work.tick()?;
                if let Link::To(id) = &o.parent {
                    children.entry(id).or_default().insert(&o.id);
                }
            }
            [children, cues, rules]
        };
        let mut out = Vec::new();
        let (mut names, mut bytes) = (0usize, 0usize);
        // One thing that is there twice, once, or in a view that leaves something out.
        let mut say = |what: What, id: &str, here: [bool; 2], d: Diff, more: Change| -> Result<()> {
            let how = match here {
                [true, true] if !d.fields.is_empty() => How::Changed,
                [true, true] if !d.unknown.is_empty() => How::Unknown,
                [true, true] | [false, false] => return Ok(()),
                [true, false] if later.partial() => How::Unseen,
                [false, true] if self.partial() => How::Unseen,
                [true, false] => How::Removed,
                [false, true] => How::Added,
            };
            let [children, cues, rules] = [0, 1, 2].map(|k| -> Vec<String> {
                let of = if what == What::Object { refers[k].get(id) } else { None };
                of.map_or(vec![], |ids| ids.iter().map(|i| (*i).to_owned()).collect())
            });
            names += 1 + children.len() + cues.len() + rules.len();
            bytes +=
                id.len() + [&children, &cues, &rules].iter().flat_map(|l| l.iter()).map(String::len).sum::<usize>();
            Limits::check("results", names, limits.results)?;
            Limits::check("bytes of names", bytes, limits.bytes)?;
            out.push(Change {
                what,
                id: id.to_owned(),
                how,
                fields: d.fields,
                unknown: d.unknown,
                children,
                cues,
                rules,
                ..more
            });
            Ok(())
        };
        let plain = || Change {
            what: What::Object,
            id: String::new(),
            how: How::Changed,
            fields: vec![],
            unknown: vec![],
            moved: None,
            turned: None,
            boxes: [None, None],
            ticks: None,
            children: vec![],
            cues: vec![],
            rules: vec![],
        };

        for (id, two) in both(self.objects(), later.objects(), |o| &o.id) {
            work.tick()?;
            let number = [self.number(id).ok(), later.number(id).ok()];
            let world = |s: &Scene, i: Option<u32>| -> Option<Affine> { i.and_then(|i| s.place(i).ok().copied()) };
            let worlds = [world(self, number[0]), world(later, number[1])];
            let boxed = |s: &Scene, i: Option<u32>| i.and_then(|i| s.bounds()[i as usize]);
            let mut more = Change { boxes: [boxed(self, number[0]), boxed(later, number[1])], ..plain() };
            let mut d = Diff::default();
            if let [Some(a), Some(b)] = two {
                d.link("parent", &a.parent, &b.parent);
                d.see("kind", &a.kind, &b.kind);
                match (&a.placement, &b.placement) {
                    (Some(p), Some(q)) => {
                        d.see("position", &p.position, &q.position);
                        d.see("rotation", &p.rotation, &q.rotation);
                        d.see("scale", &p.scale, &q.scale);
                        if p.rotation != q.rotation {
                            more.turned = Some(turn(p.rotation, q.rotation)?);
                        }
                    }
                    (None, None) => {}
                    _ => d.unknown.push("place"),
                }
                d.see("size", &a.size, &b.size);
                d.link("material", &a.material, &b.material);
                d.see("visible", &a.visible, &b.visible);
                d.see("locked", &a.locked, &b.locked);
                d.see("measured", &a.measured, &b.measured);
                if let [Some(p), Some(q)] = &worlds
                    && p != q
                {
                    more.moved = Some(apart(&p.origin, &q.origin));
                    // Something above it moved, and it went along.
                    if a.placement == b.placement {
                        d.fields.push("carried");
                    }
                }
            }
            say(What::Object, id, two.map(|x| x.is_some()), d, more)?;
        }
        for (id, two) in both(self.lights(), later.lights(), |l| &l.object) {
            work.tick()?;
            let (mut d, mut more) = (Diff::default(), plain());
            if let [Some(a), Some(b)] = two {
                d.link("mounted-on", &a.mounted_on, &b.mounted_on);
                d.see("beam", &a.beam_degrees, &b.beam_degrees);
                d.see("focus", &a.focus, &b.focus);
                if a.focus != b.focus {
                    more.moved = Some(apart(&a.focus, &b.focus));
                }
            }
            say(What::Light, id, two.map(|x| x.is_some()), d, more)?;
        }
        for (id, two) in both(self.cameras(), later.cameras(), |c| &c.object) {
            work.tick()?;
            let mut d = Diff::default();
            if let [Some(a), Some(b)] = two {
                d.see("sensor", &a.sensor_mm, &b.sensor_mm);
                d.see("focal-length", &a.focal_mm, &b.focal_mm);
            }
            say(What::Camera, id, two.map(|x| x.is_some()), d, plain())?;
        }
        for (id, two) in both(self.cues(), later.cues(), |c| &c.id) {
            work.tick()?;
            let (mut d, mut more) = (Diff::default(), plain());
            if let [Some(a), Some(b)] = two {
                work.take((a.targets.len() + b.targets.len()) as u64)?;
                d.see("order", &a.order, &b.order);
                d.see("start", &a.trigger, &b.trigger);
                if let (Trigger::Time(s), Trigger::Time(t)) = (a.trigger, b.trigger)
                    && s != t
                {
                    let by = i128::from(t) - i128::from(s);
                    // Beyond this a reader in JavaScript would get another number.
                    if by.unsigned_abs() >= 1 << 53 {
                        return Err(Error::new(Code::Unsupported, format!("{id} starts {by} ticks later")));
                    }
                    more.ticks = Some(by as i64);
                }
                d.links("targets", a.targets.iter(), b.targets.iter(), true);
            }
            say(What::Cue, id, two.map(|x| x.is_some()), d, more)?;
        }
        for (id, two) in both(self.rules(), later.rules(), |r| &r.id) {
            work.tick()?;
            let mut d = Diff::default();
            if let [Some(a), Some(b)] = two {
                let wide = |n: &Need| matches!(n, Need::Width(_));
                d.see("kind", &wide(&a.need), &wide(&b.need));
                d.links("objects", a.need.objects().iter(), b.need.objects().iter(), false);
                d.see("metres", &a.metres, &b.metres);
            }
            say(What::Rule, id, two.map(|x| x.is_some()), d, plain())?;
        }
        Ok(Changes { list: out, complete: !self.partial() && !later.partial() })
    }
}
