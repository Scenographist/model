//! What a plan says about its rooms, doors, solids and drawn routes (#224). Facts only: nothing is searched for or proposed.
//!
//! Whether a body fits along a route is asked of the same code as the limit of a layout, so the two cannot disagree.

use crate::plan::{Answer, Plan, Unknown, Witness};
use crate::way::{Footprint, along_route, boundaries, length, obstacles};
use sceno_geometry::Polygon;
use sceno_types::{P2, Result, Work};

#[derive(Clone, Debug, PartialEq)]
pub struct RoomFacts {
    pub min: P2,
    pub max: P2,
    pub area: f64,
    /// Numbers of the doors that open to it.
    pub doors: Vec<u32>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct DoorFacts {
    pub centre: P2,
    /// `None` if nobody measured it. What is drawn is no width then.
    pub width: Option<f64>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct SolidFacts {
    pub min: P2,
    pub max: P2,
    /// The rooms whose inside it shares. To stand against a wall from the other side is not that.
    pub rooms: Vec<u32>,
    /// It lies wholly in one room.
    pub inside: bool,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Clearance {
    pub answer: Answer,
    pub witnesses: Vec<Witness>,
    pub unknowns: Vec<Unknown>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct RouteFacts {
    pub length: f64,
    /// By point, the rooms that hold it. Two on a shared edge, none outside.
    pub rooms: Vec<Vec<u32>>,
    /// Doors join the room of the first point to that of the last one. Says nothing about what fits. `None` if an end is in no room.
    pub joined: Option<bool>,
    /// `None` if no body was named.
    pub clearance: Option<Clearance>,
}
/// By the numbers of the plan. Metres.
#[derive(Clone, Debug, PartialEq)]
pub struct Facts {
    pub rooms: Vec<RoomFacts>,
    pub doors: Vec<DoorFacts>,
    pub solids: Vec<SolidFacts>,
    pub routes: Vec<RouteFacts>,
}

/// From the first corner, so that a small room far from the origin keeps its digits.
fn area(p: &Polygon) -> f64 {
    let o = p.points()[0];
    let twice = |(a, b): (P2, P2)| (a[0] - o[0]) * (b[1] - o[1]) - (b[0] - o[0]) * (a[1] - o[1]);
    p.edges().map(twice).sum::<f64>().abs() / 2.0
}

pub fn facts(plan: &Plan, body: Option<&Footprint>, work: &mut Work) -> Result<Facts> {
    body.map_or(Ok(()), Footprint::validate)?;
    work.take((plan.rooms.len() * (1 + plan.doors.len())) as u64)?;
    let rooms = (plan.rooms.iter().enumerate())
        .map(|(i, r)| RoomFacts {
            min: r.min,
            max: r.max,
            area: area(r),
            doors: (0u32..).zip(&plan.doors).filter(|(_, d)| d.rooms.contains(&(i as u32))).map(|(n, _)| n).collect(),
        })
        .collect();
    let doors = plan.doors.iter().map(|d| DoorFacts { centre: d.centre(), width: d.measured.then(|| d.width()) });

    let mut solids = Vec::with_capacity(plan.bodies.len());
    for b in &plan.bodies {
        let o = &b.outline;
        work.take(1 + plan.rooms.len() as u64)?;
        let mut own = Vec::new();
        for (i, r) in plan.rooms.iter().enumerate() {
            if (0..2).all(|k| o.min[k] < r.max[k] && r.min[k] < o.max[k]) {
                work.take((o.points().len() * r.points().len()) as u64)?;
                if o.overlaps(r) {
                    own.push(i as u32);
                }
            }
        }
        let inside = matches!(own[..], [r] if o.within(&plan.rooms[r as usize]));
        solids.push(SolidFacts { min: o.min, max: o.max, rooms: own, inside });
    }

    let corners = plan.rooms.iter().map(|r| r.points().len() as u64).sum::<u64>();
    let around = body.map(|f| {
        let edges = boundaries(plan);
        let vague = plan.doors.iter().any(|d| !d.measured);
        (f, obstacles(&plan.bodies, &[], &edges, vague, f))
    });
    let mut routes = Vec::with_capacity(plan.routes.len());
    for path in &plan.routes {
        work.take(corners * path.len() as u64)?;
        let rooms: Vec<Vec<u32>> = path.iter().map(|p| plan.rooms_at(*p)).collect();
        let joined = match (rooms.first(), rooms.last()) {
            (Some(a), Some(b)) if !a.is_empty() && !b.is_empty() => Some(plan.chain(a, b, |_| true)),
            _ => None,
        };
        let clearance = match &around {
            None => None,
            Some((f, around)) => {
                let c = along_route(plan, &plan.bodies, around, path, f, work)?;
                Some(Clearance { answer: c.answer, witnesses: c.witnesses, unknowns: c.unknowns })
            }
        };
        routes.push(RouteFacts { length: length(path), rooms, joined, clearance });
    }
    Ok(Facts { rooms, doors: doors.collect(), solids, routes })
}
