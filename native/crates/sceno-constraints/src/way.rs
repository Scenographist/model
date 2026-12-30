//! Does a body fit, along a drawn route or by any way at all?
//!
//! The body is an upright cylinder. It fits along a leg if every obstacle keeps its distance from the whole leg.
//!
//! Yes: a search on a grid proposes a way and the sweep of the legs accepts it. The search is never believed on its
//! own. No: the free distance changes by at most the distance moved, and every point of a cell is within half a
//! diagonal of its centre. So a way with room `r` stays in cells whose centre has at least `r` minus half a diagonal.
//! If those cells do not join the two ends, there is no way. Neither: the cells are made smaller, up to a number of
//! cells, and then the answer is unknown.

use crate::plan::{Answer, Body, Door, Name, Plan, Unknown, UnknownCode, Witness, WitnessKind};
use sceno_geometry::Location;
use sceno_geometry::polygon::{distance, point_segment, segment_segment};
use sceno_types::{Error, P2, Result, Work, reserve};
use std::cmp::Reverse;
use std::collections::BinaryHeap;

/// An upright cylinder that moves.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Footprint {
    pub diameter: f64,
    /// More room that is needed on every side.
    pub margin: f64,
    /// `None` is not known, so nothing is assumed to pass overhead.
    pub height: Option<f64>,
}
impl Footprint {
    fn radius(&self) -> f64 {
        self.diameter / 2.0
    }
    fn need(&self) -> f64 {
        self.radius() + self.margin
    }
    pub(crate) fn validate(&self) -> Result<()> {
        let ok = |x: f64, lo: f64| x.is_finite() && x >= lo && x <= 100.0;
        if ok(self.diameter, 0.01) && ok(self.margin, 0.0) && self.height.is_none_or(|h| h > 0.0 && ok(h, 0.0)) {
            return Ok(());
        }
        Err(Error::malformed("a body is 0.01 to 100 m wide, with a margin of zero or more and a height above zero"))
    }
}

/// Distances nearer than this to what is needed are contact, not a decision.
pub(crate) const CONTACT_M: f64 = 1e-9;
/// Room for rounding. It can only weaken a claim.
const SLACK: f64 = 1e-9;
const HALF_DIAGONAL: f64 = std::f64::consts::FRAC_1_SQRT_2;
/// Corners of a turned and rounded room are this near to a straight line.
const STRAIGHT_M: f64 = 1e-3;
const MAX_CELLS: f64 = 40_000.0;
const MAX_GAPS: usize = 500;

#[derive(Clone, Copy, Debug)]
enum Shape<'a> {
    Solid(&'a Body),
    Edge(P2, P2),
}
#[derive(Clone, Copy, Debug)]
pub(crate) struct Obstacle<'a> {
    name: Name,
    shape: Shape<'a>,
    min: P2,
    max: P2,
    /// False if it might be overhead, or larger or smaller than drawn.
    certain: bool,
    /// Stays wherever a door is that nobody measured.
    stays: bool,
}
impl Obstacle<'_> {
    fn leg_distance(&self, a: P2, b: P2) -> (f64, P2) {
        match self.shape {
            Shape::Solid(s) => s.outline.segment_distance(a, b),
            Shape::Edge(c, d) => segment_segment(a, b, c, d),
        }
    }
    fn point_distance(&self, p: P2) -> f64 {
        match self.shape {
            Shape::Solid(s) => s.outline.distance(p),
            Shape::Edge(c, d) => point_segment(p, c, d).0,
        }
    }
    fn size(&self) -> u64 {
        match self.shape {
            Shape::Solid(s) => s.outline.points().len() as u64,
            Shape::Edge(..) => 1,
        }
    }
    fn corners(&self) -> Vec<P2> {
        match self.shape {
            Shape::Solid(s) => s.outline.points().to_vec(),
            Shape::Edge(c, d) => vec![c, d],
        }
    }
    /// The nearest point of its outline.
    fn nearest(&self, p: P2) -> (f64, P2) {
        let less = |m: (f64, P2), x: (f64, P2)| if x.0 < m.0 { x } else { m };
        match self.shape {
            Shape::Solid(s) => s.outline.edges().map(|(c, d)| point_segment(p, c, d)).fold((f64::INFINITY, p), less),
            Shape::Edge(c, d) => point_segment(p, c, d),
        }
    }
    /// The box around it is farther than `r` from the box around the leg.
    fn beyond(&self, a: P2, b: P2, r: f64) -> bool {
        (0..2).any(|k| a[k].max(b[k]) < self.min[k] - r || a[k].min(b[k]) > self.max[k] + r)
    }
}

/// How far each side of a door is from a boundary that stays: 0, unless another door takes over there.
pub(crate) fn open_beside(plan: &Plan) -> Vec<f64> {
    let mut out = vec![[f64::INFINITY; 2]; plan.doors.len()];
    for (r, room) in plan.rooms.iter().enumerate() {
        let (ids, doors): (Vec<usize>, Vec<&Door>) =
            plan.doors.iter().enumerate().filter(|(_, d)| d.rooms.contains(&(r as u32))).unzip();
        let jambs: Vec<_> = doors.iter().map(|d| d.jambs).collect();
        for (a, b) in room.edges() {
            for (p, q) in cut(a, b, &jambs) {
                for (i, d) in ids.iter().zip(&doors) {
                    for (least, j) in out[*i].iter_mut().zip(d.jambs) {
                        *least = least.min(point_segment(j, p, q).0);
                    }
                }
            }
        }
    }
    out.into_iter().map(|[a, b]| a.max(b)).collect()
}
/// A piece of the edge of a room.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Edge {
    room: u32,
    ends: [P2; 2],
    /// No door that nobody measured can be in it.
    stays: bool,
}
/// Which edges of a room can hold a door that is drawn here: the one that it is drawn on, and on over corners in the
/// middle of a straight wall, as `sharedWall` in `src/spatial/routes`.
fn may_hold(ring: &[P2], jambs: &[P2; 2], out: &mut [bool]) {
    let n = ring.len();
    let off = |p: P2, a: P2, b: P2| point_segment(p, a, b).0;
    let reach = |i: usize| jambs.iter().fold(0.0f64, |m, j| m.max(off(*j, ring[i], ring[(i + 1) % n])));
    let Some(on) = (0..n).min_by(|a, b| reach(*a).total_cmp(&reach(*b))) else { return };
    // `first` and `count` edges from there.
    let straight = |first: usize, count: usize| {
        let at = |k: usize| ring[(first + k) % n];
        count < n && (1..count).all(|k| off(at(k), at(0), at(count)) <= STRAIGHT_M)
    };
    let (mut first, mut count) = (on, 1);
    while straight(first, count + 1) {
        count += 1;
    }
    while straight((first + n - 1) % n, count + 1) {
        (first, count) = ((first + n - 1) % n, count + 1);
    }
    (0..count).for_each(|k| out[(first + k) % n] = true);
}
/// The edges of rooms without the doors in them. An unmeasured door counts as shut.
pub(crate) fn boundaries(plan: &Plan) -> Vec<Edge> {
    let mut out = Vec::new();
    for (r, room) in plan.rooms.iter().enumerate() {
        let mut open = vec![false; room.points().len()];
        for d in plan.doors.iter().filter(|d| !d.measured && d.rooms.contains(&(r as u32))) {
            may_hold(room.points(), &d.jambs, &mut open);
        }
        let doors: Vec<_> =
            plan.doors.iter().filter(|d| d.measured && d.rooms.contains(&(r as u32))).map(|d| d.jambs).collect();
        for ((a, b), open) in room.edges().zip(&open) {
            for (p, q) in cut(a, b, &doors) {
                out.push(Edge { room: r as u32, ends: [p, q], stays: !open });
            }
        }
    }
    out
}
fn cut(a: P2, b: P2, doors: &[[P2; 2]]) -> Vec<(P2, P2)> {
    let d = [b[0] - a[0], b[1] - a[1]];
    let l2 = d[0] * d[0] + d[1] * d[1];
    let t = |p: P2| ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2;
    let mut spans: Vec<(f64, P2, f64, P2)> = Vec::new();
    for [p, q] in doors {
        let (x, y) = (t(*p), t(*q));
        let (x, p, y, q) = if x < y { (x, *p, y, *q) } else { (y, *q, x, *p) };
        // The door has to run along this edge, and the part of the edge that it covers has to lie on it.
        let along = (y - x) * l2.sqrt() >= 0.9 * distance(p, q);
        let on = |k: f64| {
            let c = k.clamp(0.0, 1.0);
            point_segment([a[0] + c * d[0], a[1] + c * d[1]], p, q).0 <= STRAIGHT_M
        };
        if along && on(x) && on(y) && y > 0.0 && x < 1.0 {
            spans.push((x, p, y, q));
        }
    }
    spans.sort_by(|x, y| x.0.total_cmp(&y.0));
    let (mut out, mut from) = (Vec::new(), Some(a));
    for (x, p, y, q) in spans {
        let Some(f) = from else { break };
        if x > 0.0 && x > t(f) {
            out.push((f, p));
        }
        if y > t(f) {
            from = (y < 1.0).then_some(q);
        }
    }
    out.extend(from.map(|f| (f, b)));
    out
}

/// What stands in the way of a body of this height. `vague`: some door was not measured, and can be in any wall.
pub(crate) fn obstacles<'a>(
    bodies: &'a [Body],
    without: &[u32],
    edges: &[Edge],
    vague: bool,
    f: &Footprint,
) -> Vec<Obstacle<'a>> {
    let mut out = Vec::with_capacity(bodies.len() + edges.len());
    for (i, s) in bodies.iter().enumerate().filter(|(i, _)| !without.contains(&(*i as u32))) {
        let blocks = match (s.base, f.height) {
            // A floor or a carpet: the body stands on 0.
            _ if s.top.is_some_and(|t| t <= 0.0) => Some(false),
            (None, _) => s.wall.then_some(true),
            (Some(b), _) if b <= 0.0 => Some(true),
            (_, None) => None,
            (Some(b), Some(h)) => Some(b < h),
        };
        if blocks != Some(false) {
            let certain = blocks == Some(true) && s.measured;
            let (min, max) = (s.outline.min, s.outline.max);
            out.push(Obstacle {
                name: Name::Solid(i as u32),
                shape: Shape::Solid(s),
                min,
                max,
                certain,
                stays: !(s.wall && vague),
            });
        }
    }
    for Edge { room, ends: [a, b], stays } in edges {
        let (min, max) = ([0, 1].map(|k| a[k].min(b[k])), [0, 1].map(|k| a[k].max(b[k])));
        out.push(Obstacle {
            name: Name::Room(*room),
            shape: Shape::Edge(*a, *b),
            min,
            max,
            certain: true,
            stays: *stays,
        });
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Fit {
    Clear,
    Blocked,
    /// Touches exactly.
    Contact,
    /// Blocked only by what is not certain.
    Uncertain,
}
#[derive(Clone, Copy, Debug)]
struct Near {
    name: Name,
    spare: f64,
    at: P2,
    certain: bool,
    stays: bool,
}
#[derive(Clone, Debug)]
struct Swept {
    fit: Fit,
    tightest: Option<Near>,
    blockers: Vec<Near>,
}
fn legs(path: &[P2]) -> impl Iterator<Item = (P2, P2)> + '_ {
    (0..path.len().max(2) - 1).map(|i| (path[i], path[(i + 1).min(path.len() - 1)]))
}
fn sweep(path: &[P2], f: &Footprint, around: &[Obstacle], work: &mut Work) -> Result<Swept> {
    let mut all: Vec<Near> = Vec::new();
    let mut tightest: Option<Near> = None;
    for o in around {
        let mut best: Option<(f64, P2)> = None;
        let (mut steps, corners) = (path.len() as u64, o.size());
        for (a, b) in legs(path) {
            // Nothing farther than the tightest so far and than what is needed can matter.
            let reach = tightest.map_or(f64::INFINITY, |t| (t.spare + f.radius()).max(f.need()) + CONTACT_M);
            if o.beyond(a, b, reach) {
                continue;
            }
            steps += corners;
            let d = o.leg_distance(a, b);
            if best.is_none_or(|b| d.0 < b.0) {
                best = Some(d);
            }
        }
        work.take(steps)?;
        let Some((d, at)) = best else { continue };
        let near = Near { name: o.name, spare: d - f.radius(), at, certain: o.certain, stays: o.stays };
        if tightest.is_none_or(|t| (near.spare, near.name) < (t.spare, t.name)) {
            tightest = Some(near);
        }
        if near.spare < f.margin - CONTACT_M || (f.margin == 0.0 && near.spare <= CONTACT_M) {
            all.push(near);
        }
    }
    all.sort_by(|a, b| a.spare.total_cmp(&b.spare).then(a.name.cmp(&b.name)));
    all.dedup_by_key(|n| n.name);
    let sure = |n: &&Near| n.certain;
    let fit = match () {
        _ if all.iter().filter(sure).any(|n| n.spare < f.margin - CONTACT_M) => Fit::Blocked,
        _ if all.is_empty() => Fit::Clear,
        _ if all.iter().any(|n| n.certain) => Fit::Contact,
        _ => Fit::Uncertain,
    };
    Ok(Swept { fit, tightest, blockers: all })
}

#[derive(Clone, Debug)]
pub(crate) struct Claim {
    pub answer: Answer,
    pub witnesses: Vec<Witness>,
    pub unknowns: Vec<Unknown>,
    /// The way that was found, for a yes.
    pub path: Vec<P2>,
}
impl Claim {
    fn no(witnesses: Vec<Witness>) -> Claim {
        Claim { answer: Answer::No, witnesses, unknowns: vec![], path: vec![] }
    }
}
fn witness(kind: WitnessKind, n: &Near) -> Witness {
    Witness { kind, names: vec![n.name], at: n.at.to_vec(), spare: Some(n.spare) }
}
fn doubt(n: &Near, bodies: &[Body]) -> Unknown {
    let code = match n.name {
        _ if n.certain => UnknownCode::FlushContact,
        Name::Solid(i) if !bodies[i as usize].measured => UnknownCode::UnmeasuredSize,
        _ => UnknownCode::UnknownHeight,
    };
    Unknown { code, about: Some(n.name) }
}
/// What makes a yes impossible wherever the way goes: a solid can be larger than its picture.
fn unmeasured(around: &[Obstacle], bodies: &[Body]) -> Vec<Unknown> {
    let vague = |o: &&Obstacle| matches!(o.name, Name::Solid(i) if !bodies[i as usize].measured);
    around.iter().filter(vague).map(|o| Unknown { code: UnknownCode::UnmeasuredSize, about: Some(o.name) }).collect()
}
fn shut_doors(plan: &Plan) -> impl Iterator<Item = Unknown> + '_ {
    let shut = plan.doors.iter().enumerate().filter(|(_, d)| !d.measured);
    shut.map(|(i, _)| Unknown { code: UnknownCode::UnmeasuredPortal, about: Some(Name::Portal(i as u32)) })
}
/// Along a drawn route, exactly as drawn.
pub(crate) fn along_route(
    plan: &Plan,
    bodies: &[Body],
    around: &[Obstacle],
    path: &[P2],
    f: &Footprint,
    work: &mut Work,
) -> Result<Claim> {
    let s = sweep(path, f, around, work)?;
    let sure: Vec<Witness> = (s.blockers.iter())
        .filter(|n| n.certain && n.spare < f.margin - CONTACT_M && n.stays)
        .map(|n| witness(WitnessKind::Blocker, n))
        .collect();
    if s.fit == Fit::Blocked && !sure.is_empty() {
        return Ok(Claim::no(sure));
    }
    let witnesses = s.tightest.iter().map(|n| witness(WitnessKind::Bottleneck, n)).collect();
    let mut unknowns = unmeasured(around, bodies);
    if s.fit == Fit::Clear && unknowns.is_empty() {
        return Ok(Claim { answer: Answer::Yes, witnesses, unknowns, path: path.to_vec() });
    }
    if s.fit != Fit::Clear {
        unknowns.extend(s.blockers.iter().filter(|n| n.stays).map(|n| doubt(n, bodies)));
        if s.blockers.iter().any(|n| !n.stays) {
            unknowns.extend(shut_doors(plan));
        }
    }
    unknowns.sort_unstable();
    unknowns.dedup();
    Ok(Claim { answer: Answer::Unknown, witnesses, unknowns, path: vec![] })
}

/// Free distances at the centres of square cells, up to twice what is needed.
#[derive(Clone, Debug)]
struct Field {
    h: f64,
    nx: usize,
    nz: usize,
    corner: P2,
    cap: f64,
    free: Vec<f64>,
}
impl Field {
    fn centre(&self, i: usize) -> P2 {
        [self.corner[0] + ((i % self.nx) as f64 + 0.5) * self.h, self.corner[1] + ((i / self.nx) as f64 + 0.5) * self.h]
    }
    fn cell(&self, p: P2) -> usize {
        let at = |k: usize, n: usize| (((p[k] - self.corner[k]) / self.h).floor().max(0.0) as usize).min(n - 1);
        at(0, self.nx) + self.nx * at(1, self.nz)
    }
    /// Lowers the distances near an obstacle.
    fn put(&mut self, o: &Obstacle, work: &mut Work) -> Result<()> {
        let range = |k: usize, n: usize| {
            let lo = ((o.min[k] - self.cap - self.corner[k]) / self.h - 1.0).floor().max(0.0) as usize;
            let hi = ((o.max[k] + self.cap - self.corner[k]) / self.h + 1.0).ceil().max(0.0) as usize;
            lo.min(n)..hi.min(n)
        };
        let (xs, zs) = (range(0, self.nx), range(1, self.nz));
        work.take((xs.len() * zs.len()) as u64)?;
        let mut measured = 0;
        for z in zs {
            for x in xs.clone() {
                let i = x + self.nx * z;
                let (p, d) = (self.centre(i), self.free[i]);
                let out = [0, 1].map(|k| (o.min[k] - p[k]).max(p[k] - o.max[k]).max(0.0));
                if out[0] * out[0] + out[1] * out[1] < d * d {
                    measured += o.size();
                    let own = o.point_distance(p);
                    if own < d {
                        self.free[i] = own;
                    }
                }
            }
        }
        work.take(measured)
    }
    fn around(&self, i: usize) -> impl Iterator<Item = (usize, f64)> + '_ {
        let (x, z) = ((i % self.nx) as i64, (i / self.nx) as i64);
        (-1..=1i64).flat_map(move |dz| (-1..=1i64).map(move |dx| (dx, dz))).filter_map(move |(dx, dz)| {
            let (u, v) = (x + dx, z + dz);
            let there = (dx, dz) != (0, 0) && u >= 0 && v >= 0 && u < self.nx as i64 && v < self.nz as i64;
            let len = if dx != 0 && dz != 0 { std::f64::consts::SQRT_2 * self.h } else { self.h };
            there.then(|| ((u + self.nx as i64 * v) as usize, len))
        })
    }
}

/// Fields of everything that never moves, made once for each body and size of cells.
#[derive(Clone, Debug, Default)]
pub(crate) struct Fields(Vec<Field>);

#[derive(Clone, Debug)]
enum Found {
    Path(Vec<P2>, Swept),
    None { at: P2, room: f64, near: Vec<Name> },
    Undecided { at: Option<P2>, near: Vec<Name>, contact: bool },
}

#[derive(Debug)]
pub(crate) struct Ask<'a> {
    pub plan: &'a Plan,
    pub bodies: &'a [Body],
    /// Solids that this problem may move. They are not in the fields.
    pub movable: &'a [u32],
    /// By door, from [`open_beside`].
    pub beside: &'a [f64],
    pub from: P2,
    pub to: P2,
    pub f: Footprint,
}

impl Ask<'_> {
    pub fn any_way(&self, around: &[Obstacle], fields: &mut [Fields; 3], work: &mut Work) -> Result<Claim> {
        let (plan, f) = (self.plan, &self.f);
        for p in [self.from, self.to] {
            let s = sweep(&[p], f, around, work)?;
            let sure: Vec<_> =
                s.blockers.iter().filter(|n| n.certain && n.spare < f.margin - CONTACT_M && n.stays).collect();
            if !sure.is_empty() {
                return Ok(Claim::no(sure.into_iter().map(|n| witness(WitnessKind::Blocker, n)).collect()));
            }
        }
        let (a, b) = (plan.rooms_at(self.from), plan.rooms_at(self.to));
        if !plan.chain(&a, &b, |_| true) {
            let names = a.iter().chain(&b).map(|r| Name::Room(*r)).collect();
            return Ok(Claim::no(vec![Witness { kind: WitnessKind::MissingLink, names, at: vec![], spare: None }]));
        }
        // Exact and without a grid: a disc whose middle crosses a door narrower than itself overlaps what is beside it.
        let narrow = |i: usize| self.narrow(i);
        if !plan.chain(&a, &b, |i| !narrow(i)) {
            work.take((plan.doors.len() * plan.rooms.len()) as u64)?;
            let doors = (0..plan.doors.len()).filter(|i| narrow(*i) && plan.chain(&a, &b, |j| j == *i || !narrow(j)));
            let mut doors: Vec<usize> = doors.collect();
            if doors.is_empty() {
                // No single one of them would do. All are named.
                doors = (0..plan.doors.len()).filter(|i| narrow(*i)).collect();
            }
            return Ok(Claim::no(doors.into_iter().map(|i| self.too_narrow(i)).collect()));
        }
        let mut unknowns = unmeasured(around, self.bodies);
        let sure = self.search(around, &mut fields[0], work)?;
        if let Found::Path(path, s) = &sure
            && unknowns.is_empty()
        {
            let witnesses = s.tightest.iter().map(|n| witness(WitnessKind::Bottleneck, n)).collect();
            return Ok(Claim { answer: Answer::Yes, witnesses, unknowns, path: path.clone() });
        }
        // A no has to hold without everything that is not certain.
        let certain: Vec<Obstacle> = around.iter().filter(|o| o.certain).copied().collect();
        let least =
            if certain.len() < around.len() { self.search(&certain, &mut fields[1], work)? } else { sure.clone() };
        let shut = plan.doors.iter().any(|d| !d.measured);
        if let Found::None { .. } = &least {
            // With such a door anywhere on its wall and as wide as that, and without any wall that is drawn.
            let open = if shut {
                let stays: Vec<Obstacle> = certain.iter().filter(|o| o.stays).copied().collect();
                self.search(&stays, &mut fields[2], work)?
            } else {
                least.clone()
            };
            if let Found::None { at, room, near } = &open {
                let mut out: Vec<Witness> = (0..plan.doors.len())
                    .filter(|i| {
                        self.narrow(*i)
                            && distance(plan.doors[*i].centre(), *at) <= plan.doors[*i].width() / 2.0 + 2.0 * f.need()
                    })
                    .map(|i| self.too_narrow(i))
                    .collect();
                out.push(Witness {
                    kind: WitnessKind::Blocker,
                    names: near.clone(),
                    at: at.to_vec(),
                    spare: Some(room - f.radius()),
                });
                return Ok(Claim::no(out));
            }
            unknowns.extend(shut_doors(plan));
        } else if certain.len() < around.len() {
            unknowns.extend(
                around
                    .iter()
                    .filter(|o| !o.certain && matches!(o.name, Name::Solid(i) if self.bodies[i as usize].measured))
                    .map(|o| Unknown { code: UnknownCode::UnknownHeight, about: Some(o.name) }),
            );
        }
        let mut witnesses = vec![];
        if let Found::Undecided { at, near, contact } = &sure {
            match contact {
                true => {
                    unknowns.extend(near.iter().map(|n| Unknown { code: UnknownCode::FlushContact, about: Some(*n) }))
                }
                false => unknowns.push(Unknown { code: UnknownCode::SearchExhausted, about: None }),
            }
            witnesses.extend(at.map(|at| Witness {
                kind: WitnessKind::Bottleneck,
                names: near.clone(),
                at: at.to_vec(),
                spare: None,
            }));
        }
        unknowns.sort_unstable();
        unknowns.dedup();
        Ok(Claim { answer: Answer::Unknown, witnesses, unknowns, path: vec![] })
    }
    fn narrow(&self, i: usize) -> bool {
        let d = &self.plan.doors[i];
        d.measured && d.width() / 2.0 + self.beside[i] < self.f.need() - CONTACT_M
    }
    fn too_narrow(&self, i: usize) -> Witness {
        let d = &self.plan.doors[i];
        Witness {
            kind: WitnessKind::Portal,
            names: vec![Name::Portal(i as u32)],
            at: d.centre().to_vec(),
            spare: Some(d.width() / 2.0 - self.f.radius()),
        }
    }
    fn leg_clear(&self, a: P2, b: P2, around: &[Obstacle]) -> bool {
        let r = self.f.need();
        around.iter().all(|o| o.beyond(a, b, r) || o.leg_distance(a, b).0 >= r)
    }
    fn search(&self, around: &[Obstacle], fields: &mut Fields, work: &mut Work) -> Result<Found> {
        let mut contact: Option<Swept> = None;
        let mut accept = |path: Vec<P2>, work: &mut Work| -> Result<Option<Found>> {
            let s = sweep(&path, &self.f, around, work)?;
            if s.blockers.is_empty() {
                return Ok(Some(Found::Path(path, s)));
            }
            if s.fit == Fit::Contact {
                contact = Some(s);
            }
            Ok(None)
        };
        if let Some(found) = accept(vec![self.from, self.to], work)? {
            return Ok(found);
        }
        let r = self.f.need();
        let hull = self.plan.rooms.iter().fold((self.from, self.from), |(lo, hi), p| {
            ([0, 1].map(|k| lo[k].min(p.min[k])), [0, 1].map(|k| hi[k].max(p.max[k])))
        });
        let corner = hull.0.map(|x| x - r);
        let wide = [0, 1].map(|k| hull.1[k] + r - corner[k]);
        let least = (wide[0] * wide[1] / MAX_CELLS).sqrt();
        let mut h = (r / 2.0).max(least);
        let doors: Vec<(usize, [P2; 2])> = self.plan.doors.iter().map(|d| d.jambs).enumerate().collect();
        for level in 0.. {
            let moving = |o: &&Obstacle| matches!(o.name, Name::Solid(i) if self.movable.contains(&i));
            if fields.0.len() <= level {
                let [nx, nz] = wide.map(|w| (w / h).ceil().max(1.0) as usize);
                let mut free = reserve(nx * nz, "cells")?;
                free.resize(nx * nz, 2.0 * r);
                let mut field = Field { h, nx, nz, corner, cap: 2.0 * r, free };
                around.iter().filter(|o| !moving(o)).try_for_each(|o| field.put(o, work))?;
                fields.0.push(field);
            }
            let mut field = fields.0[level].clone();
            around.iter().filter(moving).try_for_each(|o| field.put(o, work))?;
            work.take(field.free.len() as u64)?;
            if let Some((at, room)) = self.cut_off(&field) {
                let mut near: Vec<(f64, Name)> =
                    around.iter().map(|o| (o.point_distance(at), o.name)).filter(|x| x.0 <= r + h).collect();
                near.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
                let mut names: Vec<Name> = Vec::new();
                near.into_iter().for_each(|(_, n)| {
                    if !names.contains(&n) {
                        names.push(n)
                    }
                });
                return Ok(Found::None { at, room, near: names });
            }
            let next = h / 2.0;
            if let Some(path) = self.shortest(&field, around, &doors, work)?
                && let Some(found) = accept(path, work)?
            {
                return Ok(found);
            }
            if next < least {
                // The cells are as small as they get. Gaps that they can miss get points of their own.
                let mut narrow = doors.clone();
                self.gaps(around, 4.0 * h, &mut narrow, work)?;
                if let Some(path) = self.shortest(&field, around, &narrow, work)?
                    && let Some(found) = accept(path, work)?
                {
                    return Ok(found);
                }
                break;
            }
            h = next;
        }
        Ok(match contact {
            Some(s) => Found::Undecided {
                at: s.tightest.map(|n| n.at),
                near: s.blockers.iter().map(|n| n.name).collect(),
                contact: true,
            },
            None => Found::Undecided { at: None, near: vec![], contact: false },
        })
    }
    /// Pairs of points of two obstacles between which the body fits with less than `more` to spare, from each corner.
    fn gaps(&self, around: &[Obstacle], more: f64, out: &mut Vec<(usize, [P2; 2])>, work: &mut Work) -> Result<()> {
        let need = 2.0 * self.f.need();
        let mut group = self.plan.doors.len();
        for (i, a) in around.iter().enumerate() {
            work.take((around.len() - i) as u64)?;
            for b in around[i + 1..].iter().filter(|b| !b.beyond(a.min, a.max, need + more)) {
                let mut pair = |a: &Obstacle, b: &Obstacle| {
                    for p in a.corners() {
                        let (d, q) = b.nearest(p);
                        if d >= need && d <= need + more && out.len() < MAX_GAPS {
                            out.push((group, [p, q]));
                        }
                    }
                };
                pair(a, b);
                pair(b, a);
                group += 1;
            }
        }
        Ok(())
    }
    /// The tightest place of the best way, and the most room that there can be, if that is too little.
    fn cut_off(&self, f: &Field) -> Option<(P2, f64)> {
        let more = f.h * HALF_DIAGONAL + SLACK;
        let (start, goal) = (f.cell(self.from), f.cell(self.to));
        let mut seen = vec![false; f.free.len()];
        let mut queue = vec![start];
        seen[start] = true;
        while let Some(i) = queue.pop() {
            if i == goal {
                return None;
            }
            for (j, _) in f.around(i) {
                if !seen[j] && f.free[j] + more >= self.f.need() {
                    seen[j] = true;
                    queue.push(j);
                }
            }
        }
        // The chain whose tightest cell is as open as can be: always on to the most open cell that was met.
        let mut best = vec![-1.0f64; f.free.len()];
        let mut tight = vec![start; f.free.len()];
        best[start] = f.free[start];
        let mut heap = BinaryHeap::from([(best[start].to_bits(), Reverse(start))]);
        while let Some((_, Reverse(i))) = heap.pop() {
            if i == goal {
                break;
            }
            for (j, _) in f.around(i) {
                let (room, at) = if f.free[j] < best[i] { (f.free[j], j) } else { (best[i], tight[i]) };
                if room > best[j] {
                    (best[j], tight[j]) = (room, at);
                    heap.push((room.to_bits(), Reverse(j)));
                }
            }
        }
        Some((f.centre(tight[goal]), best[goal] + more))
    }
    /// The shortest way over cells with room, and square through the middle of narrow places. Then corners that are not
    /// needed go.
    fn shortest(
        &self,
        f: &Field,
        around: &[Obstacle],
        narrow: &[(usize, [P2; 2])],
        work: &mut Work,
    ) -> Result<Option<Vec<P2>>> {
        let (n, r) = (f.free.len(), self.f.need());
        // After the cells: start, goal, and five points for each narrow place. Those of one group join each other.
        let mut extra = vec![(self.from, usize::MAX), (self.to, usize::MAX)];
        for (group, [p, q]) in narrow {
            let (c, w) = ([0, 1].map(|k| (p[k] + q[k]) / 2.0), distance(*p, *q));
            let normal = [-(q[1] - p[1]) / w, (q[0] - p[0]) / w];
            extra.extend(
                [0.0, -2.0, -1.01, 1.01, 2.0].map(|k| ([c[0] + normal[0] * k * r, c[1] + normal[1] * k * r], *group)),
            );
        }
        let at = |i: usize| if i < n { f.centre(i) } else { extra[i - n].0 };
        let total = n + extra.len();
        // Extra points join the cells around them, and those of one door each other.
        let mut links: Vec<(usize, usize)> = Vec::new();
        for (e, (p, group)) in extra.iter().enumerate() {
            let own = f.cell(*p);
            let near = std::iter::once(own).chain(f.around(own).map(|x| x.0)).filter(|c| f.free[*c] >= r);
            let same =
                (e + 1..extra.len()).take_while(|o| *group != usize::MAX && extra[*o].1 == *group).map(|o| n + o);
            work.take(around.len() as u64)?;
            for o in near.chain(same) {
                if self.leg_clear(*p, at(o), around) {
                    links.extend([(n + e, o), (o, n + e)]);
                }
            }
        }
        links.sort_unstable();
        let (start, goal) = (n, n + 1);
        let mut dist = vec![f64::INFINITY; total];
        let mut via = vec![usize::MAX; total];
        let mut heap = BinaryHeap::new();
        dist[start] = 0.0;
        // Distances are positive, so their bits sort as they do.
        heap.push(Reverse((distance(self.from, self.to).to_bits(), start)));
        while let Some(Reverse((key, i))) = heap.pop() {
            work.tick()?;
            if i == goal {
                break;
            }
            let left = |j: usize| distance(at(j), self.to);
            if f64::from_bits(key) > dist[i] + left(i) {
                continue;
            }
            let mut offer = |j: usize, len: f64| {
                let d = dist[i] + len;
                if d < dist[j] - 1e-12 {
                    dist[j] = d;
                    via[j] = i;
                    heap.push(Reverse(((d + left(j)).to_bits(), j)));
                }
            };
            if i < n {
                // Between two centres the room is at least that of both, less the way between them, by half.
                f.around(i)
                    .filter(|(j, len)| (f.free[i] + f.free[*j] - len) / 2.0 >= r)
                    .for_each(|(j, len)| offer(j, len));
            }
            let from = links.partition_point(|l| l.0 < i);
            links[from..].iter().take_while(|l| l.0 == i).for_each(|l| offer(l.1, distance(at(i), at(l.1))));
        }
        if via[goal] == usize::MAX {
            return Ok(None);
        }
        let mut path = vec![goal];
        while let Some(i) = path.last().copied().filter(|i| *i != start) {
            path.push(via[i]);
        }
        let path: Vec<P2> = path.into_iter().rev().map(at).collect();
        // From each corner straight on to the farthest that can be reached, by halves.
        let mut out = vec![path[0]];
        let mut i = 0;
        while i + 1 < path.len() {
            let mut step = path.len() - 1 - i;
            while step > 1 {
                work.tick()?;
                if self.leg_clear(path[i], path[i + step], around) {
                    break;
                }
                step = step * 3 / 4;
            }
            i += step.max(1);
            out.push(path[i]);
        }
        Ok(Some(out))
    }
}
pub(crate) fn length(path: &[P2]) -> f64 {
    path.windows(2).map(|w| distance(w[0], w[1])).sum()
}

impl Door {
    pub fn width(&self) -> f64 {
        distance(self.jambs[0], self.jambs[1])
    }
    pub fn centre(&self) -> P2 {
        [0, 1].map(|k| (self.jambs[0][k] + self.jambs[1][k]) / 2.0)
    }
}
impl Plan {
    /// The rooms that hold a point. On a shared edge that is more than one.
    pub(crate) fn rooms_at(&self, p: P2) -> Vec<u32> {
        (0..self.rooms.len() as u32).filter(|r| self.rooms[*r as usize].locate(p) != Location::Outside).collect()
    }
    /// Whether doors that may be used join two sets of rooms.
    pub(crate) fn chain(&self, from: &[u32], to: &[u32], use_door: impl Fn(usize) -> bool) -> bool {
        let mut seen = vec![false; self.rooms.len()];
        let mut queue: Vec<u32> = from.to_vec();
        while let Some(r) = queue.pop() {
            if to.contains(&r) {
                return true;
            }
            if std::mem::replace(&mut seen[r as usize], true) {
                continue;
            }
            for (_, d) in self.doors.iter().enumerate().filter(|(i, d)| d.rooms.contains(&r) && use_door(*i)) {
                queue.extend(d.rooms.iter().filter(|o| !seen[**o as usize]));
            }
        }
        false
    }
}
