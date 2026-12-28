//! Facts about a plan with figures worked out by hand (#224). The random ones are in `tests/native/plan-facts.test.ts`.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_constraints::*;
use sceno_types::{Cancel, Code, Digest, LengthUnit, Limits, P2, SceneKey, Work};

fn rect(x0: f64, z0: f64, x1: f64, z1: f64) -> Vec<P2> {
    vec![[x0, z0], [x1, z0], [x1, z1], [x0, z1]]
}
fn solid(id: &str, outline: Vec<P2>) -> Solid {
    Solid {
        id: id.into(),
        wall: false,
        outline,
        base: Some(0.0),
        top: Some(1.0),
        opaque: Some(true),
        locked: false,
        measured: true,
    }
}
/// An L of 12 m² and a room of 4 m² beside it. A third one stands alone.
fn input() -> PlanInput {
    let room = |id: &str, outline| Room { id: id.into(), outline };
    let route = |id: &str, points: &[P2]| Route { id: id.into(), points: points.to_vec() };
    PlanInput {
        key: SceneKey { project: "p".into(), scene: "s".into(), revision: 1, digest: Digest::of(b"") },
        unit: Some(LengthUnit::M),
        rooms: vec![
            room("l", vec![[0.0, 0.0], [4.0, 0.0], [4.0, 2.0], [2.0, 2.0], [2.0, 4.0], [0.0, 4.0]]),
            room("r", rect(4.0, 0.0, 6.0, 2.0)),
            room("far", rect(9000.0, 0.0, 9001.0, 1.0)),
        ],
        solids: vec![
            solid("in-l", rect(0.5, 2.5, 1.0, 3.0)),
            solid("both", rect(3.9, 0.0, 4.1, 0.4)),
            // In the corner that the L leaves out. It touches both sides of it.
            solid("notch", rect(2.0, 2.0, 3.0, 3.0)),
            solid("half", rect(1.5, 2.5, 2.5, 3.0)),
        ],
        portals: vec![Portal {
            id: "door".into(),
            rooms: ["l".into(), "r".into()],
            jambs: [[4.0, 0.5], [4.0, 1.7]],
            measured: true,
        }],
        routes: vec![
            route("through", &[[1.0, 1.0], [4.0, 1.0], [5.0, 1.0]]),
            route("nowhere", &[[1.0, 1.0], [9000.5, 0.5]]),
            route("outside", &[[1.0, 1.0], [3.0, 3.0]]),
        ],
        cues: vec![],
    }
}
fn ask(input: PlanInput, body: Option<&Footprint>) -> Facts {
    let plan = Plan::build(input, &Limits::MAX).unwrap().unwrap();
    facts(&plan, body, &mut Work::new(1_000_000, Cancel::default())).unwrap()
}
const fn body(diameter: f64) -> Footprint {
    Footprint { diameter, margin: 0.0, height: Some(1.8) }
}

#[test]
fn rooms_doors_and_what_stands_in_them() {
    let f = ask(input(), None);
    let rooms: Vec<(f64, &[u32])> = f.rooms.iter().map(|r| (r.area, &r.doors[..])).collect();
    assert_eq!(rooms, [(12.0, &[0][..]), (4.0, &[0][..]), (1.0, &[][..])]);
    assert_eq!((f.rooms[0].min, f.rooms[0].max), ([0.0, 0.0], [4.0, 4.0]));
    assert_eq!(f.doors[0].centre, [4.0, 1.1]);
    assert!((f.doors[0].width.unwrap() - 1.2).abs() < 1e-12);
    let solids: Vec<(&[u32], bool)> = f.solids.iter().map(|s| (&s.rooms[..], s.inside)).collect();
    assert_eq!(solids, [(&[0][..], true), (&[0, 1][..], false), (&[][..], false), (&[0][..], false)]);
}

#[test]
fn a_route_has_a_length_rooms_and_a_verdict_for_one_body() {
    let f = ask(input(), None);
    assert_eq!(f.routes[0].length, 4.0);
    // The second point lies on the edge that both rooms share.
    assert_eq!(f.routes[0].rooms, [vec![0], vec![0, 1], vec![1]]);
    assert_eq!(f.routes.iter().map(|r| r.joined).collect::<Vec<_>>(), [Some(true), Some(false), None]);
    assert!(f.routes.iter().all(|r| r.clearance.is_none()));

    let verdict = |d: f64| ask(input(), Some(&body(d))).routes[0].clearance.clone().unwrap();
    // The lower jamb is 0.5 m from the route. A body of 1 m touches it exactly, and that is neither yes nor no.
    let touch = verdict(1.0);
    assert_eq!((touch.answer, touch.unknowns[0].code), (Answer::Unknown, UnknownCode::FlushContact));
    let yes = verdict(0.9);
    assert_eq!(yes.answer, Answer::Yes);
    assert!((yes.witnesses[0].spare.unwrap() - 0.05).abs() < 1e-9 && yes.witnesses[0].at == [4.0, 1.0], "{yes:?}");
    let no = verdict(1.4);
    assert_eq!(no.answer, Answer::No);
    assert!(no.witnesses.iter().any(|w| (w.spare.unwrap() + 0.2).abs() < 1e-9), "{no:?}");
}

#[test]
fn a_door_that_nobody_measured_has_no_width_and_no_yes() {
    let mut i = input();
    i.portals[0].measured = false;
    let f = ask(i, Some(&body(0.5)));
    assert_eq!(f.doors[0].width, None);
    // That the rooms are joined is known all the same.
    assert_eq!(f.routes[0].joined, Some(true));
    let c = f.routes[0].clearance.clone().unwrap();
    assert_eq!(c.answer, Answer::Unknown);
    assert_eq!(c.unknowns[0].code, UnknownCode::UnmeasuredPortal);
}

#[test]
fn an_impossible_body_and_too_much_work_are_refused() {
    let plan = Plan::build(input(), &Limits::MAX).unwrap().unwrap();
    let go = |f: Footprint, steps| facts(&plan, Some(&f), &mut Work::new(steps, Cancel::default()));
    assert_eq!(go(body(0.0), 1_000_000).unwrap_err().code, Code::MalformedInput);
    let mut steps = 0;
    while let Err(e) = go(body(0.5), steps) {
        assert_eq!(e.code, Code::WorkBudget, "{e:?}");
        steps += 1;
    }
    assert!(steps > 100, "{steps}");
}

#[test]
fn a_wall_beside_a_door_that_nobody_measured_proves_nothing() {
    let mut i = input();
    // The route runs through the wall as it is drawn. If the door is somewhere else in that wall, the way is free.
    i.solids = vec![Solid { wall: true, ..solid("wall", rect(3.9, 0.6, 4.1, 1.9)) }];
    let verdict = |i: PlanInput| ask(i, Some(&body(0.5))).routes[0].clearance.clone().unwrap().answer;
    assert_eq!(verdict(i.clone()), Answer::No);
    i.portals[0].measured = false;
    assert_eq!(verdict(i), Answer::Unknown);
}

#[test]
fn a_long_route_costs_work_without_a_body_too() {
    let mut i = input();
    i.routes[0].points = vec![[1.0, 1.0]; 1000];
    let plan = Plan::build(i, &Limits::MAX).unwrap().unwrap();
    let go = |steps| facts(&plan, None, &mut Work::new(steps, Cancel::default()));
    assert_eq!(go(10_000).unwrap_err().code, Code::WorkBudget);
    assert_eq!(go(20_000).unwrap().routes[0].length, 0.0);
}
