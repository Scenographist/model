//! Can an eye see a point? Every solid is an upright prism.
//!
//! A line that passes within [`BAND`] of the side of a solid is neither free nor hidden: it is unknown.

use crate::plan::{Answer, Body, Name, Plan, Unknown, UnknownCode, Witness, WitnessKind};
use sceno_geometry::polygon::point_segment;
use sceno_geometry::{Location, orient2d};
use sceno_types::{P2, P3, Result, Work};
use std::collections::BTreeSet;

const BAND: f64 = 1e-9;
/// A target point this near to its object is on it.
const NEAR_M: f64 = 1e-5;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Hit {
    Free,
    Through(P3),
    Graze,
}
const fn plan_of(p: P3) -> P2 {
    [p[0], p[2]]
}
fn along(a: P3, b: P3, t: f64) -> P3 {
    [0, 1, 2].map(|k| a[k] + (b[k] - a[k]) * t)
}
/// The part of the line from `a` to `b` whose height is between two heights.
fn between(a: P3, b: P3, lo: f64, hi: f64) -> Option<(f64, f64)> {
    let d = b[1] - a[1];
    if d == 0.0 {
        return (a[1] >= lo && a[1] <= hi).then_some((0.0, 1.0));
    }
    let (s, t) = ((lo - a[1]) / d, (hi - a[1]) / d);
    let (s, t) = if s < t { (s, t) } else { (t, s) };
    let (s, t) = (s.max(0.0), t.min(1.0));
    (s <= t).then_some((s, t))
}
fn prism(a: P3, b: P3, s: &Body) -> Hit {
    let (lo, hi) = (s.base.unwrap_or(f64::NEG_INFINITY), s.top.unwrap_or(f64::INFINITY));
    let Some((t0, t1)) = between(a, b, lo - BAND, hi + BAND) else { return Hit::Free };
    let (p, q) = (plan_of(along(a, b, t0)), plan_of(along(a, b, t1)));
    let o = &s.outline;
    if (0..2).any(|k| p[k].max(q[k]) < o.min[k] - BAND || p[k].min(q[k]) > o.max[k] + BAND)
        || o.segment_distance(p, q).0 > BAND
    {
        return Hit::Free;
    }
    let Some((t0, t1)) = between(a, b, lo + BAND, hi - BAND) else { return Hit::Graze };
    // Between two crossings of the outline the line is wholly in or wholly out.
    let (p, d) = (plan_of(a), [b[0] - a[0], b[2] - a[2]]);
    let mut cuts = vec![t0, t1];
    for (u, v) in o.edges() {
        let e = [v[0] - u[0], v[1] - u[1]];
        let den = d[0] * e[1] - d[1] * e[0];
        let t = ((u[0] - p[0]) * e[1] - (u[1] - p[1]) * e[0]) / den;
        if t > t0 && t < t1 {
            cuts.push(t);
        }
    }
    cuts.sort_unstable_by(f64::total_cmp);
    for w in cuts.windows(2) {
        let mid = plan_of(along(a, b, (w[0] + w[1]) / 2.0));
        if o.locate(mid) == Location::Inside && o.edges().all(|(u, v)| point_segment(mid, u, v).0 > BAND) {
            return Hit::Through(along(a, b, w[0]));
        }
    }
    Hit::Graze
}

#[derive(Clone, Debug)]
pub(crate) struct Sight {
    pub answer: Answer,
    pub witnesses: Vec<Witness>,
    pub unknowns: Vec<Unknown>,
}

/// `without`: solids that count as taken away.
/// At most `most` solids are named, and at least one for each hidden point.
#[expect(clippy::too_many_arguments)]
pub(crate) fn visibility(
    plan: &Plan,
    bodies: &[Body],
    without: &[u32],
    eye: P3,
    target: u32,
    points: &[P3],
    most: usize,
    work: &mut Work,
) -> Result<Sight> {
    let own = &bodies[target as usize];
    let about = |code, n| Unknown { code, about: Some(n) };
    let off = |p: &P3| {
        let q = plan_of(*p);
        let near = own.outline.locate(q) != Location::Outside
            || own.outline.edges().any(|(u, v)| point_segment(q, u, v).0 <= NEAR_M);
        !near || own.base.is_some_and(|b| p[1] < b - NEAR_M) || own.top.is_some_and(|t| p[1] > t + NEAR_M)
    };
    work.take((points.len() * own.outline.points().len()) as u64)?;
    if points.is_empty() || points.iter().any(off) {
        // To see a point beside the target is not to see the target.
        let unknowns = vec![about(UnknownCode::MissingTarget, Name::Solid(target))];
        return Ok(Sight { answer: Answer::Unknown, witnesses: vec![], unknowns });
    }
    if !own.measured {
        // The points are on a picture of it.
        let unknowns = vec![about(UnknownCode::UnmeasuredSize, Name::Solid(target))];
        return Ok(Sight { answer: Answer::Unknown, witnesses: vec![], unknowns });
    }
    let corners: usize = bodies.iter().map(|b| &b.outline).chain(&plan.rooms).map(|o| o.points().len()).sum();
    let vague = plan.doors.iter().position(|d| !d.measured).map(|i| Name::Portal(i as u32));
    let (mut witnesses, mut unknowns, mut seen, mut hidden) = (vec![], BTreeSet::new(), 0, 0);
    for p in points {
        work.take(corners as u64)?;
        let (mut doubt, mut walls) = (vec![], vec![]);
        for (i, s) in bodies.iter().enumerate() {
            let i = i as u32;
            if i == target || s.opaque == Some(false) || without.contains(&i) {
                continue;
            }
            let (hit, me) = (prism(eye, *p, s), Name::Solid(i));
            match hit {
                _ if !s.measured => doubt.push(about(UnknownCode::UnmeasuredSize, me)),
                Hit::Free => {}
                // The door nobody measured can be anywhere in its wall.
                _ if s.wall && vague.is_some() => doubt.extend(vague.map(|v| about(UnknownCode::UnmeasuredPortal, v))),
                _ if s.base.is_none() || s.top.is_none() => doubt.push(about(UnknownCode::UnknownHeight, me)),
                _ if s.opaque.is_none() => doubt.push(about(UnknownCode::UnknownOpacity, me)),
                Hit::Graze => doubt.push(about(UnknownCode::GrazingRay, me)),
                Hit::Through(at) => {
                    walls.push(Witness { kind: WitnessKind::Occluder, names: vec![me], at: at.to_vec(), spare: None })
                }
            }
        }
        if !walls.is_empty() {
            hidden += 1;
            let room = most.saturating_sub(witnesses.len()).max(1);
            witnesses.extend(walls.into_iter().take(room));
            continue;
        }
        undrawn_walls(plan, bodies, eye, *p, &mut doubt, work)?;
        if doubt.is_empty() {
            seen += 1;
        }
        unknowns.extend(doubt);
    }
    let n = points.len();
    let answer = match () {
        _ if seen == n => Answer::Yes,
        _ if hidden == n => Answer::No,
        _ if seen > 0 && hidden > 0 => Answer::Partial,
        _ => Answer::Unknown,
    };
    Ok(Sight { answer, witnesses, unknowns: unknowns.into_iter().collect() })
}

/// Edges of rooms that the line crosses where no wall is drawn: outside every door, or through one that nobody measured.
fn undrawn_walls(
    plan: &Plan,
    bodies: &[Body],
    eye: P3,
    to: P3,
    doubt: &mut Vec<Unknown>,
    work: &mut Work,
) -> Result<()> {
    let (a, b) = (plan_of(eye), plan_of(to));
    let u = [b[0] - a[0], b[1] - a[1]];
    let end = NEAR_M / (u[0] * u[0] + u[1] * u[1]).sqrt();
    for (r, room) in plan.rooms.iter().enumerate() {
        for (c, d) in room.edges() {
            let e = [d[0] - c[0], d[1] - c[1]];
            let den = u[0] * e[1] - u[1] * e[0];
            let t = ((c[0] - a[0]) * e[1] - (c[1] - a[1]) * e[0]) / den;
            // Exact, so that a line through a corner crosses one of its two edges.
            if orient2d(a, b, c)? == orient2d(a, b, d)? || !(t > end && t < 1.0 - end) {
                continue;
            }
            work.take((plan.doors.len() + bodies.len()) as u64)?;
            let x = [a[0] + t * u[0], a[1] + t * u[1]];
            let here = |d: &&crate::plan::Door| {
                d.rooms.contains(&(r as u32)) && point_segment(x, d.jambs[0], d.jambs[1]).0 <= 1e-6
            };
            let vague = plan.doors.iter().position(|d| here(&d) && !d.measured);
            if vague.is_none() && plan.doors.iter().any(|d| here(&d)) {
                continue;
            }
            // A drawn wall there has given its answer already: over it, through it or against it.
            if bodies.iter().any(|s| s.wall && s.outline.locate(x) != Location::Outside) {
                continue;
            }
            doubt.push(match vague {
                Some(p) => Unknown { code: UnknownCode::UnmeasuredPortal, about: Some(Name::Portal(p as u32)) },
                None => Unknown { code: UnknownCode::UnknownHeight, about: Some(Name::Room(r as u32)) },
            });
        }
    }
    Ok(())
}
