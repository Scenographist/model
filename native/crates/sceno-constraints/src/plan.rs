use sceno_geometry::Polygon;
use sceno_geometry::polygon::{nano, point_segment};
use sceno_scene::{Scene, Trigger};
use sceno_types::{Code, Error, LengthUnit, Limits, P2, P3, Result, SceneKey, check_point};
use std::collections::{BTreeMap, BTreeSet};

/// Something that stands upright on the floor. Plan points are `[x, z]`, heights are above the floor.
#[derive(Clone, Debug, PartialEq)]
pub struct Solid {
    pub id: String,
    pub wall: bool,
    pub outline: Vec<P2>,
    /// `None` is not known, which is not 0.
    pub base: Option<f64>,
    pub top: Option<f64>,
    /// `Some(false)` for glass and gauze.
    pub opaque: Option<bool>,
    pub locked: bool,
    /// The outline is a dimension, and not only for show.
    pub measured: bool,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Room {
    pub id: String,
    pub outline: Vec<P2>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Portal {
    pub id: String,
    pub rooms: [String; 2],
    /// The two sides of the clear opening, on the edge that both rooms share.
    pub jambs: [P2; 2],
    pub measured: bool,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Route {
    pub id: String,
    pub points: Vec<P2>,
}
/// Something that happens in the score for a while. Times are ticks of the score.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cue {
    pub id: String,
    /// `None` if it waits for a person.
    pub start: Option<u64>,
    pub ticks: u64,
    /// The tracks that it changes. Two cues may not change one track at the same time.
    pub tracks: Vec<String>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct PlanInput {
    pub key: SceneKey,
    /// `None` if it was drawn without a scale. Then nothing in it can be measured.
    pub unit: Option<LengthUnit>,
    pub rooms: Vec<Room>,
    pub solids: Vec<Solid>,
    pub portals: Vec<Portal>,
    pub routes: Vec<Route>,
    pub cues: Vec<Cue>,
}

/// A part of the plan by its number.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Name {
    Solid(u32),
    Room(u32),
    Portal(u32),
    Route(u32),
    Cue(u32),
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Answer {
    Yes,
    No,
    Partial,
    Unknown,
}
impl Answer {
    pub const fn as_str(self) -> &'static str {
        match self {
            Answer::Yes => "yes",
            Answer::No => "no",
            Answer::Partial => "partial",
            Answer::Unknown => "unknown",
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum UnknownCode {
    UnmeasuredPortal,
    UnmeasuredSize,
    UnknownHeight,
    UnknownOpacity,
    MissingTarget,
    FlushContact,
    GrazingRay,
    SearchExhausted,
    WaitingCue,
}
impl UnknownCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            UnknownCode::UnmeasuredPortal => "UNMEASURED_PORTAL",
            UnknownCode::UnmeasuredSize => "UNMEASURED_SIZE",
            UnknownCode::UnknownHeight => "UNKNOWN_HEIGHT",
            UnknownCode::UnknownOpacity => "UNKNOWN_OPACITY",
            UnknownCode::MissingTarget => "MISSING_TARGET",
            UnknownCode::FlushContact => "FLUSH_CONTACT",
            UnknownCode::GrazingRay => "GRAZING_RAY",
            UnknownCode::SearchExhausted => "SEARCH_EXHAUSTED",
            UnknownCode::WaitingCue => "WAITING_CUE",
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Unknown {
    pub code: UnknownCode,
    pub about: Option<Name>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WitnessKind {
    Bottleneck,
    Blocker,
    Portal,
    Occluder,
    MissingLink,
    Clash,
}
impl WitnessKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            WitnessKind::Bottleneck => "bottleneck",
            WitnessKind::Blocker => "blocker",
            WitnessKind::Portal => "portal",
            WitnessKind::Occluder => "occluder",
            WitnessKind::MissingLink => "missing-link",
            WitnessKind::Clash => "clash",
        }
    }
}
/// What a person can go and look at.
#[derive(Clone, Debug, PartialEq)]
pub struct Witness {
    pub kind: WitnessKind,
    pub names: Vec<Name>,
    /// `[x, z]` on the plan, or `[x, y, z]`.
    pub at: Vec<f64>,
    /// Metres to spare, below zero if they are missing.
    pub spare: Option<f64>,
}

#[derive(Clone, Debug)]
pub(crate) struct Body {
    pub outline: Polygon,
    pub base: Option<f64>,
    pub top: Option<f64>,
    pub opaque: Option<bool>,
    pub wall: bool,
    pub locked: bool,
    pub measured: bool,
}
impl Body {
    /// Surely above or below the other one. Not to know a height is not that.
    pub fn over_or_under(&self, o: &Body) -> bool {
        let under = |a: &Body, b: &Body| matches!((a.top, b.base), (Some(t), Some(b)) if t <= b);
        under(self, o) || under(o, self)
    }
}
#[derive(Clone, Debug)]
pub(crate) struct Door {
    pub rooms: [u32; 2],
    pub jambs: [P2; 2],
    pub measured: bool,
}

/// A checked plan in metres. Parts keep the numbers of the input.
#[derive(Clone, Debug)]
pub struct Plan {
    pub(crate) input: PlanInput,
    pub(crate) rooms: Vec<Polygon>,
    pub(crate) bodies: Vec<Body>,
    pub(crate) doors: Vec<Door>,
    pub(crate) routes: Vec<Vec<P2>>,
    /// By cue, as numbers in order.
    pub(crate) tracks: Vec<Vec<u32>>,
}

const ON_EDGE_M: f64 = 1e-6;
/// Rooms, and portals. Each is compared with many others.
pub const MAX_ROOMS: usize = 1000;
/// Every edge of an outline is compared with every other one.
const MAX_EDGE_PAIRS: usize = 1 << 28;
/// Ticks beyond this are not whole numbers in JavaScript, and an answer has to come back as it was.
pub const MAX_TICK: u64 = (1 << 53) - 1;

/// Metres stay as they are, and whole millimetres and inches become the nearest number to their metres.
fn metres(unit: LengthUnit, x: f64) -> f64 {
    match unit {
        LengthUnit::M => x,
        LengthUnit::Cm => x / 100.0,
        LengthUnit::Mm => x / 1000.0,
        LengthUnit::In => nano(x * 0.0254),
        LengthUnit::Ft => nano(x * 0.3048),
    }
}

pub(crate) fn door_on(jambs: &[P2; 2], (a, b): (P2, P2)) -> bool {
    jambs.iter().all(|j| point_segment(*j, a, b).0 <= ON_EDGE_M)
}

impl Plan {
    /// `Ok(None)` if the plan has no scale.
    pub fn build(input: PlanInput, limits: &Limits) -> Result<Option<Plan>> {
        let i = &input;
        for (what, n) in [
            ("rooms", i.rooms.len()),
            ("solids", i.solids.len()),
            ("portals", i.portals.len()),
            ("routes", i.routes.len()),
            ("cues", i.cues.len()),
            ("route points", i.routes.iter().map(|r| r.points.len()).sum()),
            ("cue tracks", i.cues.iter().map(|c| c.tracks.len()).sum()),
        ] {
            Limits::check(what, n, limits.objects)?;
        }
        Limits::check("rooms", i.rooms.len(), MAX_ROOMS)?;
        Limits::check("portals", i.portals.len(), MAX_ROOMS)?;
        let corners = i.rooms.iter().map(|r| r.outline.len()).chain(i.solids.iter().map(|s| s.outline.len()));
        let pairs = corners.fold(0usize, |s, n| s.saturating_add(n.saturating_mul(n)));
        Limits::check("pairs of edges in outlines", pairs, MAX_EDGE_PAIRS)?;
        let ids = (i.rooms.iter().map(|x| &x.id))
            .chain(i.solids.iter().map(|x| &x.id))
            .chain(i.portals.iter().map(|x| &x.id))
            .chain(i.routes.iter().map(|x| &x.id))
            .chain(i.cues.iter().map(|x| &x.id));
        let mut seen = BTreeSet::new();
        for id in ids {
            if id.is_empty() || id.len() > 1024 || !seen.insert(id.as_str()) {
                return Err(Error::malformed(format!("the id {id:?} is empty, too long or there twice")));
            }
        }
        let Some(unit) = i.unit else { return Ok(None) };
        let m = |x: f64| metres(unit, x);
        let ring = |r: &[P2]| r.iter().map(|p| p.map(m)).collect::<Vec<P2>>();
        let rooms = i.rooms.iter().map(|r| Polygon::new(ring(&r.outline), &r.id)).collect::<Result<Vec<_>>>()?;
        let mut bodies = Vec::with_capacity(i.solids.len());
        for s in &i.solids {
            let [base, top] = [s.base, s.top].map(|h| h.map(m));
            for h in [base, top].into_iter().flatten() {
                check_point(&[h], 0)?;
            }
            if matches!((base, top), (Some(b), Some(t)) if b >= t) {
                return Err(Error::malformed(format!("{} ends below its base", s.id)));
            }
            bodies.push(Body {
                outline: Polygon::new(ring(&s.outline), &s.id)?,
                base,
                top,
                opaque: s.opaque,
                wall: s.wall,
                locked: s.locked,
                measured: s.measured,
            });
        }
        let mut doors = Vec::with_capacity(i.portals.len());
        for p in &i.portals {
            let room = |id: &String| {
                let n = i.rooms.iter().position(|r| r.id == *id);
                n.ok_or_else(|| Error::malformed(format!("{} opens to {id}, which is no room", p.id)))
            };
            let (a, b) = (room(&p.rooms[0])?, room(&p.rooms[1])?);
            let jambs = p.jambs.map(|j| j.map(m));
            check_point(&[jambs[0][0], jambs[0][1], jambs[1][0], jambs[1][1]], 0)?;
            // Both on one edge: a door does not go round a corner.
            let on = |r: usize| rooms[r].edges().any(|e| door_on(&jambs, e));
            if a == b || jambs[0] == jambs[1] || !on(a) || !on(b) {
                return Err(Error::malformed(format!("{} is not on an edge that two rooms share", p.id)));
            }
            doors.push(Door { rooms: [a as u32, b as u32], jambs, measured: p.measured });
        }
        let routes: Vec<Vec<P2>> = i.routes.iter().map(|r| ring(&r.points)).collect();
        for (r, points) in i.routes.iter().zip(&routes) {
            if points.is_empty() {
                return Err(Error::malformed(format!("{} has no points", r.id)));
            }
            points.iter().enumerate().try_for_each(|(k, p)| check_point(p, k))?;
        }
        for c in &i.cues {
            if c.start.unwrap_or(0).checked_add(c.ticks).is_none_or(|e| e > MAX_TICK) {
                return Err(Error::malformed(format!("{} ends beyond the score", c.id)));
            }
        }
        let mut numbers = BTreeMap::new();
        let mut tracks = Vec::with_capacity(i.cues.len());
        for c in &i.cues {
            let mut own: Vec<u32> = Vec::with_capacity(c.tracks.len());
            for t in &c.tracks {
                let next = numbers.len() as u32;
                own.push(*numbers.entry(t.as_str()).or_insert(next));
            }
            own.sort_unstable();
            own.dedup();
            tracks.push(own);
        }
        drop(numbers);
        Ok(Some(Plan { rooms, bodies, doors, routes, tracks, input }))
    }
    pub fn key(&self) -> &SceneKey {
        &self.input.key
    }
    pub fn name(&self, n: Name) -> &str {
        match n {
            Name::Solid(i) => &self.input.solids[i as usize].id,
            Name::Room(i) => &self.input.rooms[i as usize].id,
            Name::Portal(i) => &self.input.portals[i as usize].id,
            Name::Route(i) => &self.input.routes[i as usize].id,
            Name::Cue(i) => &self.input.cues[i as usize].id,
        }
    }
    pub fn solid(&self, id: &str) -> Option<u32> {
        self.input.solids.iter().position(|s| s.id == id).map(|i| i as u32)
    }
    pub fn route(&self, id: &str) -> Option<u32> {
        self.input.routes.iter().position(|s| s.id == id).map(|i| i as u32)
    }
    pub fn cue(&self, id: &str) -> Option<u32> {
        self.input.cues.iter().position(|s| s.id == id).map(|i| i as u32)
    }
}

/// The id of a cue and its tick, or `None` if it waits.
pub type CueStart = (String, Option<u64>);

/// The objects of a scene (#224) as solids, in metres, and when its timed cues start.
///
/// A scene knows no rooms, doors, routes or lengths of cues; those come from the caller. What a thing is made
/// of is not known here, so sight past it is unknown. A tilted object has no outline that is exact, so it counts
/// as not measured. A scene from which something was left out for this reader is refused: a layout could stand in it.
pub fn solids_of(scene: &Scene) -> Result<(Vec<Solid>, Vec<CueStart>)> {
    if scene.partial() {
        return Err(Error::new(Code::Withheld, "a layout may depend on something you may not see"));
    }
    let mut out = Vec::new();
    for (i, o) in scene.objects().iter().enumerate().filter(|(_, o)| o.size.is_some()) {
        let Some(b) = scene.bounds()[i] else { continue };
        let turned = scene.obb(i as u32).ok().filter(|b| b.rotation[1][1].abs() >= 1.0 - 1e-12);
        let (outline, base, top, upright) = match turned {
            Some(t) => {
                let c = t.corners();
                let plan = [0, 1, 5, 4].map(|k| [c[k][0], c[k][2]]);
                (plan.to_vec(), t.centre[1] - t.half[1], t.centre[1] + t.half[1], true)
            }
            None => {
                let (a, b): (P3, P3) = (b.min, b.max);
                (vec![[a[0], a[2]], [b[0], a[2]], [b[0], b[2]], [a[0], b[2]]], a[1], b[1], false)
            }
        };
        out.push(Solid {
            id: o.id.clone(),
            wall: o.kind == "wall",
            outline,
            base: Some(base),
            top: Some(top),
            opaque: None,
            locked: o.locked,
            measured: o.measured && upright,
        });
    }
    let start = |t: Trigger| match t {
        Trigger::Time(t) => Some(t),
        Trigger::Waits => None,
    };
    Ok((out, scene.cues().iter().map(|c| (c.id.clone(), start(c.trigger))).collect()))
}
