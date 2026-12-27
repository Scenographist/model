//! Judges one layout by its geometry and times alone. It is not told how the layout was made.

use crate::plan::{Answer, Body, Name, Plan, Unknown, UnknownCode, Witness, WitnessKind};
use crate::problem::{Freedom, GoalKind, LimitKind, Move, Problem, id_of, tidy};
use crate::sight::{Sight, visibility};
use crate::way::{
    Ask, CONTACT_M, Claim, Edge, Fields, Footprint, along_route, boundaries, length, obstacles, open_beside,
};
use sceno_geometry::Polygon;
use sceno_geometry::polygon::distance;
use sceno_types::{P2, P3, Result, Work};
use std::cmp::Ordering;
use std::collections::BTreeSet;

/// Which rule was broken.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Of {
    /// It may not move at all.
    Lock(Name),
    /// It left what its freedom allows.
    Freedom(Name),
    /// Something that moved stands in another object.
    Overlap,
    /// A cue that moved changes a track while another one does.
    Clash,
    /// By its place in the list of limits.
    Limit(u32),
    /// A goal that cannot be measured, so the layout cannot be compared.
    Goal(u32),
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    MayNotMove,
    TooFar,
    LeavesZone,
    Overlaps,
    TooClose,
    NoRoom,
    NoWay,
    Hidden,
    HiddenInPart,
    TracksClash,
    OutsideWindow,
    TooEarly,
    Unknown,
}
impl Why {
    pub const fn as_str(self) -> &'static str {
        match self {
            Why::MayNotMove => "MAY_NOT_MOVE",
            Why::TooFar => "TOO_FAR",
            Why::LeavesZone => "LEAVES_ZONE",
            Why::Overlaps => "OVERLAPS",
            Why::TooClose => "TOO_CLOSE",
            Why::NoRoom => "NO_ROOM",
            Why::NoWay => "NO_WAY",
            Why::Hidden => "HIDDEN",
            Why::HiddenInPart => "HIDDEN_IN_PART",
            Why::TracksClash => "TRACKS_CLASH",
            Why::OutsideWindow => "OUTSIDE_WINDOW",
            Why::TooEarly => "TOO_EARLY",
            Why::Unknown => "UNKNOWN",
        }
    }
}
#[derive(Clone, Debug, PartialEq)]
pub struct Failure {
    pub of: Of,
    pub why: Why,
    /// What there is and what is needed, in the unit of the limit, where that is a number.
    pub got_and_need: Option<[f64; 2]>,
    pub witnesses: Vec<Witness>,
    pub unknowns: Vec<Unknown>,
}
impl Failure {
    pub fn answer(&self) -> Answer {
        if self.why == Why::Unknown { Answer::Unknown } else { Answer::No }
    }
}
#[derive(Clone, Debug, PartialEq)]
pub struct Checked {
    pub id: String,
    pub moves: Vec<Move>,
    pub failures: Vec<Failure>,
    /// One for each goal, in its unit. `None` where a failure says why.
    pub values: Vec<Option<f64>>,
    /// What limits or bounds the layout, for the limits that it meets.
    pub witnesses: Vec<Witness>,
}
impl Checked {
    pub fn permitted(&self) -> bool {
        self.failures.is_empty()
    }
}

impl Problem {
    /// The rule by the name that the asker knows.
    pub fn rule(&self, of: &Of) -> String {
        let name = |n: &Name| self.plan.name(*n);
        match of {
            Of::Lock(n) => format!("lock:{}", name(n)),
            Of::Freedom(n) => format!("freedom:{}", name(n)),
            Of::Overlap => "no-overlap".into(),
            Of::Clash => "no-clash".into(),
            Of::Limit(i) => self.limits[*i as usize].id.clone(),
            Of::Goal(i) => format!("goal:{}", self.goals[*i as usize].id),
        }
    }
}

/// A cue with the time at which it now starts.
#[derive(Clone, Copy, Debug)]
struct Span {
    start: Option<u64>,
    end: Option<u64>,
}

pub(crate) const TOLERANCE_M: f64 = CONTACT_M;
/// Solids that are named for one limit about sight. After that, one for each point.
pub(crate) const MAX_OCCLUDERS: usize = 1000;
/// Solids that are named for one goal about sight. A search keeps them for every layout.
const MAX_IN_GOAL: usize = 100;

#[derive(Debug)]
pub struct Checker<'a> {
    problem: &'a Problem,
    edges: Vec<Edge>,
    /// Some door was not measured.
    vague: bool,
    movable: Vec<u32>,
    beside: Vec<f64>,
    /// By body: what stands in its way without the movable objects.
    fields: Vec<(Footprint, [Fields; 3])>,
}
impl<'a> Checker<'a> {
    /// Refuses a problem that contradicts itself.
    pub fn new(problem: &'a Problem) -> Result<Checker<'a>> {
        problem.validate()?;
        let slides = |f: &Freedom| matches!(f, Freedom::Slide { .. }).then(|| f.name());
        let movable = problem
            .freedoms
            .iter()
            .filter_map(slides)
            .filter_map(|n| if let Name::Solid(i) = n { Some(i) } else { None });
        Ok(Checker {
            problem,
            edges: boundaries(&problem.plan),
            vague: problem.plan.doors.iter().any(|d| !d.measured),
            movable: movable.collect(),
            beside: open_beside(&problem.plan),
            fields: vec![],
        })
    }
    pub(crate) fn any_way(
        &mut self,
        bodies: &[Body],
        without: &[u32],
        [from, to]: [P2; 2],
        f: &Footprint,
        work: &mut Work,
    ) -> Result<Claim> {
        let at = match self.fields.iter().position(|(o, _)| o == f) {
            Some(i) => i,
            None => {
                self.fields.push((*f, Default::default()));
                self.fields.len() - 1
            }
        };
        work.take((bodies.len() + self.edges.len()) as u64)?;
        let around = obstacles(bodies, without, &self.edges, self.vague, f);
        let ask =
            Ask { plan: &self.problem.plan, bodies, movable: &self.movable, beside: &self.beside, from, to, f: *f };
        ask.any_way(&around, &mut self.fields[at].1, work)
    }
    pub(crate) fn along(
        &self,
        bodies: &[Body],
        without: &[u32],
        route: u32,
        f: &Footprint,
        work: &mut Work,
    ) -> Result<Claim> {
        work.take((bodies.len() + self.edges.len()) as u64)?;
        let around = obstacles(bodies, without, &self.edges, self.vague, f);
        along_route(&self.problem.plan, bodies, &around, &self.problem.plan.routes[route as usize], f, work)
    }

    pub fn check(&mut self, raw: &[Move], work: &mut Work) -> Result<Checked> {
        let (problem, plan) = (self.problem, &self.problem.plan);
        let moves = tidy(plan, raw);
        work.take((1 + plan.bodies.len() + problem.limits.len() + problem.goals.len()) as u64)?;
        let mut bodies = plan.bodies.clone();
        let mut spans: Vec<Span> =
            plan.input.cues.iter().map(|c| Span { start: c.start, end: c.start.map(|s| s + c.ticks) }).collect();
        let mut out = Checked { id: id_of(plan, &moves), moves, failures: vec![], values: vec![], witnesses: vec![] };
        let moves = &out.moves;
        let mut failures: Vec<Failure> = Vec::new();
        let mut fail = |of, why, got_and_need, witnesses, unknowns| {
            failures.push(Failure { of, why, got_and_need, witnesses, unknowns })
        };

        for m in moves {
            match m {
                Move::Slide { object, by } if (*object as usize) < bodies.len() => {
                    let b = &mut bodies[*object as usize];
                    b.outline = b.outline.moved(*by);
                }
                Move::Shift { cue, by } if (*cue as usize) < spans.len() => {
                    let s = &mut spans[*cue as usize];
                    s.start = s.start.and_then(|t| t.checked_add_signed(*by));
                    s.end = s.start.and_then(|t| t.checked_add(plan.input.cues[*cue as usize].ticks));
                }
                _ => {}
            }
        }
        let by = |i: u32| {
            moves
                .iter()
                .find_map(|m| if let Move::Slide { object, by } = m { (*object == i).then_some(*by) } else { None })
        };
        let travel = |target: u32, points: &[P3]| -> Vec<P3> {
            let d = by(target).unwrap_or([0.0; 2]);
            points.iter().map(|p| if d == [0.0; 2] { *p } else { [p[0] + d[0], p[1], p[2] + d[1]] }).collect()
        };
        let unsized_ = |ids: &[u32]| -> Vec<Unknown> {
            let vague = ids.iter().filter(|i| !bodies[**i as usize].measured);
            vague.map(|i| Unknown { code: UnknownCode::UnmeasuredSize, about: Some(Name::Solid(*i)) }).collect()
        };

        for m in moves {
            match m {
                Move::Slide { object, by } => {
                    let me = Name::Solid(*object);
                    let free = problem.freedoms.iter().find_map(|f| match f {
                        Freedom::Slide { object: o, zone, max_move } if o == object => Some((zone, max_move)),
                        _ => None,
                    });
                    let Some((b, (zone, reach))) = bodies.get(*object as usize).filter(|b| !b.locked).zip(free) else {
                        fail(Of::Lock(me), Why::MayNotMove, None, vec![], vec![]);
                        continue;
                    };
                    let far = distance(*by, [0.0; 2]);
                    if far > reach + TOLERANCE_M {
                        fail(Of::Freedom(me), Why::TooFar, Some([far, *reach]), vec![], vec![]);
                    }
                    let vague = unsized_(&[*object]);
                    work.take(pairs(&b.outline, zone))?;
                    if !vague.is_empty() {
                        fail(Of::Freedom(me), Why::Unknown, None, vec![], vague);
                    } else if !b.outline.within(zone) {
                        fail(Of::Freedom(me), Why::LeavesZone, None, vec![], vec![]);
                    }
                    for (i, o) in bodies.iter().enumerate().filter(|(i, _)| *i as u32 != *object) {
                        let other = i as u32;
                        if b.over_or_under(o) {
                            continue;
                        }
                        if (0..2).all(|k| b.outline.min[k] < o.outline.max[k] && o.outline.min[k] < b.outline.max[k]) {
                            work.take(pairs(&b.outline, &o.outline))?;
                        }
                        let vague = unsized_(&[*object, other]);
                        if !vague.is_empty() {
                            fail(Of::Overlap, Why::Unknown, None, vec![], vague);
                        } else if b.outline.overlaps(&o.outline) {
                            let mut names = vec![me, Name::Solid(other)];
                            names.sort_by(|a, b| plan.name(*a).cmp(plan.name(*b)));
                            let w = Witness {
                                kind: WitnessKind::Blocker,
                                names,
                                at: b.outline.centre().to_vec(),
                                spare: None,
                            };
                            fail(Of::Overlap, Why::Overlaps, None, vec![w], vec![]);
                        }
                    }
                }
                Move::Shift { cue, by } => {
                    let me = Name::Cue(*cue);
                    let free = problem.freedoms.iter().find_map(|f| match f {
                        Freedom::Shift { cue: c, earliest, latest } if c == cue => Some((*earliest, *latest)),
                        _ => None,
                    });
                    let old = plan.input.cues.get(*cue as usize).and_then(|c| c.start);
                    let (Some((lo, hi)), Some(old)) = (free, old) else {
                        fail(Of::Lock(me), Why::MayNotMove, None, vec![], vec![]);
                        continue;
                    };
                    let now = spans[*cue as usize].start;
                    if !now.is_some_and(|s| s >= lo && s <= hi) {
                        let edge = if *by < 0 { lo } else { hi };
                        fail(
                            Of::Freedom(me),
                            Why::TooFar,
                            Some([old as f64 + *by as f64, edge as f64]),
                            vec![],
                            vec![],
                        );
                    }
                    for other in (0..spans.len() as u32).filter(|o| o != cue) {
                        if let Some((why, w, u)) = clash(plan, &spans, *cue, other, work)? {
                            fail(Of::Clash, why, None, w, u);
                        }
                    }
                }
            }
        }
        let mut seen: Vec<Witness> = Vec::new();
        for (n, l) in problem.limits.iter().enumerate() {
            let of = Of::Limit(n as u32);
            let mut claim =
                |answer: Answer, no: Why, witnesses: Vec<Witness>, unknowns: Vec<Unknown>, seen: &mut Vec<Witness>| {
                    match answer {
                        Answer::Yes => seen.extend(witnesses),
                        Answer::No => fail(of, no, None, witnesses, unknowns),
                        Answer::Partial => fail(of, Why::HiddenInPart, None, witnesses, unknowns),
                        Answer::Unknown => fail(of, Why::Unknown, None, witnesses, unknowns),
                    }
                };
            match &l.kind {
                LimitKind::Zone { object, zone } => {
                    let vague = unsized_(&[*object]);
                    work.take(pairs(&bodies[*object as usize].outline, zone))?;
                    if !vague.is_empty() {
                        fail(of, Why::Unknown, None, vec![], vague);
                    } else if !bodies[*object as usize].outline.within(zone) {
                        fail(of, Why::LeavesZone, None, vec![], vec![]);
                    }
                }
                LimitKind::Separation { objects: [a, b], min } => {
                    let vague = unsized_(&[*a, *b]);
                    work.take(pairs(&bodies[*a as usize].outline, &bodies[*b as usize].outline))?;
                    let gap = bodies[*a as usize].outline.gap(&bodies[*b as usize].outline);
                    if !vague.is_empty() {
                        fail(of, Why::Unknown, None, vec![], vague);
                    } else if gap < min - TOLERANCE_M {
                        let w = Witness {
                            kind: WitnessKind::Bottleneck,
                            names: vec![Name::Solid(*a), Name::Solid(*b)],
                            at: vec![],
                            spare: Some(gap - min),
                        };
                        fail(of, Why::TooClose, Some([gap, *min]), vec![w], vec![]);
                    }
                }
                LimitKind::Passage { from, to, body } => {
                    let c = self.any_way(&bodies, &[], [*from, *to], body, work)?;
                    claim(c.answer, Why::NoWay, c.witnesses, c.unknowns, &mut seen);
                }
                LimitKind::Route { route, body } => {
                    let c = self.along(&bodies, &[], *route, body, work)?;
                    claim(c.answer, Why::NoRoom, c.witnesses, c.unknowns, &mut seen);
                }
                LimitKind::Visible { eye, target, points } => {
                    let c =
                        visibility(plan, &bodies, &[], *eye, *target, &travel(*target, points), MAX_OCCLUDERS, work)?;
                    claim(c.answer, Why::Hidden, c.witnesses, c.unknowns, &mut seen);
                }
                LimitKind::Window { cue, from, to } => match spans[*cue as usize] {
                    Span { start: Some(s), end: Some(e) } if s >= *from && e <= *to => {}
                    Span { start: Some(s), end: Some(e) } => {
                        let pair = if s < *from { [s, *from] } else { [e, *to] };
                        fail(of, Why::OutsideWindow, Some(pair.map(|x| x as f64)), vec![], vec![]);
                    }
                    _ => fail(of, Why::Unknown, None, vec![], vec![waits(*cue)]),
                },
                LimitKind::After { first, then, gap } => {
                    match (spans[*first as usize].end, spans[*then as usize].start) {
                        (Some(end), Some(start)) if end.checked_add(*gap).is_some_and(|e| start >= e) => {}
                        (Some(end), Some(start)) => {
                            let w = Witness {
                                kind: WitnessKind::Clash,
                                names: vec![Name::Cue(*first), Name::Cue(*then)],
                                at: vec![],
                                spare: None,
                            };
                            fail(of, Why::TooEarly, Some([start as f64 - end as f64, *gap as f64]), vec![w], vec![]);
                        }
                        (None, _) => fail(of, Why::Unknown, None, vec![], vec![waits(*first)]),
                        _ => fail(of, Why::Unknown, None, vec![], vec![waits(*then)]),
                    }
                }
                LimitKind::NoClash { cues } => {
                    for (i, a) in cues.iter().enumerate() {
                        for b in &cues[i + 1..] {
                            if let Some((why, w, u)) = clash(plan, &spans, *a, *b, work)? {
                                fail(of, why, None, w, u);
                            }
                        }
                    }
                }
            }
        }
        let mut values = Vec::with_capacity(problem.goals.len());
        for (n, g) in problem.goals.iter().enumerate() {
            let mut lost = |witnesses: Vec<Witness>, unknowns: Vec<Unknown>| {
                fail(Of::Goal(n as u32), Why::Unknown, None, witnesses, unknowns);
                None
            };
            let mid = |o: &u32| bodies[*o as usize].outline.centre();
            values.push(match &g.kind {
                GoalKind::Movement => Some(
                    moves
                        .iter()
                        .map(|m| if let Move::Slide { by, .. } = m { distance(*by, [0.0; 2]) } else { 0.0 })
                        .sum(),
                ),
                GoalKind::Retiming => Some(
                    moves
                        .iter()
                        .map(|m| if let Move::Shift { by, .. } = m { by.unsigned_abs() as f64 } else { 0.0 })
                        .sum(),
                ),
                GoalKind::Placement { object, at } => Some(distance(mid(object), *at)),
                GoalKind::ViewingDistance { object, eye, preferred } => {
                    Some((distance(mid(object), *eye) - preferred).abs())
                }
                GoalKind::PathLength { from, to, body } => {
                    let c = self.any_way(&bodies, &[], [*from, *to], body, work)?;
                    if c.answer == Answer::Yes {
                        seen.extend(c.witnesses);
                        Some(length(&c.path))
                    } else {
                        lost(c.witnesses, c.unknowns)
                    }
                }
                GoalKind::VisibleShare { eyes, target, points } => {
                    let points = travel(*target, points);
                    let mut spare = MAX_IN_GOAL;
                    let mut lines: Vec<Sight> = Vec::with_capacity(eyes.len() * points.len());
                    for eye in eyes {
                        for p in &points {
                            lines.push(visibility(plan, &bodies, &[], *eye, *target, &[*p], spare, work)?);
                            spare -= spare.min(lines[lines.len() - 1].witnesses.len());
                        }
                    }
                    if lines.iter().any(|l| l.answer == Answer::Unknown) {
                        let all: BTreeSet<Unknown> = lines.into_iter().flat_map(|l| l.unknowns).collect();
                        lost(vec![], all.into_iter().collect())
                    } else {
                        let yes = lines.iter().filter(|l| l.answer == Answer::Yes).count();
                        let share = yes as f64 / lines.len() as f64;
                        seen.extend(lines.into_iter().flat_map(|l| l.witnesses).take(MAX_IN_GOAL));
                        Some(share)
                    }
                }
            });
        }
        (out.failures, out.values, out.witnesses) = (failures, values, seen);
        Ok(out)
    }
}
fn waits(cue: u32) -> Unknown {
    Unknown { code: UnknownCode::WaitingCue, about: Some(Name::Cue(cue)) }
}
type Broken = (Why, Vec<Witness>, Vec<Unknown>);
/// Two cues that change one track at the same time. One that ends when the other starts does not.
fn clash(plan: &Plan, spans: &[Span], a: u32, b: u32, work: &mut Work) -> Result<Option<Broken>> {
    if !share_track(plan, a, b, work)? {
        return Ok(None);
    }
    let (s, t) = (spans[a as usize], spans[b as usize]);
    let (Some(s0), Some(s1), Some(t0), Some(t1)) = (s.start, s.end, t.start, t.end) else {
        let late = [(a, s), (b, t)].into_iter().filter(|(_, s)| s.start.is_none()).map(|(c, _)| waits(c));
        return Ok(Some((Why::Unknown, vec![], late.collect())));
    };
    // One without a length still sets its track at that tick.
    let meet = (s0 < t1 && t0 < s1) || (s0 == t0);
    let names = vec![Name::Cue(a.min(b)), Name::Cue(a.max(b))];
    let w = Witness { kind: WitnessKind::Clash, names, at: vec![], spare: None };
    Ok(meet.then(|| (Why::TracksClash, vec![w], vec![])))
}
pub(crate) fn share_track(plan: &Plan, a: u32, b: u32, work: &mut Work) -> Result<bool> {
    let (mut a, mut b) = (&plan.tracks[a as usize][..], &plan.tracks[b as usize][..]);
    work.take((1 + a.len() + b.len()) as u64)?;
    while let ([x, rest @ ..], [y, others @ ..]) = (a, b) {
        match x.cmp(y) {
            Ordering::Less => a = rest,
            Ordering::Greater => b = others,
            Ordering::Equal => return Ok(true),
        }
    }
    Ok(false)
}
/// Steps for comparing every edge of one with every edge of the other.
pub(crate) fn pairs(a: &Polygon, b: &Polygon) -> u64 {
    (a.points().len() * b.points().len()) as u64
}
impl Freedom {
    pub(crate) fn name(&self) -> Name {
        match self {
            Freedom::Slide { object, .. } => Name::Solid(*object),
            Freedom::Shift { cue, .. } => Name::Cue(*cue),
        }
    }
}
