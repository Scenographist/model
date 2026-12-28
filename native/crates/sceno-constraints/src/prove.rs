//! Proofs that no permitted change can help. Each uses one limit and what cannot
//! change, so that what it names is the whole argument.
//!
//! - Ways, routes and sight: a solid only takes room or sight away. A no without all
//!   movable objects is a no wherever they stand. One that moves only a little leaves
//!   its middle covered at every place it can reach, so that part of it stays.
//! - Separation: an object stays in its zone, and the distance to a convex shape is
//!   largest at a corner of the zone. It also grows by no more than the way moved,
//!   less the way out if the two overlap.
//! - Zones: an object that is not inside has to move at least as far as its outermost sides stand out. If that is
//!   more than it may move, or its own zone never lets it in, no place is right.
//! - Cues: a cue starts between its first and its last tick.

use crate::check::{Checker, MAX_OCCLUDERS, Of, TOLERANCE_M, Why, pairs, share_track};
use crate::plan::{Answer, Name, Witness};
use crate::problem::{Freedom, LimitKind, Problem};
use crate::sight::visibility;
use sceno_geometry::Polygon;
use sceno_types::{P2, Result, Work};

#[derive(Clone, Debug, PartialEq)]
pub struct Conflict {
    pub of: Of,
    pub why: Why,
    /// The parts of the plan that cannot change and that decide it.
    pub names: Vec<Name>,
    /// The best there can be, and what is needed.
    pub best_and_need: Option<[f64; 2]>,
    pub witnesses: Vec<Witness>,
}

/// Far more than the rounding of a place to whole nanometres, and than the tolerance of a move.
const ROUNDING_M: f64 = 1e-6;

fn larger(o: &Polygon, zone: &Polygon) -> bool {
    (0..2).any(|k| o.size(k) > zone.size(k) + TOLERANCE_M)
}

/// The least way that an outline has to move until it can be inside of all these zones, or a little less. Infinite if
/// there is no such way. A zone is taken for the box around it, and if it is convex also for each of its sides.
fn least_way(o: &Polygon, zones: &[&Polygon]) -> f64 {
    let ends = |p: &Polygon, k: usize| {
        p.points().iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), q| (lo.min(q[k]), hi.max(q[k])))
    };
    let mut way = [0.0f64; 2];
    for (k, w) in way.iter_mut().enumerate() {
        let (first, last) = ends(o, k);
        let (from, to) = zones
            .iter()
            .map(|z| ends(z, k))
            .fold((f64::NEG_INFINITY, f64::INFINITY), |(a, b), (lo, hi)| (a.max(lo - first), b.min(hi - last)));
        if from > to + ROUNDING_M {
            return f64::INFINITY;
        }
        *w = from.max(-to).max(0.0);
    }
    let sides = zones.iter().filter(|z| z.is_convex()).flat_map(|z| {
        let middle = z.centre();
        z.edges().map(move |(a, b)| {
            let (dx, dz) = (b[0] - a[0], b[1] - a[1]);
            let out = |p: &P2| ((p[0] - a[0]) * dz - (p[1] - a[1]) * dx) / dx.hypot(dz);
            // Outwards is where the middle is not.
            let turn = if out(&middle) > 0.0 { -1.0 } else { 1.0 };
            o.points().iter().fold(0.0f64, |m, p| m.max(turn * out(p)))
        })
    });
    sides.fold(way[0].hypot(way[1]), f64::max)
}

pub fn conflicts(problem: &Problem, checker: &mut Checker, work: &mut Work) -> Result<Vec<Conflict>> {
    let plan = &problem.plan;
    let bodies = &plan.bodies;
    let mut out = Vec::new();
    let mut say =
        |of, why, names, best_and_need, witnesses| out.push(Conflict { of, why, names, best_and_need, witnesses });
    // One that does not fit its zone can stay where it is. That is no conflict, and it counts as fixed. If its size
    // is not known, it may fit.
    let zone_of = |i: u32| {
        problem.freedoms.iter().find_map(|f| match f {
            Freedom::Slide { object, zone, .. } if *object == i => {
                let b = &bodies[i as usize];
                Some(zone).filter(|z| !b.locked && !(b.measured && larger(&b.outline, z)))
            }
            _ => None,
        })
    };
    // First and last start, and the length. A waiting cue has none.
    let times = |c: u32| {
        let cue = &plan.input.cues[c as usize];
        let start = cue.start?;
        let shift = problem.freedoms.iter().find_map(|f| match f {
            // It may also stay where it is.
            Freedom::Shift { cue, earliest, latest } if *cue == c => Some((start.min(*earliest), start.max(*latest))),
            _ => None,
        });
        let (lo, hi) = shift.unwrap_or((start, start));
        Some((lo, hi, cue.ticks))
    };
    for f in &problem.freedoms {
        if let Freedom::Slide { object, .. } = f
            && bodies[*object as usize].locked
        {
            say(Of::Freedom(f.name()), Why::MayNotMove, vec![f.name()], None, vec![]);
        }
    }
    let free: Vec<u32> = (0..bodies.len() as u32).filter(|i| zone_of(*i).is_some()).collect();
    let reach = |i: u32| {
        let far = problem.freedoms.iter().find_map(|f| match f {
            Freedom::Slide { object, max_move, .. } if *object == i => Some(*max_move),
            _ => None,
        });
        if zone_of(i).is_some() { far.unwrap_or(0.0) } else { 0.0 }
    };
    // What stays covered of those that move little, and those of which nothing does.
    let (mut left, mut gone) = (bodies.clone(), Vec::new());
    for i in &free {
        match bodies[*i as usize].outline.core(reach(*i) + ROUNDING_M) {
            Some(core) => left[*i as usize].outline = core,
            None => gone.push(*i),
        }
    }
    let left = &left[..];
    for (n, l) in problem.limits.iter().enumerate() {
        let of = Of::Limit(n as u32);
        let known = |ids: &[u32]| ids.iter().all(|i| bodies[*i as usize].measured);
        match &l.kind {
            LimitKind::Zone { object, zone } if known(&[*object]) => {
                let (o, me) = (&bodies[*object as usize].outline, vec![Name::Solid(*object)]);
                work.take(pairs(o, zone))?;
                if zone_of(*object).is_none() && o.sticks_out(zone, TOLERANCE_M) {
                    say(of, Why::LeavesZone, me, None, vec![]);
                } else if larger(o, zone) {
                    say(
                        of,
                        Why::LeavesZone,
                        me,
                        Some([zone.size(0).min(zone.size(1)), o.size(0).max(o.size(1))]),
                        vec![],
                    );
                } else if let Some(own) = zone_of(*object)
                    && o.sticks_out(zone, TOLERANCE_M)
                {
                    // It cannot stay where it is, and wherever it goes it has to be in its own zone too.
                    let (far, way) = (reach(*object), least_way(o, &[zone, own]));
                    if way > far + ROUNDING_M {
                        say(of, Why::LeavesZone, me, way.is_finite().then_some([far, way]), vec![]);
                    }
                }
            }
            LimitKind::Separation { objects: [a, b], min } if known(&[*a, *b]) => {
                work.take(pairs(&bodies[*a as usize].outline, &bodies[*b as usize].outline))?;
                let now = bodies[*a as usize].outline.gap(&bodies[*b as usize].outline);
                let names = vec![Name::Solid(*a), Name::Solid(*b)];
                let best = match (zone_of(*a), zone_of(*b)) {
                    (None, None) => now,
                    (Some(_), Some(_)) => f64::INFINITY,
                    (za, zb) => {
                        let (zone, other) = if let Some(z) = za.or(zb) {
                            (z, &bodies[if za.is_some() { *b } else { *a } as usize].outline)
                        } else {
                            continue;
                        };
                        if other.is_convex() {
                            work.take(pairs(zone, other))?;
                            // It may also stay where it is, which can be outside its zone.
                            zone.points().iter().fold(now, |m, p| m.max(other.distance(*p)))
                        } else {
                            f64::INFINITY
                        }
                    }
                };
                // The first part of the way is spent on getting out of each other.
                let (here, there) = (&bodies[*a as usize].outline, &bodies[*b as usize].outline);
                let best = best.min(now + (reach(*a) + reach(*b) - here.depth(there)).max(0.0));
                if best < min - TOLERANCE_M {
                    say(of, Why::TooClose, names, Some([best, *min]), vec![]);
                }
            }
            LimitKind::Passage { from, to, body } => {
                let c = checker.any_way(left, &gone, [*from, *to], body, work)?;
                if let Some((why, names)) = refuted(c.answer, Why::NoWay, &c.witnesses) {
                    say(of, why, names, None, c.witnesses);
                }
            }
            LimitKind::Route { route, body } => {
                let c = checker.along(left, &gone, *route, body, work)?;
                if let Some((why, names)) = refuted(c.answer, Why::NoRoom, &c.witnesses) {
                    say(of, why, names, None, c.witnesses);
                }
            }
            LimitKind::Visible { eye, target, points } if zone_of(*target).is_none() => {
                let c = visibility(plan, left, &gone, *eye, *target, points, MAX_OCCLUDERS, work)?;
                if let Some((why, names)) = refuted(c.answer, Why::Hidden, &c.witnesses) {
                    say(of, why, names, None, c.witnesses);
                }
            }
            LimitKind::Window { cue, from, to } => {
                if let Some((lo, hi, ticks)) = times(*cue)
                    && to.checked_sub(ticks).is_none_or(|last| lo.max(*from) > hi.min(last))
                {
                    say(of, Why::OutsideWindow, vec![Name::Cue(*cue)], None, vec![]);
                }
            }
            LimitKind::After { first, then, gap } => {
                if let (Some((lo, _, ticks)), Some((_, hi, _))) = (times(*first), times(*then)) {
                    let room = hi as f64 - (lo + ticks) as f64;
                    if (lo + ticks).checked_add(*gap).is_none_or(|need| hi < need) {
                        say(
                            of,
                            Why::TooEarly,
                            vec![Name::Cue(*first), Name::Cue(*then)],
                            Some([room, *gap as f64]),
                            vec![],
                        );
                    }
                }
            }
            LimitKind::NoClash { cues } => {
                for (i, a) in cues.iter().enumerate() {
                    for b in &cues[i + 1..] {
                        if !share_track(plan, *a, *b, work)? {
                            continue;
                        }
                        let (Some(x), Some(y)) = (times(*a), times(*b)) else { continue };
                        // Neither can end before the other starts, and with no length they need different ticks.
                        let before = |x: (u64, u64, u64), y: (u64, u64, u64)| {
                            x.0 + x.2.max(1) <= y.1 || (x.2 > 0 && x.0 + x.2 <= y.1)
                        };
                        if !before(x, y) && !before(y, x) {
                            say(of, Why::TracksClash, vec![Name::Cue(*a), Name::Cue(*b)], None, vec![]);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    Ok(out)
}

/// A proven no, and all that its witnesses name.
fn refuted(answer: Answer, no: Why, witnesses: &[Witness]) -> Option<(Why, Vec<Name>)> {
    let why = match answer {
        Answer::No => no,
        Answer::Partial => Why::HiddenInPart,
        _ => return None,
    };
    let mut names: Vec<Name> = witnesses.iter().flat_map(|w| w.names.iter().copied()).collect();
    names.sort_unstable();
    names.dedup();
    Some((why, names))
}
