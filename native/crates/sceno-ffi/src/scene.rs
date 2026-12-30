//! Scenes and questions as columns of numbers. Texts are named by their place in one list.

use crate::frame::{Frame, Section, f64s, rows, u32_section, u32s};
use crate::layout::{At, parse};
use sceno_geometry::bounds::Overlap;
use sceno_geometry::{Affine, Placement};
use sceno_scene::*;
use sceno_types::*;
use serde_json::{Value, json};
use std::cell::Cell;

/// Section numbers of a request. See docs/native/interface.md.
const TEXT: u32 = 10;
const TEXT_ENDS: u32 = 11;
const NAMES: u32 = 12;
const HEAD: u32 = 13;
const OBJECT_LINKS: u32 = 14;
const OBJECT_NUMBERS: u32 = 15;
const LIGHT_LINKS: u32 = 16;
const LIGHT_NUMBERS: u32 = 17;
const CAMERA_LINKS: u32 = 18;
const CAMERA_NUMBERS: u32 = 19;
const CUE_LINKS: u32 = 20;
const CUE_TICKS: u32 = 21;
const CUE_TARGETS: u32 = 22;
const QUESTIONS: u32 = 23;
/// Both can be missing: then no rules were sent.
const RULE_LINKS: u32 = 24;
const RULE_NUMBERS: u32 = 25;
/// Statements about light, and lines, as JSON text.
const SIGHT: u32 = 26;

const NONE: u32 = u32::MAX;
const WITHHELD: u32 = u32::MAX - 1;

fn same(a: usize, b: usize, what: &str) -> Result<()> {
    if a != b {
        return Err(Error::malformed(format!("{what}: {a} rows of names and {b} rows of numbers")));
    }
    Ok(())
}

struct Texts<'a> {
    all: &'a str,
    ends: Vec<u32>,
    /// Bytes that may still be copied. One long text can have many names that refer to it.
    left: Cell<usize>,
}
impl<'a> Texts<'a> {
    fn read(f: &'a Frame, limits: &Limits) -> Result<Texts<'a>> {
        let t = Texts {
            all: f.section(TEXT)?.as_text()?,
            ends: u32s(f.section(TEXT_ENDS)?)?,
            left: Cell::new(limits.bytes),
        };
        Limits::check("texts", t.ends.len(), limits.objects.saturating_mul(4))?;
        let sorted = t.ends.windows(2).all(|w| w[0] <= w[1]);
        if !sorted
            || t.ends.last().is_some_and(|e| *e as usize != t.all.len())
            || t.ends.iter().any(|e| !t.all.is_char_boundary(*e as usize))
        {
            return Err(Error::malformed("the ends of the texts do not fit the text"));
        }
        Ok(t)
    }
    fn get(&self, i: u32) -> Result<&'a str> {
        let at = i as usize;
        let end = *self.ends.get(at).ok_or_else(|| Error::malformed(format!("there is no text {i}")))? as usize;
        let start = if at == 0 { 0 } else { self.ends[at - 1] as usize };
        Ok(&self.all[start..end])
    }
    fn own(&self, i: u32) -> Result<String> {
        let t = self.get(i)?;
        let left = self.left.get().checked_sub(t.len());
        self.left.set(left.ok_or_else(|| Error::new(Code::LimitExceeded, "the names have too many bytes together"))?);
        Ok(t.to_owned())
    }
    fn link(&self, i: u32) -> Result<Link> {
        Ok(match i {
            NONE => Link::None,
            WITHHELD => Link::Withheld,
            i => Link::To(self.own(i)?),
        })
    }
}

fn read(f: &Frame, t: &Texts<'_>, limits: &Limits) -> Result<(SceneInput, SceneKey, Digest)> {
    let names = u32s(f.section(NAMES)?)?;
    let head = f.section(HEAD)?.as_u64s()?;
    let (&[project, scene, digest, view, p2, s2, d2, v2], &[revision, asked, partial, space]) = (&names[..], &head[..])
    else {
        return Err(Error::malformed("the head of a scene has 8 names and 4 numbers"));
    };
    let key = |p: u32, s: u32, revision: u64, d: u32| -> Result<SceneKey> {
        Ok(SceneKey { project: t.own(p)?, scene: t.own(s)?, revision, digest: Digest::parse(t.get(d)?)? })
    };
    let (key, wanted) = (key(project, scene, revision, digest)?, key(p2, s2, asked, d2)?);

    let (links, numbers) = (u32s(f.section(OBJECT_LINKS)?)?, f64s(f.section(OBJECT_NUMBERS)?)?);
    let (links, numbers) = (rows::<_, 5>(&links, OBJECT_LINKS)?, rows::<_, 12>(&numbers, OBJECT_NUMBERS)?);
    same(links.len(), numbers.len(), "objects")?;
    Limits::check("objects", links.len(), limits.objects)?;
    let mut objects = reserve(links.len(), "objects")?;
    for (&[id, kind, parent, material, flags], n) in links.iter().zip(numbers) {
        if flags > 31 {
            return Err(Error::malformed(format!("an object has the flags {flags}")));
        }
        let three = |k: usize| [n[k], n[k + 1], n[k + 2]];
        objects.push(Object {
            id: t.own(id)?,
            kind: t.own(kind)?,
            parent: t.link(parent)?,
            material: t.link(material)?,
            visible: flags & 1 != 0,
            locked: flags & 2 != 0,
            measured: flags & 4 != 0,
            placement: (flags & 8 != 0).then(|| Placement { position: three(0), rotation: three(3), scale: three(6) }),
            size: (flags & 16 != 0).then(|| three(9)),
        });
    }

    let (links, numbers) = (u32s(f.section(LIGHT_LINKS)?)?, f64s(f.section(LIGHT_NUMBERS)?)?);
    let (links, numbers) = (rows::<_, 2>(&links, LIGHT_LINKS)?, rows::<_, 4>(&numbers, LIGHT_NUMBERS)?);
    same(links.len(), numbers.len(), "lights")?;
    let lights = links.iter().zip(numbers).map(|(&[object, bar], &[beam_degrees, x, y, z])| {
        Ok(Light { object: t.own(object)?, mounted_on: t.link(bar)?, beam_degrees, focus: [x, y, z] })
    });
    let lights = lights.collect::<Result<_>>()?;

    let (links, numbers) = (u32s(f.section(CAMERA_LINKS)?)?, f64s(f.section(CAMERA_NUMBERS)?)?);
    let numbers = rows::<_, 3>(&numbers, CAMERA_NUMBERS)?;
    same(links.len(), numbers.len(), "cameras")?;
    let cameras = links
        .iter()
        .zip(numbers)
        .map(|(object, &[w, h, focal_mm])| Ok(Camera { object: t.own(*object)?, sensor_mm: [w, h], focal_mm }));
    let cameras = cameras.collect::<Result<_>>()?;

    let (links, ticks) = (u32s(f.section(CUE_LINKS)?)?, f.section(CUE_TICKS)?.as_u64s()?);
    let links = rows::<_, 4>(&links, CUE_LINKS)?;
    same(links.len(), ticks.len(), "cues")?;
    let targets = u32s(f.section(CUE_TARGETS)?)?;
    let mut from = 0;
    let mut cues = reserve(links.len(), "cues")?;
    for (&[id, order, waits, end], tick) in links.iter().zip(ticks) {
        let own = targets
            .get(from..end as usize)
            .ok_or_else(|| Error::malformed("the targets of the cues do not fit the cues"))?;
        from = end as usize;
        cues.push(Cue {
            id: t.own(id)?,
            order,
            trigger: if waits == 0 { Trigger::Time(tick) } else { Trigger::Waits },
            targets: own.iter().map(|i| t.link(*i)).collect::<Result<_>>()?,
        });
    }
    if from != targets.len() {
        return Err(Error::malformed("there are more targets than the cues have"));
    }
    let mut rules = vec![];
    if f.find(RULE_LINKS).is_some() || f.find(RULE_NUMBERS).is_some() {
        let (links, metres) = (u32s(f.section(RULE_LINKS)?)?, f64s(f.section(RULE_NUMBERS)?)?);
        let links = rows::<_, 4>(&links, RULE_LINKS)?;
        same(links.len(), metres.len(), "rules")?;
        rules = reserve(links.len(), "rules")?;
        for (&[id, kind, a, b], metres) in links.iter().zip(metres) {
            let need = match (kind, b) {
                (0, b) => Need::CentreDistance([t.link(a)?, t.link(b)?]),
                (1, NONE) => Need::Width(t.link(a)?),
                (n, _) => return Err(Error::malformed(format!("there is no rule {n} with these objects"))),
            };
            rules.push(Rule { id: t.own(id)?, need, metres });
        }
    }
    let space = match space {
        0 => Space::World,
        1 => Space::Parent,
        n => return Err(Error::malformed(format!("there is no space {n}"))),
    };
    let view = Digest::parse(t.get(view)?)?;
    let input = SceneInput { key, view, partial: partial != 0, space, objects, lights, cameras, cues, rules };
    Ok((input, wanted, Digest::parse(t.get(v2)?)?))
}

fn questions<'a>(f: &Frame, t: &Texts<'a>) -> Result<Vec<Query<'a>>> {
    let rows_of = u32s(f.section(QUESTIONS)?)?;
    let one = |&[kind, a, b]: &[u32; 3]| {
        let id = t.get(a)?;
        Ok(match kind {
            1 => Query::World(id),
            2 => Query::Local(id),
            3 => Query::Relative(id, t.get(b)?),
            4 => Query::Bounds(id),
            5 => Query::Ancestors(id),
            6 => Query::Children(id),
            7 => Query::CentreDistance(id, t.get(b)?),
            8 => Query::ClearGap(id, t.get(b)?),
            9 => Query::Relation(id, t.get(b)?),
            10 => Query::LitBy(id),
            11 => Query::Cues(id),
            12 => Query::InFrame(id, t.get(b)?),
            13 => Query::OnLine(id, t.get(b)?),
            14 => Query::Rule(id),
            15 => Query::Rules(id),
            n => return Err(Error::new(Code::Unsupported, format!("there is no question {n}"))),
        })
    };
    rows::<_, 3>(&rows_of, QUESTIONS)?.iter().map(one).collect()
}

/// Five columns of answers. Every row says where its part of the other columns ends.
#[derive(Default)]
struct Out {
    text: String,
    ends: Vec<u32>,
    numbers: Vec<f64>,
    rows: Vec<u32>,
}
impl Out {
    fn name(&mut self, s: &str) {
        self.text.push_str(s);
        self.ends.push(self.text.len() as u32);
    }
    fn transform(&mut self, t: &Affine) {
        self.numbers.extend(t.linear.iter().flatten().chain(&t.origin));
    }
    fn answer(&mut self, a: &Result<Answer>, limits: &Limits) -> Result<()> {
        let mut state = 0;
        let kind = match a {
            Err(e) => {
                self.name(e.code.as_str());
                self.name(&e.detail);
                0
            }
            Ok(a) => {
                state = u32::from(a.complete);
                match &a.fact {
                    Fact::Transform(t) => {
                        self.transform(t);
                        1
                    }
                    Fact::Box(b) => {
                        self.numbers.extend(b.min.iter().chain(&b.max));
                        2
                    }
                    Fact::Objects(ids) => {
                        ids.iter().for_each(|i| self.name(i));
                        3
                    }
                    Fact::Metres(d) => {
                        self.numbers.push(*d);
                        4
                    }
                    Fact::Contact { overlapping } => {
                        self.numbers.push(f64::from(u8::from(*overlapping)));
                        5
                    }
                    Fact::Relation { relation, offset } => {
                        self.numbers.push(match relation {
                            Overlap::Disjoint => 0.0,
                            Overlap::Touch => 1.0,
                            Overlap::Overlap => 2.0,
                        });
                        self.numbers.extend(offset);
                        6
                    }
                    Fact::Lights(ls) => {
                        for (id, aim, angle) in ls {
                            self.name(id);
                            self.numbers.extend([f64::from(u8::from(*aim == Aim::Inside)), angle.unwrap_or(-1.0)]);
                        }
                        7
                    }
                    Fact::Cues(cs) => {
                        for (id, tick) in cs {
                            self.name(id);
                            self.numbers.push(match tick {
                                None => -1.0,
                                Some(t) if *t < 1 << 53 => *t as f64,
                                Some(t) => {
                                    return Err(Error::new(Code::Unsupported, format!("tick {t} is beyond 2^53")));
                                }
                            });
                        }
                        8
                    }
                    Fact::Frame { state, depth } => {
                        self.numbers.push(match state {
                            Framed::Outside => 0.0,
                            Framed::Partly => 1.0,
                            Framed::Whole => 2.0,
                            Framed::Undecided => 3.0,
                        });
                        self.numbers.push(*depth);
                        9
                    }
                    Fact::Line(boxes) => {
                        for (id, sure, metres) in boxes {
                            self.name(id);
                            self.numbers.extend([f64::from(u8::from(*sure == Crossing::Sure)), *metres]);
                        }
                        10
                    }
                    Fact::Rules(all) => {
                        for r in all {
                            self.name(&r.id);
                            let kept = match r.kept {
                                Kept::No => 0.0,
                                Kept::Yes => 1.0,
                                Kept::Unknown => 2.0,
                            };
                            self.numbers.extend([kept, r.needed, r.actual.unwrap_or(-1.0)]);
                        }
                        11
                    }
                }
            }
        };
        let names = self.ends.len() as u32;
        if let Ok(a) = a {
            a.witnesses.iter().for_each(|w| self.name(w));
        }
        self.rows.extend([kind, state, self.numbers.len() as u32, names, self.ends.len() as u32]);
        Limits::check("results", self.ends.len() + self.numbers.len(), limits.results)?;
        // Ends are 32 bits wide.
        Limits::check("bytes of text", self.text.len(), limits.bytes)
    }
}

/// A scene that was read once, with the revision and the rights it was asked about with.
#[derive(Debug)]
pub(crate) struct Loaded {
    scene: Scene,
    key: SceneKey,
    view: Digest,
}
impl Loaded {
    pub(crate) fn key(&self) -> &SceneKey {
        self.scene.key()
    }
    pub(crate) fn bytes(&self) -> usize {
        self.scene.bytes()
    }
    /// The questions bring the texts that they name.
    pub(crate) fn ask(&self, f: &Frame, limits: &Limits, work: &mut Work) -> Result<Vec<Section>> {
        let texts = Texts::read(f, limits)?;
        answer(&self.scene, &self.key, &self.view, &questions(f, &texts)?, limits, work)
    }
}
pub(crate) fn load(f: &Frame, limits: &Limits, work: &mut Work) -> Result<Loaded> {
    let (input, key, view) = read(f, &Texts::read(f, limits)?, limits)?;
    Ok(Loaded { scene: Scene::build(input, limits, work)?, key, view })
}
pub fn ask(f: &Frame, limits: &Limits, work: &mut Work) -> Result<Vec<Section>> {
    let texts = Texts::read(f, limits)?;
    let (input, key, view) = read(f, &texts, limits)?;
    let questions = questions(f, &texts)?;
    answer(&Scene::build(input, limits, work)?, &key, &view, &questions, limits, work)
}
fn answer(
    scene: &Scene,
    key: &SceneKey,
    view: &Digest,
    questions: &[Query<'_>],
    limits: &Limits,
    work: &mut Work,
) -> Result<Vec<Section>> {
    let mut out = Out::default();
    for a in scene.ask(key, view, questions, limits, work)? {
        out.answer(&a, limits)?;
    }
    Ok(vec![
        Section::text(1, &out.text),
        u32_section(2, &out.ends),
        Section::f64s(3, &out.numbers),
        u32_section(4, &out.rows),
    ])
}

/// The sections of the later revision have the numbers of the earlier one and this.
const LATER: u32 = 100;

fn side(s: &Scene) -> Value {
    let k = s.key();
    json!({ "revision": k.revision, "sceneDigest": k.digest.to_string(), "viewDigest": s.view().to_string() })
}
/// Two revisions of one scene, and what the later one has different.
pub fn changes(f: &Frame, limits: &Limits, work: &mut Work) -> Result<Vec<Section>> {
    let part = |from: u32| Frame {
        sections: f
            .sections
            .iter()
            .filter(|s| (from..from + LATER).contains(&s.tag))
            .map(|s| Section { tag: s.tag - from, ..s.clone() })
            .collect(),
        ..*f
    };
    // Both together may be as large as one alone.
    let count = |f: &Frame| f.find(OBJECT_LINKS).map_or(0, |s| s.count() / 5);
    let parts = [part(0), part(LATER)];
    Limits::check("objects", parts.iter().map(count).sum(), limits.objects)?;
    let [first, second] = parts.each_ref().map(|part| -> Result<(Scene, SceneKey, Digest)> {
        if part.find(QUESTIONS).is_some() {
            return Err(Error::malformed("two revisions are compared, and there are questions"));
        }
        let texts = Texts::read(part, limits)?;
        let (input, key, view) = read(part, &texts, limits)?;
        Ok((Scene::build(input, limits, work)?, key, view))
    });
    let ((a, a_key, a_view), (b, b_key, b_view)) = (first?, second?);
    let found = a.changes(&b, [(&a_key, &a_view), (&b_key, &b_view)], limits, work)?;
    let boxed = |b: &Option<sceno_geometry::Aabb>| b.map(|b| json!({ "min": b.min, "max": b.max }));
    let list = found.list.iter().map(|c| {
        json!({
            "what": match c.what {
                What::Object => "object",
                What::Light => "light",
                What::Camera => "camera",
                What::Cue => "cue",
                What::Rule => "rule",
            },
            "id": c.id,
            "how": match c.how {
                How::Added => "added",
                How::Removed => "removed",
                How::Unseen => "unseen",
                How::Changed => "changed",
                How::Unknown => "unknown",
            },
            "fields": c.fields,
            "unknown": c.unknown,
            "movedM": c.moved,
            "turnedDeg": c.turned,
            "before": boxed(&c.boxes[0]),
            "after": boxed(&c.boxes[1]),
            "ticks": c.ticks,
            "children": c.children,
            "cues": c.cues,
            "rules": c.rules,
        })
    });
    let said = json!({
        "schema": "sceno.model.scene-changes/v1",
        "projectId": a.key().project,
        "sceneId": a.key().scene,
        "from": side(&a),
        "to": side(&b),
        "complete": found.complete,
        "changes": list.collect::<Vec<_>>(),
    });
    let text = said.to_string();
    Limits::check("bytes of the answer", text.len(), limits.bytes)?;
    Ok(vec![Section::text(1, &text)])
}

/// One of the words that a field may have.
fn one_of<T: Copy>(at: At, words: &[(&str, T)]) -> Result<T> {
    let said = at.text()?;
    words.iter().find(|w| w.0 == said).map(|w| w.1).ok_or_else(|| at.bad(&format!("has the unknown word {said:?}")))
}
/// Lines through one revision: free, hidden or unknown, and what is on them.
pub fn sight(f: &Frame, limits: &Limits, work: &mut Work) -> Result<Vec<Section>> {
    if f.find(QUESTIONS).is_some() {
        return Err(Error::malformed("lines are asked about, and there are other questions"));
    }
    let asked = f.section(SIGHT)?;
    let v = parse(asked)?;
    let top = At { v: &v, what: "the question" }.object(&["statements", "lines"])?;
    let statements = top.at("statements")?.list()?.map(|s| {
        let f = s.object(&["about", "id", "optics", "basis", "record"])?;
        let id = f.at("id")?.text()?.to_owned();
        let object = one_of(f.at("about")?, &[("object", true), ("material", false)])?;
        Ok(Statement {
            about: if object { About::Object(id) } else { About::Material(id) },
            optics: one_of(
                f.at("optics")?,
                &[
                    ("clear", Optics::Clear),
                    ("opaque", Optics::Opaque),
                    ("frosted", Optics::Frosted),
                    ("reflective", Optics::Reflective),
                    ("unknown", Optics::Unknown),
                ],
            )?,
            basis: one_of(
                f.at("basis")?,
                &[
                    ("authored", Basis::Authored),
                    ("measured", Basis::Measured),
                    ("name", Basis::Name),
                    ("picture", Basis::Picture),
                    ("drawn", Basis::Drawn),
                ],
            )?,
            record: f.at("record")?.text()?.to_owned(),
        })
    });
    let statements = statements.collect::<Result<Vec<_>>>()?;
    let lines = top.at("lines")?.list()?.map(|l| {
        let f = l.object(&["from", "to", "ends"])?;
        let ends = f.at("ends")?.list()?.map(|e| e.text().map(str::to_owned)).collect::<Result<_>>()?;
        Ok(Line { from: f.at("from")?.numbers()?, to: f.at("to")?.numbers()?, ends })
    });
    let lines = lines.collect::<Result<Vec<_>>>()?;
    let texts = Texts::read(f, limits)?;
    let (input, key, view) = read(f, &texts, limits)?;
    let scene = Scene::build(input, limits, work)?;
    let found = scene.sight(&key, &view, &statements, &lines, limits, work)?;
    let met = |m: &Met| {
        json!({
            "id": m.id,
            "enterM": m.enter,
            "leaveM": m.leave,
            "optics": m.optics.map(|o| match o {
                Optics::Clear => "clear",
                Optics::Opaque => "opaque",
                Optics::Frosted => "frosted",
                Optics::Reflective => "reflective",
                Optics::Unknown => "unknown",
            }),
            "occupies": match m.occupies {
                Occupies::Solid => "solid",
                Occupies::Unknown => "unknown",
            },
            "why": m.why.map(|w| match w {
                Why::Withheld => "withheld",
                Why::Shape => "shape-not-known",
                Why::Grazes => "grazes",
                Why::NoStatement => "no-statement",
                Why::Weak => "weak-statements",
                Why::Contradicted => "contradicted",
                Why::NotClear => "not-clear",
                Why::Flat => "flat-angle",
                Why::Layered => "layered",
                Why::EndInside => "end-inside",
            }),
            "statements": m.statements,
        })
    };
    let list = found.iter().map(|s| {
        json!({
            "verdict": match s.verdict {
                Verdict::Visible => "visible",
                Verdict::Occluded => "occluded",
                Verdict::Unknown => "unknown",
            },
            "complete": s.complete,
            "met": s.met.iter().map(met).collect::<Vec<_>>(),
        })
    });
    let said = json!({
        "schema": "sceno.model.scene-sight/v1",
        "projectId": scene.key().project,
        "sceneId": scene.key().scene,
        "of": side(&scene),
        "question": Digest::of(&asked.bytes).to_string(),
        "lines": list.collect::<Vec<_>>(),
    });
    let text = said.to_string();
    Limits::check("bytes of the answer", text.len(), limits.bytes)?;
    Ok(vec![Section::text(1, &text)])
}
