use crate::plan::{MAX_TICK, Plan};
use crate::way::Footprint;
use sceno_geometry::Polygon;
use sceno_types::{Digest, Error, P2, P3, Result, check_point};

/// What may change, and how far.
#[derive(Clone, Debug, PartialEq)]
pub enum Freedom {
    /// An object may slide inside a zone. It does not turn or change size.
    Slide { object: u32, zone: Polygon, max_move: f64 },
    /// A cue may start anywhere from the first to the last tick.
    Shift { cue: u32, earliest: u64, latest: u64 },
}
#[derive(Clone, Debug, PartialEq)]
pub struct Limit {
    pub id: String,
    pub kind: LimitKind,
}
#[derive(Clone, Debug, PartialEq)]
pub enum LimitKind {
    /// A body gets from one point to the other by any way.
    Passage {
        from: P2,
        to: P2,
        body: Footprint,
    },
    /// A body fits along a drawn route.
    Route {
        route: u32,
        body: Footprint,
    },
    /// Every point of the target is seen. The points of a movable target move with it.
    Visible {
        eye: P3,
        target: u32,
        points: Vec<P3>,
    },
    Separation {
        objects: [u32; 2],
        min: f64,
    },
    Zone {
        object: u32,
        zone: Polygon,
    },
    /// The whole cue is between two ticks.
    Window {
        cue: u32,
        from: u64,
        to: u64,
    },
    /// One cue starts at least this many ticks after the other has ended.
    After {
        first: u32,
        then: u32,
        gap: u64,
    },
    /// No two of these cues change one track at the same time.
    NoClash {
        cues: Vec<u32>,
    },
}
#[derive(Clone, Debug, PartialEq)]
pub struct Goal {
    pub id: String,
    /// One `scale` of the goal, in its own unit, is worth its weight.
    pub weight: f64,
    pub scale: f64,
    pub kind: GoalKind,
}
#[derive(Clone, Debug, PartialEq)]
pub enum GoalKind {
    /// Of a way that was found, which need not be the shortest.
    PathLength {
        from: P2,
        to: P2,
        body: Footprint,
    },
    VisibleShare {
        eyes: Vec<P3>,
        target: u32,
        points: Vec<P3>,
    },
    ViewingDistance {
        object: u32,
        eye: P2,
        preferred: f64,
    },
    Placement {
        object: u32,
        at: P2,
    },
    /// Metres that objects move, all together.
    Movement,
    /// Ticks that cues move, all together.
    Retiming,
}
impl GoalKind {
    pub const fn unit(&self) -> &'static str {
        match self {
            GoalKind::VisibleShare { .. } => "share",
            GoalKind::Retiming => "tick",
            _ => "m",
        }
    }
}
/// How to look. Both methods get the same number of tries.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Search {
    pub seed: u32,
    pub budget: u32,
    /// Places along each side of the grid that the baseline tries.
    pub grid: u32,
}
impl Default for Search {
    fn default() -> Self {
        Search { seed: 0, budget: 400, grid: 7 }
    }
}
#[derive(Clone, Debug)]
pub struct Problem {
    pub plan: Plan,
    pub freedoms: Vec<Freedom>,
    pub limits: Vec<Limit>,
    pub goals: Vec<Goal>,
    pub search: Search,
    /// Digest of the whole question as it was asked. Answers carry it.
    pub digest: Digest,
}
impl Problem {
    pub const MAX_FREEDOMS: usize = 4;
    pub const MAX_BUDGET: u32 = 1_000_000;
    pub const MAX_GRID: u32 = 1001;
    pub const MAX_LIMITS: usize = 1000;

    pub fn validate(&self) -> Result<()> {
        let bad = |why: String| Err(Error::malformed(why));
        let positive = |x: f64, what: &str| match x.is_finite() && x > 0.0 {
            true => Ok(()),
            false => Err(Error::malformed(format!("{what} has to be positive"))),
        };
        if self.freedoms.len() > Self::MAX_FREEDOMS {
            return bad(format!("at most {} things may move at once", Self::MAX_FREEDOMS));
        }
        if self.limits.len() + self.goals.len() > Self::MAX_LIMITS {
            return bad(format!("at most {} limits and goals", Self::MAX_LIMITS));
        }
        let s = &self.search;
        if s.budget == 0 || s.budget > Self::MAX_BUDGET || s.grid < 2 || s.grid > Self::MAX_GRID {
            return bad(format!("a budget of 1 to {} and a grid of 2 to {}", Self::MAX_BUDGET, Self::MAX_GRID));
        }
        let mut ids: Vec<&str> =
            self.limits.iter().map(|l| l.id.as_str()).chain(self.goals.iter().map(|g| g.id.as_str())).collect();
        ids.sort_unstable();
        if ids.first() == Some(&"") || ids.windows(2).any(|w| w[0] == w[1]) {
            return bad("limits and goals need their own ids".into());
        }
        let (solids, cues) = (self.plan.bodies.len(), self.plan.input.cues.len());
        let solid = |i: u32| match (i as usize) < solids {
            true => Ok(()),
            false => Err(Error::malformed(format!("there is no object {i}"))),
        };
        let cue = |i: u32| match (i as usize) < cues {
            true => Ok(()),
            false => Err(Error::malformed(format!("there is no cue {i}"))),
        };
        let mut moving = Vec::new();
        for f in &self.freedoms {
            moving.push(match f {
                Freedom::Slide { object, max_move, .. } => {
                    solid(*object)?;
                    positive(*max_move, "the reach of an object")?;
                    if self.plan.bodies[*object as usize].wall {
                        return bad(format!("{} is a wall", self.plan.input.solids[*object as usize].id));
                    }
                    (0, *object)
                }
                Freedom::Shift { cue: c, earliest, latest } => {
                    cue(*c)?;
                    if earliest > latest
                        || latest.checked_add(self.plan.input.cues[*c as usize].ticks).is_none_or(|e| e > MAX_TICK)
                    {
                        return bad("the last start of a cue is before its first, or beyond the score".into());
                    }
                    (1, *c)
                }
            });
        }
        moving.sort_unstable();
        if moving.windows(2).any(|w| w[0] == w[1]) {
            return bad("one thing is listed twice as movable".into());
        }
        let in_room = |p: &P2| {
            check_point(p, 0)?;
            match self.plan.rooms_at(*p).is_empty() {
                true => Err(Error::malformed(format!("({}, {}) is in no room", p[0], p[1]))),
                false => Ok(()),
            }
        };
        let points = |ps: &[P3]| ps.iter().enumerate().try_for_each(|(i, p)| check_point(p, i));
        for l in &self.limits {
            match &l.kind {
                LimitKind::Passage { from, to, body } => {
                    body.validate()?;
                    in_room(from)?;
                    in_room(to)?;
                }
                LimitKind::Route { route, body } => {
                    body.validate()?;
                    if *route as usize >= self.plan.routes.len() {
                        return bad(format!("there is no route {route}"));
                    }
                    // Nothing is known where no room is.
                    self.plan.routes[*route as usize].iter().try_for_each(in_room)?;
                }
                LimitKind::Visible { eye, target, points: ps } => {
                    solid(*target)?;
                    points(&[*eye])?;
                    points(ps)?;
                    if ps.len() > 10_000 {
                        return bad(format!("{} has more than 10000 points", l.id));
                    }
                    if ps.contains(eye) {
                        return bad(format!("{} looks from the point that it looks at", l.id));
                    }
                }
                LimitKind::Separation { objects, min } => {
                    objects.iter().try_for_each(|o| solid(*o))?;
                    positive(*min, &l.id)?;
                    if objects[0] == objects[1] {
                        return bad(format!("{} names one object twice", l.id));
                    }
                }
                LimitKind::Zone { object, .. } => solid(*object)?,
                LimitKind::Window { cue: c, from, to } => {
                    cue(*c)?;
                    if *to > MAX_TICK {
                        return bad(format!("{} ends beyond the score", l.id));
                    }
                    if from > to {
                        return bad(format!("{} ends before it begins", l.id));
                    }
                }
                LimitKind::After { first, then, gap } => {
                    if *gap > MAX_TICK {
                        return bad(format!("{} asks for more than a score can hold", l.id));
                    }
                    cue(*first)?;
                    cue(*then)?;
                    if first == then {
                        return bad(format!("{} names one cue twice", l.id));
                    }
                }
                LimitKind::NoClash { cues } => {
                    cues.iter().try_for_each(|c| cue(*c))?;
                    let mut own = cues.clone();
                    own.sort_unstable();
                    if own.windows(2).any(|w| w[0] == w[1]) {
                        return bad(format!("{} names one cue twice", l.id));
                    }
                }
            }
        }
        if !self.goals.iter().any(|g| g.weight > 0.0) {
            return bad("at least one goal with a weight is needed to compare layouts".into());
        }
        for g in &self.goals {
            if !(g.weight.is_finite() && g.weight >= 0.0) {
                return bad(format!("the weight of {} has to be zero or more", g.id));
            }
            positive(g.scale, &g.id)?;
            match &g.kind {
                GoalKind::PathLength { from, to, body } => {
                    body.validate()?;
                    in_room(from)?;
                    in_room(to)?;
                }
                GoalKind::VisibleShare { eyes, target, points: ps } => {
                    solid(*target)?;
                    points(eyes)?;
                    points(ps)?;
                    if eyes.is_empty() || ps.is_empty() || eyes.iter().any(|e| ps.contains(e)) {
                        return bad(format!("{} needs eyes and other points", g.id));
                    }
                    if eyes.len() * ps.len() > 10_000 {
                        return bad(format!("{} has more than 10000 lines of sight", g.id));
                    }
                }
                GoalKind::ViewingDistance { object, eye, preferred } => {
                    solid(*object)?;
                    check_point(eye, 0)?;
                    positive(*preferred, &g.id)?;
                }
                GoalKind::Placement { object, at } => {
                    solid(*object)?;
                    check_point(at, 0)?;
                }
                GoalKind::Movement | GoalKind::Retiming => {}
            }
        }
        Ok(())
    }
}

/// One change. Objects by metres, cues by ticks.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Move {
    Slide { object: u32, by: P2 },
    Shift { cue: u32, by: i64 },
}
impl Move {
    fn name<'a>(&self, plan: &'a Plan) -> (u8, &'a str) {
        match self {
            Move::Slide { object, .. } => (0, plan.input.solids.get(*object as usize).map_or("", |s| &s.id)),
            Move::Shift { cue, .. } => (1, plan.input.cues.get(*cue as usize).map_or("", |c| &c.id)),
        }
    }
}
/// JavaScript's `Math.round`.
pub(crate) fn round(x: f64) -> f64 {
    let f = x.floor();
    if x - f >= 0.5 { f + 1.0 } else { f }
}
/// Whole micrometres, in the order of ids, without moves that go nowhere. So one layout has one id.
pub fn tidy(plan: &Plan, raw: &[Move]) -> Vec<Move> {
    let micro = |x: f64| round(x * 1e6) / 1e6 + 0.0;
    let mut out: Vec<Move> = raw
        .iter()
        .map(|m| match m {
            Move::Slide { object, by } => Move::Slide { object: *object, by: by.map(micro) },
            m => *m,
        })
        .filter(|m| !matches!(m, Move::Slide { by: [0.0, 0.0], .. } | Move::Shift { by: 0, .. }))
        .collect();
    out.sort_by(|a, b| {
        let ((ka, a), (kb, b)) = (a.name(plan), b.name(plan));
        // As JavaScript compares texts: by UTF-16 unit.
        ka.cmp(&kb).then_with(|| a.encode_utf16().cmp(b.encode_utf16()))
    });
    out
}
fn quoted(out: &mut String, s: &str) {
    use std::fmt::Write;
    out.push('"');
    for c in s.chars() {
        let _ = match c {
            '"' => out.write_str("\\\""),
            '\\' => out.write_str("\\\\"),
            '\n' => out.write_str("\\n"),
            '\r' => out.write_str("\\r"),
            '\t' => out.write_str("\\t"),
            '\u{8}' => out.write_str("\\b"),
            '\u{c}' => out.write_str("\\f"),
            c if c < ' ' => write!(out, "\\u{:04x}", c as u32),
            c => out.write_char(c),
        };
    }
    out.push('"');
}
/// The id of a layout: a digest of its tidy moves, the same as in TypeScript.
pub fn id_of(plan: &Plan, moves: &[Move]) -> String {
    use std::fmt::Write;
    if moves.is_empty() {
        return "unchanged".into();
    }
    let mut json = String::from("[");
    for (i, m) in moves.iter().enumerate() {
        if i > 0 {
            json.push(',');
        }
        let (_, id) = m.name(plan);
        match m {
            Move::Slide { by, .. } => {
                let _ = write!(json, "{{\"by\":[{},{}],\"object\":", by[0], by[1]);
                quoted(&mut json, id);
            }
            Move::Shift { by, .. } => {
                json.push_str("{\"cue\":");
                quoted(&mut json, id);
                let _ = write!(json, ",\"ticks\":{by}");
            }
        }
        json.push('}');
    }
    json.push(']');
    let mut hex = Digest::of(json.as_bytes()).to_string();
    hex.truncate(12);
    format!("alt-{hex}")
}
