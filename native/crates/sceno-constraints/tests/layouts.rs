//! Cases with answers worked out by hand. The random ones are in `tests/native/layouts.test.ts`, against TypeScript.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_constraints::*;
use sceno_geometry::{Location, Placement, Polygon, polygon};
use sceno_scene::{Link, Object, Scene, SceneInput, Space, Trigger};
use sceno_types::*;

fn rect(x0: f64, z0: f64, x1: f64, z1: f64) -> Vec<P2> {
    vec![[x0, z0], [x1, z0], [x1, z1], [x0, z1]]
}
fn poly(p: Vec<P2>) -> Polygon {
    Polygon::new(p, "a test").unwrap()
}
fn solid(id: &str, outline: Vec<P2>) -> Solid {
    Solid {
        id: id.into(),
        wall: false,
        outline,
        base: Some(0.0),
        top: Some(3.0),
        opaque: Some(true),
        locked: false,
        measured: true,
    }
}
fn wall(id: &str, outline: Vec<P2>) -> Solid {
    Solid { wall: true, locked: true, ..solid(id, outline) }
}
fn key() -> SceneKey {
    SceneKey { project: "p".into(), scene: "s".into(), revision: 3, digest: Digest([1; 32]) }
}
/// Two rooms of 4 × 4 m that meet at x = 4, with a door of this width around z = 2 and walls 0.2 m thick beside it.
fn rooms(door: f64) -> PlanInput {
    let (a, b) = (2.0 - door / 2.0, 2.0 + door / 2.0);
    PlanInput {
        key: key(),
        unit: Some(LengthUnit::M),
        rooms: vec![
            Room { id: "L".into(), outline: rect(0.0, 0.0, 4.0, 4.0) },
            Room { id: "R".into(), outline: rect(4.0, 0.0, 8.0, 4.0) },
        ],
        solids: vec![
            wall("wall-n", rect(3.9, 0.0, 4.1, a)),
            wall("wall-s", rect(3.9, b, 4.1, 4.0)),
            solid("plinth", rect(2.5, 1.5, 3.5, 2.5)),
        ],
        portals: vec![Portal {
            id: "door".into(),
            rooms: ["L".into(), "R".into()],
            jambs: [[4.0, a], [4.0, b]],
            measured: true,
        }],
        routes: vec![],
        cues: vec![],
    }
}
const BODY: Footprint = Footprint { diameter: 0.9, margin: 0.0, height: Some(1.8) };

#[test]
fn near_tied_tradeoffs_do_not_form_a_cycle() {
    let goals = ["a", "b", "c"].map(|id| Goal { id: id.into(), weight: 1.0, scale: 1.0, kind: GoalKind::Movement });
    let a = [Some(0.0), Some(0.75e-9), Some(1.5e-9)];
    let b = [Some(1.5e-9), Some(0.0), Some(0.75e-9)];
    let c = [Some(0.75e-9), Some(1.5e-9), Some(0.0)];
    for (first, second) in [(&a, &b), (&b, &c), (&c, &a)] {
        assert!(!dominates(&goals, first, second));
        assert!(!dominates(&goals, second, first));
    }
    assert!(dominates(&goals, &[Some(0.0); 3], &a));
}

#[test]
fn sub_tolerance_improvements_keep_equivalent_layouts() {
    let goals = [Goal { id: "move".into(), weight: 1.0, scale: 1.0, kind: GoalKind::Movement }];
    let short = [Some(0.1e-9)];
    let long = [Some(0.2e-9)];
    assert!(!dominates(&goals, &short, &long));
    assert!(!dominates(&goals, &long, &short));
}

const WAY: LimitKind = LimitKind::Passage { from: [1.0, 2.0], to: [7.0, 2.0], body: BODY };
fn problem(input: PlanInput, freedoms: Vec<Freedom>, limits: Vec<LimitKind>) -> Problem {
    Problem {
        plan: Plan::build(input, &Limits::MAX).unwrap().unwrap(),
        freedoms,
        limits: limits.into_iter().enumerate().map(|(i, kind)| Limit { id: format!("l{i}"), kind }).collect(),
        goals: vec![Goal { id: "keep".into(), weight: 1.0, scale: 1.0, kind: GoalKind::Movement }],
        search: Search { seed: 1, budget: 60, grid: 7 },
        digest: Digest([7; 32]),
    }
}
fn slide(zone: Vec<P2>) -> Freedom {
    Freedom::Slide { object: 2, zone: poly(zone), max_move: 9.0 }
}
fn answer(p: &Problem) -> Outcome {
    let out = solve(p, 1000, &mut Work::unbounded()).unwrap();
    // Nothing is given that breaks a rule, and the same question has the same answer.
    let mut checker = Checker::new(p).unwrap();
    for a in &out.alternatives {
        assert_eq!(checker.check(&a.layout.moves, &mut Work::unbounded()).unwrap(), a.layout);
        assert!(a.layout.permitted());
    }
    assert_eq!(solve(p, 1000, &mut Work::unbounded()).unwrap(), out);
    out
}
fn why(c: &Checked) -> Vec<(Of, Why)> {
    c.failures.iter().map(|f| (f.of, f.why)).collect()
}
fn check(p: &Problem, moves: &[Move]) -> Checked {
    Checker::new(p).unwrap().check(moves, &mut Work::unbounded()).unwrap()
}
const fn by(x: f64, z: f64) -> Move {
    Move::Slide { object: 2, by: [x, z] }
}

#[test]
fn polygons_know_what_is_in_them() {
    // An L: 3 × 3 without its upper right 2 × 2.
    let l = poly(vec![[0.0, 0.0], [3.0, 0.0], [3.0, 1.0], [1.0, 1.0], [1.0, 3.0], [0.0, 3.0]]);
    let clockwise = poly(l.points().iter().rev().copied().collect());
    assert!(!l.is_convex());
    for l in [&l, &clockwise] {
        for (p, at) in [
            ([0.5, 2.0], Location::Inside),
            ([2.0, 2.0], Location::Outside),
            ([1.0, 2.0], Location::Boundary),
            ([1.0, 1.0], Location::Boundary),
        ] {
            assert_eq!(l.locate(p), at, "{p:?}");
        }
        assert!(!l.overlaps(&poly(rect(1.0, 1.0, 3.0, 3.0))), "it only touches the box in its corner");
        assert!(l.overlaps(&poly(rect(0.999, 1.0, 3.0, 3.0))));
        assert_eq!(l.gap(&poly(rect(2.0, 2.0, 3.0, 3.0))), 1.0);
        assert_eq!(l.gap(&poly(rect(4.0, 5.0, 5.0, 6.0))), 13f64.sqrt());
        assert!(poly(rect(0.0, 0.0, 1.0, 3.0)).within(l) && poly(rect(0.0, 0.0, 3.0, 1.0)).within(l));
        // Every corner is inside, and the middle is not.
        assert!(!poly(vec![[0.0, 3.0], [0.0, 2.9], [3.0, 0.0], [3.0, 1.0]]).within(l));
        assert!(!poly(rect(0.5, 0.5, 1.5, 1.5)).within(l));
        assert!(l.within(l));
    }
    // A notch that ends in the outline of the other one: no edge of it runs through a triangle, only between two.
    let bow = poly(vec![[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [1.0, 1.0], [0.0, 2.0]]);
    assert!(!poly(rect(0.0, 0.0, 2.0, 2.0)).within(&bow));
    assert!(poly(vec![[0.0, 0.0], [2.0, 0.0], [1.0, 1.0]]).within(&bow));
    // It fills the notch: no edge runs through it, and it is outside.
    assert!(!poly(vec![[0.0, 2.0], [1.0, 1.0], [2.0, 2.0]]).within(&bow));
    for bad in [
        rect(0.0, 0.0, 0.0, 1.0),
        vec![[0.0, 0.0], [1.0, 1.0], [1.0, 0.0], [0.0, 1.0]],
        vec![[0.0, 0.0], [2.0, 0.0], [1.0, 0.0], [1.0, 1.0]],
        vec![[0.0, 0.0], [1.0, 0.0]],
        vec![[0.0, f64::NAN], [1.0, 0.0], [1.0, 1.0]],
    ] {
        assert!(Polygon::new(bad, "it").is_err());
    }
    assert_eq!(polygon::segment_segment([0.0, 0.0], [2.0, 2.0], [0.0, 2.0], [2.0, 0.0]), (0.0, [1.0, 1.0]));
}

#[test]
fn a_locked_object_stays() {
    let mut input = rooms(1.2);
    input.solids[2].locked = true;
    let p = problem(input, vec![slide(rect(0.0, 0.0, 3.9, 4.0))], vec![]);
    let out = answer(&p);
    assert_eq!(out.status, Status::Infeasible);
    assert_eq!((out.conflicts[0].of, out.conflicts[0].why), (Of::Freedom(Name::Solid(2)), Why::MayNotMove));
    assert!(out.alternatives.is_empty());
    assert_eq!(why(&check(&p, &[by(0.1, 0.0)])), [(Of::Lock(Name::Solid(2)), Why::MayNotMove)]);
    // One that nobody listed may not move either.
    let p = problem(rooms(1.2), vec![], vec![]);
    assert_eq!(why(&check(&p, &[by(0.1, 0.0)])), [(Of::Lock(Name::Solid(2)), Why::MayNotMove)]);
    assert_eq!(
        why(&check(&p, &[Move::Slide { object: 99, by: [1.0, 0.0] }])),
        [(Of::Lock(Name::Solid(99)), Why::MayNotMove)]
    );
}

#[test]
fn a_door_narrower_than_the_body_is_proved_impossible() {
    let all = || vec![slide(rect(0.0, 0.0, 3.9, 4.0))];
    let out = answer(&problem(rooms(0.89), all(), vec![WAY]));
    assert_eq!(out.status, Status::Infeasible);
    let c = &out.conflicts[0];
    assert_eq!((c.why, c.names.as_slice()), (Why::NoWay, [Name::Portal(0)].as_slice()));
    // Half of 0.89 m, less half of 0.9 m.
    assert!((c.witnesses[0].spare.unwrap() + 0.005).abs() < 1e-12);
    // One centimetre wider than the body, it fits, but not past the plinth, which leaves 0.4 m before the door.
    let out = answer(&problem(rooms(0.91), all(), vec![WAY]));
    assert_eq!(out.status, Status::Alternatives);
    assert_eq!(why(&out.unchanged), [(Of::Limit(0), Why::NoWay)]);
    // Exactly as wide as the body: neither.
    let out = answer(&problem(rooms(0.9), all(), vec![WAY]));
    assert_eq!((out.status, out.open), (Status::Exhausted, Some(Open::Unmeasured)));
    // Without a door the rooms are not joined.
    let mut shut = rooms(1.2);
    shut.portals.clear();
    let out = answer(&problem(shut, all(), vec![WAY]));
    assert_eq!(out.conflicts[0].witnesses[0].kind, WitnessKind::MissingLink);
}

#[test]
fn a_way_between_things_is_found_or_disproved() {
    // Two blocks across the whole of a room, with a gap of 1 m between them.
    let across = |gap: f64| {
        let mut i = rooms(1.2);
        i.solids[2] = solid("plinth", rect(2.0, 0.0, 2.5, 1.0));
        i.solids.push(solid("other", rect(2.0, 1.0 + gap, 2.5, 4.0)));
        check(&problem(i, vec![], vec![WAY]), &[])
    };
    assert!(across(1.0).permitted());
    assert!(across(0.95).permitted());
    let c = across(0.8);
    assert_eq!(why(&c), [(Of::Limit(0), Why::NoWay)]);
    assert!(
        c.failures[0].witnesses[0].names.contains(&Name::Solid(2))
            && c.failures[0].witnesses[0].names.contains(&Name::Solid(3))
    );
    // The body does not fit where it starts.
    let mut i = rooms(1.2);
    i.solids[2] = solid("plinth", rect(1.2, 1.5, 2.0, 2.5));
    let c = check(&problem(i, vec![], vec![WAY]), &[]);
    assert!((c.failures[0].witnesses[0].spare.unwrap() - (0.2 - 0.45)).abs() < 1e-12);
}

#[test]
fn a_drawn_route_needs_room_all_along() {
    let mut i = rooms(1.2);
    i.routes = vec![Route { id: "r".into(), points: vec![[1.0, 0.7], [3.0, 0.7], [3.0, 1.0]] }];
    // From (3, 1) to the plinth at z = 1.5 there is half a metre.
    let ask = |margin: f64| {
        check(&problem(i.clone(), vec![], vec![LimitKind::Route { route: 0, body: Footprint { margin, ..BODY } }]), &[])
    };
    let c = ask(0.0);
    assert!(c.permitted());
    assert!((c.witnesses[0].spare.unwrap() - 0.05).abs() < 1e-12);
    assert!(ask(0.05).permitted(), "exactly enough");
    let c = ask(0.06);
    assert_eq!(why(&c), [(Of::Limit(0), Why::NoRoom)]);
    assert_eq!(c.failures[0].witnesses[0].names, [Name::Solid(2)]);
    // Through a wall, and through an edge of a room where nothing is drawn.
    i.routes[0].points = vec![[3.0, 0.7], [5.0, 0.7]];
    assert_eq!(
        why(&check(&problem(i.clone(), vec![], vec![LimitKind::Route { route: 0, body: BODY }]), &[])),
        [(Of::Limit(0), Why::NoRoom)]
    );
    i.solids.clear();
    let c = check(&problem(i, vec![], vec![LimitKind::Route { route: 0, body: BODY }]), &[]);
    assert!(c.failures[0].witnesses.iter().all(|w| matches!(w.names[..], [Name::Room(_)])));
}

#[test]
fn an_unknown_size_height_or_door_is_never_a_yes_or_a_proof() {
    let codes = |i: PlanInput, l: LimitKind| {
        let p = problem(i, vec![], vec![l]);
        let out = answer(&p);
        assert_eq!((out.status, out.open, out.conflicts.len()), (Status::Exhausted, Some(Open::Unmeasured), 0));
        let f = &out.unchanged.failures[0];
        assert_eq!((f.why, f.answer()), (Why::Unknown, Answer::Unknown));
        f.unknowns.iter().map(|u| u.code).collect::<Vec<_>>()
    };
    let clear = || {
        let mut i = rooms(1.2);
        i.solids[2] = solid("plinth", rect(0.2, 0.2, 0.6, 0.6));
        i
    };
    let gap = LimitKind::Separation { objects: [0, 2], min: 0.5 };
    let sight = LimitKind::Visible { eye: [1.0, 1.6, 2.0], target: 1, points: vec![[3.9, 1.6, 3.0]] };
    assert!(answer(&problem(clear(), vec![], vec![WAY, gap.clone(), sight.clone()])).unchanged.permitted());
    let mut show = clear();
    show.solids[2].measured = false;
    for l in [WAY, gap, sight.clone(), LimitKind::Zone { object: 2, zone: poly(rect(0.0, 0.0, 4.0, 4.0)) }] {
        assert_eq!(codes(show.clone(), l), [UnknownCode::UnmeasuredSize]);
    }
    let mut vague = clear();
    vague.portals[0].measured = false;
    assert_eq!(codes(vague, WAY), [UnknownCode::UnmeasuredPortal]);
    // Something in the only way, and nobody knows whether it hangs above.
    let mut hangs = clear();
    hangs.solids[2] = Solid { base: None, ..solid("plinth", rect(2.0, 0.0, 2.5, 4.0)) };
    assert_eq!(codes(hangs.clone(), WAY), [UnknownCode::UnknownHeight]);
    assert_eq!(codes(hangs.clone(), sight.clone()), [UnknownCode::UnknownHeight]);
    hangs.solids[2] = Solid { opaque: None, ..solid("plinth", rect(2.0, 0.0, 2.5, 4.0)) };
    assert_eq!(codes(hangs.clone(), sight.clone()), [UnknownCode::UnknownOpacity]);
    hangs.solids[2].opaque = Some(false);
    assert!(check(&problem(hangs, vec![], vec![sight]), &[]).permitted());
    let mut unscaled = clear();
    unscaled.unit = None;
    assert!(Plan::build(unscaled, &Limits::MAX).unwrap().is_none());
}

/// The door can be anywhere on the straight wall that both rooms share. What blocks the way wherever that is, is a proof.
#[test]
fn a_door_of_unknown_width_does_not_hide_a_sure_no() {
    let route = LimitKind::Route { route: 0, body: BODY };
    let ask = |thing: Solid, far: P2, more: Vec<P2>| {
        let mut i = rooms(1.2);
        i.portals[0].measured = false;
        // Walls that are drawn beside it may give way to it.
        i.solids[2] = thing;
        // Corners in the middle of the shared wall, from high to low as the first room goes round.
        i.rooms[1].outline = rect(4.0, 0.0, 8.0, 4.0);
        i.rooms[1].outline.extend(more);
        i.routes = vec![Route { id: "r".into(), points: vec![[1.0, 2.0], far] }];
        let way = LimitKind::Passage { from: [1.0, 2.0], to: far, body: BODY };
        let c = check(&problem(i, vec![], vec![way, route.clone()]), &[]);
        [0, 1].map(|k| c.failures.iter().find(|f| f.of == Of::Limit(k)).map_or(Answer::Yes, |f| f.answer()))
    };
    let far = [7.0, 2.0];
    let case = |x: f64, a: f64, b: f64| solid("case", rect(x, a, x + 0.2, b));
    // From wall to wall. The outer walls stay, so there is no way round outside.
    assert_eq!(ask(case(5.0, 0.0, 4.0), far, vec![]), [Answer::No, Answer::No]);
    // 0.8 m are too little and 1 m is enough.
    assert_eq!(ask(case(5.0, 0.0, 3.2), far, vec![]), [Answer::No, Answer::No]);
    assert_eq!(ask(case(5.0, 0.0, 3.0), far, vec![]), [Answer::Unknown, Answer::No]);
    // A wall is not trusted to stay.
    assert_eq!(ask(wall("case", rect(5.0, 0.0, 5.2, 4.0)), far, vec![]), [Answer::Unknown, Answer::Unknown]);
    // Something in front of the drawn place. The door can be above it or below it, also past corners in a straight wall.
    for (a, b) in [(0.0, 2.8), (1.2, 4.0)] {
        for corners in [vec![], vec![[4.0, 2.7], [4.0, 1.3]]] {
            let mut thing = case(4.0, a, b);
            thing.outline = rect(4.0, a, 4.3, b);
            assert_eq!(ask(thing, far, corners), [Answer::Unknown, Answer::No], "{a} to {b}");
        }
    }
    // Two things that nobody knows, the door and how high a small thing hangs, and a pillar in the straight line.
    let mut i = rooms(1.2);
    i.portals[0].measured = false;
    i.solids[0] = Solid { base: None, ..solid("hangs", rect(2.0, 0.0, 2.2, 0.5)) };
    i.solids[2] = solid("pillar", rect(5.0, 1.8, 5.2, 2.2));
    let c = check(&problem(i, vec![], vec![WAY]), &[]);
    assert_eq!(c.failures[0].answer(), Answer::Unknown);
}

#[test]
fn sight_goes_over_beside_and_not_through() {
    // From 1.6 m high at x = 1 to 0.5 m high at x = 3.9. At the plinth, x = 2.5 to 3.5, the line falls from 1.031 to 0.652 m.
    let see = |top: f64, z: f64| {
        let mut i = rooms(1.2);
        i.solids[2] = Solid { top: Some(top), ..solid("plinth", rect(2.5, z, 3.5, z + 1.0)) };
        check(
            &problem(
                i,
                vec![],
                vec![LimitKind::Visible { eye: [1.0, 1.6, 3.0], target: 1, points: vec![[3.9, 0.5, 3.0]] }],
            ),
            &[],
        )
    };
    assert!(see(0.65, 2.5).permitted());
    let c = see(0.66, 2.5);
    assert_eq!(why(&c), [(Of::Limit(0), Why::Hidden)]);
    // It enters through the top, where the line is 0.66 m high.
    assert!((c.failures[0].witnesses[0].at[1] - 0.66).abs() < 1e-9);
    assert!(see(3.0, 1.9).permitted());
    let c = see(3.0, 2.0);
    assert_eq!(c.failures[0].unknowns[0].code, UnknownCode::GrazingRay);
    // Some points of a target are not all of them.
    let mut i = rooms(1.2);
    i.solids[2] = solid("plinth", rect(2.5, 2.8, 3.5, 3.5));
    let points = vec![[3.9, 1.0, 3.0], [3.9, 1.0, 2.6]];
    // Nothing may change, so a point that is hidden proves it.
    let out = answer(&problem(i, vec![], vec![LimitKind::Visible { eye: [1.0, 1.6, 3.0], target: 1, points }]));
    let c = &out.unchanged;
    assert_eq!((out.status, out.open), (Status::Infeasible, None));
    assert_eq!(why(c), [(Of::Limit(0), Why::HiddenInPart)]);
}

#[test]
fn hard_limits_win_over_goals() {
    // The goal wants the plinth at the wall, and the limit keeps it 1 m away: the best is 1 m away.
    let mut p = problem(
        rooms(1.2),
        vec![slide(rect(0.0, 0.0, 3.9, 4.0))],
        vec![LimitKind::Separation { objects: [0, 2], min: 1.0 }],
    );
    p.goals = vec![Goal {
        id: "near".into(),
        weight: 1000.0,
        scale: 1.0,
        kind: GoalKind::Placement { object: 2, at: [3.4, 0.5] },
    }];
    p.search = Search { seed: 5, budget: 4000, grid: 41 };
    let out = answer(&p);
    let best = &out.alternatives[0].layout;
    // The corner of the wall is at (3.9, 1.4) and the plinth is a square of 1 m. Straight left, it ends 1 m from the
    // wall at x = 2.9 with its middle at 2.4, and that is 1 m from the wish.
    let v = best.values[0].unwrap();
    assert!((1.0 - 1e-6..1.02).contains(&v), "{v}");
    assert!(out.baseline.complete && out.baseline.tried > 1000);
    // Weights only change the order.
    p.goals.push(Goal { id: "keep".into(), weight: 1e6, scale: 1.0, kind: GoalKind::Movement });
    let kept = answer(&p);
    assert!(
        kept.alternatives[0].layout.values[1].unwrap()
            < best.moves.iter().map(|m| if let Move::Slide { by, .. } = m { by[0].hypot(by[1]) } else { 0.0 }).sum()
    );
}

/// Turned rectangles, triangles and boxes against moves in every direction. The answers come from the definition.
#[test]
fn what_stays_covered_and_the_way_out() {
    let mut x = 230u64;
    let mut next = |lo: f64, hi: f64| {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        lo + (hi - lo) * (x % 1_000_003) as f64 / 1_000_003.0
    };
    // On paper: a box of 4 by 2 that moves by up to 0.5 leaves 3 by 1, and one that moves by 1 leaves nothing.
    let b = poly(rect(0.0, 0.0, 4.0, 2.0));
    assert_eq!(b.core(0.5).unwrap().points(), rect(0.5, 0.5, 3.5, 1.5));
    assert!(b.core(1.0).is_none() && b.core(f64::NAN).is_none() && b.core(-1.0).is_none());
    // Its nearest way out of a box that covers its last 0.7 m is 0.7 m along x. Beside each other there is none.
    assert!((b.depth(&poly(rect(3.3, -1.0, 6.0, 3.0))) - 0.7).abs() < 1e-12);
    assert_eq!(b.depth(&poly(rect(4.0, 0.0, 5.0, 1.0))), 0.0);
    let bent = poly(vec![[0.0, 0.0], [2.0, 0.0], [2.0, 1.0], [1.0, 1.0], [1.0, 2.0], [0.0, 2.0]]);
    assert!(bent.core(0.01).is_none() && bent.depth(&b) == 0.0);
    let (mut cores, mut deep) = (0, 0);
    for round in 0..3000 {
        let mut shape = || {
            let (c, w, d, t) = ([next(-2.0, 2.0), next(-2.0, 2.0)], next(0.2, 3.0), next(0.2, 3.0), next(0.0, 7.0));
            let corners = if round % 3 == 0 { vec![[-w, -d], [w, -d], [0.0, d]] } else { rect(-w, -d, w, d) };
            let (s, k) = t.sin_cos();
            poly(corners.iter().map(|p| [c[0] + k * p[0] - s * p[1], c[1] + s * p[0] + k * p[1]]).collect())
        };
        let (a, b) = (shape(), shape());
        let by = next(0.0, 1.5);
        if let Some(core) = a.core(by) {
            cores += 1;
            for k in 0..16 {
                let (s, c) = (f64::from(k) * std::f64::consts::TAU / 16.0).sin_cos();
                let there = a.moved([by * c, by * s]);
                assert!(core.points().iter().all(|p| there.distance(*p) < 1e-8 || there.overlaps(&poly(near(p)))));
            }
        }
        let out = a.depth(&b);
        assert_eq!(out > 0.0, a.overlaps(&b));
        if out > 1e-6 {
            deep += 1;
            let way = |far: f64, k: u32| {
                let (s, c) = (f64::from(k) * std::f64::consts::TAU / 720.0).sin_cos();
                a.moved([far * c, far * s]).overlaps(&b)
            };
            // Nowhere out a little before, and out in one direction a little after.
            assert!((0..720).all(|k| way(out * 0.9999 - 1e-8, k)), "{a:?} {b:?}");
            assert!((0..720).any(|k| !way(out * 1.001 + 1e-8, k)), "{a:?} {b:?}");
        }
    }
    assert!(cores > 800 && deep > 1000, "{cores} {deep}");
}
/// A very small box around a point.
fn near(p: &P2) -> Vec<P2> {
    rect(p[0] - 1e-9, p[1] - 1e-9, p[0] + 1e-9, p[1] + 1e-9)
}
/// What a move that is too short cannot do is proved, and one that is just long enough is not refused.
#[test]
fn a_move_that_is_too_short_is_proved() {
    let far = |max_move: f64, first: Vec<P2>, min: f64| {
        let mut input = rooms(1.2);
        input.solids = vec![wall("lamp", rect(1.9, 1.9, 2.1, 2.1)), solid("plinth", first)];
        let slide = Freedom::Slide { object: 1, zone: poly(rect(0.0, 0.0, 8.0, 4.0)), max_move };
        let out = answer(&problem(input, vec![slide], vec![LimitKind::Separation { objects: [1, 0], min }]));
        assert_eq!(out.status == Status::Infeasible, out.conflicts.iter().any(|c| c.why == Why::TooClose));
        out.status == Status::Infeasible
    };
    // The plinth of 1 m stands around the lamp of 0.2 m: 0.5 + 0.1 to get out, and 0.9 m more.
    let around = rect(1.5, 1.5, 2.5, 2.5);
    assert!(far(1.4999, around.clone(), 0.9));
    assert!(!far(1.5, around, 0.9));
    // Beside each other with 0.4 m between them.
    let beside = rect(2.5, 1.5, 3.5, 2.5);
    assert!(far(0.4999, beside.clone(), 0.9));
    assert!(!far(0.5, beside, 0.9));
    // A visitor of 0.9 m walks along z = 2. The plinth there would have to move by 0.95 m. If it may move by 0.4 m, its
    // middle of 0.2 m stays covered. If it may move by 0.6 m, nothing does. That is not enough either, and is not proved.
    let walk = |max_move: f64| {
        let mut input = rooms(1.2);
        input.routes = vec![Route { id: "walk".into(), points: vec![[1.0, 2.0], [7.0, 2.0]] }];
        let slide = Freedom::Slide { object: 2, zone: poly(rect(0.0, 0.0, 8.0, 4.0)), max_move };
        let out = answer(&problem(input, vec![slide], vec![LimitKind::Route { route: 0, body: BODY }]));
        (out.status, out.conflicts.first().map(|c| c.names.clone()))
    };
    assert_eq!(walk(0.4), (Status::Infeasible, Some(vec![Name::Solid(2)])));
    assert_eq!(walk(0.6), (Status::Exhausted, None));
}
#[test]
fn what_no_place_can_give_is_infeasible() {
    let far = |min| {
        answer(&problem(
            rooms(1.2),
            vec![slide(rect(0.0, 0.0, 3.9, 4.0))],
            vec![LimitKind::Separation { objects: [0, 2], min }],
        ))
    };
    // From the wall's corner at (3.9, 1.4) to the zone's farthest corner at (0, 4).
    let most = (3.9f64 * 3.9 + 2.6 * 2.6).sqrt();
    let out = far(4.7);
    assert_eq!(out.status, Status::Infeasible);
    assert!((out.conflicts[0].best_and_need.unwrap()[0] - most).abs() < 1e-12);
    // Nearly as far is impossible too, for a square of 1 m, but that is not proved: the search says that it ran out.
    let out = far(4.6);
    assert_eq!((out.status, out.conflicts.len()), (Status::Exhausted, 0));
    assert_eq!(out.failing[&Of::Limit(0)], 1 + out.baseline.tried + out.search.tried);
    // All 49 places of the grid are too near for sure. With 48 tries nobody knows that.
    assert_eq!((out.baseline.complete, out.open), (true, Some(Open::GridTried)));
    let mut few = problem(
        rooms(1.2),
        vec![slide(rect(0.0, 0.0, 3.9, 4.0))],
        vec![LimitKind::Separation { objects: [0, 2], min: 4.6 }],
    );
    // Something unknown beside it opens nothing, because each layout surely breaks the first limit.
    let mut i = rooms(1.2);
    i.solids.push(Solid { measured: false, ..solid("sketch", rect(7.0, 0.0, 7.5, 0.5)) });
    let gap = |b, min| LimitKind::Separation { objects: [0, b], min };
    let out = answer(&problem(i, vec![slide(rect(0.0, 0.0, 3.9, 4.0))], vec![gap(2, 4.6), gap(3, 0.1)]));
    // The third rule is that a moved object overlaps nothing, which is not known beside the sketch either.
    assert_eq!((out.failing.len(), out.open), (3, Some(Open::GridTried)));
    few.search.budget = 48;
    let out = answer(&few);
    assert_eq!((out.status, out.baseline.complete, out.open), (Status::Exhausted, false, Some(Open::Budget)));
    let nook = answer(&problem(
        rooms(1.2),
        vec![slide(rect(0.0, 0.0, 3.9, 4.0))],
        vec![LimitKind::Zone { object: 2, zone: poly(rect(0.0, 0.0, 0.9, 4.0)) }],
    ));
    assert_eq!(nook.conflicts[0].why, Why::LeavesZone);
}

fn cue(id: &str, start: Option<u64>, ticks: u64, tracks: &[&str]) -> Cue {
    Cue { id: id.into(), start, ticks, tracks: tracks.iter().map(|t| t.to_string()).collect() }
}
#[test]
fn cues_that_change_one_track_do_not_overlap() {
    let mut i = rooms(1.2);
    i.cues = vec![
        cue("dawn", Some(100), 50, &["lamp"]),
        cue("noon", Some(120), 50, &["lamp", "fan"]),
        cue("wind", Some(120), 90, &["fan"]),
        cue("wait", None, 10, &["bell"]),
    ];
    let shift = |earliest, latest| vec![Freedom::Shift { cue: 1, earliest, latest }];
    let clash = || LimitKind::NoClash { cues: vec![0, 1] };
    let mut p = problem(i.clone(), shift(0, 400), vec![clash()]);
    p.goals = vec![Goal { id: "still".into(), weight: 1.0, scale: 1.0, kind: GoalKind::Retiming }];
    p.search = Search { seed: 3, budget: 500, grid: 401 };
    let out = answer(&p);
    assert_eq!(why(&out.unchanged), [(Of::Limit(0), Why::TracksClash)]);
    // To start at 150 is free of dawn and not of wind, which has the fan from 120 to 210. To start at 50 is free of
    // both, and 70 ticks away. To start at 210 is 90 away.
    let best = &out.alternatives[0].layout;
    assert_eq!((best.moves.as_slice(), best.values[0]), ([Move::Shift { cue: 1, by: -70 }].as_slice(), Some(70.0)));
    assert!(out.baseline.complete);
    // Between 60 and 200 every start clashes with dawn or wind, though neither alone rules out all of them.
    p.freedoms = shift(60, 200);
    assert_eq!((answer(&p).status, answer(&p).open), (Status::Exhausted, Some(Open::GridTried)));
    // With dawn alone between 60 and 140, it is proved.
    p.freedoms = shift(60, 140);
    let out = answer(&p);
    assert_eq!(
        (out.status, out.conflicts[0].why, out.conflicts[0].names.len()),
        (Status::Infeasible, Why::TracksClash, 2)
    );
    // One that starts when the other ends does not clash. Two of no length at one tick do.
    let same = |a: Cue, b: Cue| {
        let mut j = rooms(1.2);
        j.cues = vec![a, b];
        check(&problem(j, vec![], vec![clash()]), &[]).permitted()
    };
    assert!(same(cue("a", Some(0), 10, &["t"]), cue("b", Some(10), 10, &["t"])));
    assert!(!same(cue("a", Some(5), 0, &["t"]), cue("b", Some(5), 0, &["t"])));
    assert!(same(cue("a", Some(5), 9, &["t"]), cue("b", Some(5), 9, &["u"])));
    let mut waits = problem(
        i,
        vec![],
        vec![LimitKind::Window { cue: 3, from: 0, to: 9 }, LimitKind::After { first: 3, then: 0, gap: 0 }],
    );
    let c = check(&waits, &[]);
    assert!(c.failures.len() == 2 && c.failures.iter().all(|f| f.unknowns[0].code == UnknownCode::WaitingCue));
    waits.limits[0].kind = LimitKind::Window { cue: 0, from: 100, to: 150 };
    waits.limits[1].kind = LimitKind::After { first: 0, then: 1, gap: 0 };
    assert_eq!(why(&check(&waits, &[])), [(Of::Limit(1), Why::TooEarly)]);
    waits.limits[0].kind = LimitKind::Window { cue: 0, from: 100, to: 149 };
    assert_eq!(why(&check(&waits, &[]))[0], (Of::Limit(0), Why::OutsideWindow));
    waits.limits[1].kind = LimitKind::After { first: 1, then: 2, gap: 1 };
    let out = answer(&waits);
    assert_eq!(out.conflicts.iter().map(|c| c.why).collect::<Vec<_>>(), [Why::OutsideWindow, Why::TooEarly]);
}

#[test]
fn a_ranking_brings_in_nothing_new() {
    let mut p = problem(rooms(1.2), vec![slide(rect(0.0, 0.0, 3.9, 4.0))], vec![WAY]);
    p.goals.push(Goal {
        id: "west".into(),
        weight: 1.0,
        scale: 1.0,
        kind: GoalKind::Placement { object: 2, at: [0.5, 3.5] },
    });
    let out = answer(&p);
    let mut order: Vec<(String, Vec<Move>)> =
        out.alternatives.iter().map(|a| (a.layout.id.clone(), a.layout.moves.clone())).collect();
    assert!(order.len() > 1);
    order.reverse();
    let go = |d: &Digest, o: &[(String, Vec<Move>)]| confirm(&p, d, o, &mut Work::unbounded());
    let back = go(&p.digest, &order).unwrap();
    assert_eq!(back.iter().map(|c| &c.id).collect::<Vec<_>>(), order.iter().map(|o| &o.0).collect::<Vec<_>>());
    assert_eq!(go(&Digest([8; 32]), &order).unwrap_err().code, Code::Stale);
    let one = |id: &str, m: Vec<Move>| go(&p.digest, &[(id.to_owned(), m)]).unwrap_err().code;
    assert_eq!(one("alt-000000000000", order[0].1.clone()), Code::NotFound);
    assert_eq!(one(&order[0].0, vec![by(0.5, 0.0)]), Code::NotFound);
    // Its id is right, and it stands in the wall.
    let bad = vec![by(0.9, -1.0)];
    assert_eq!(one(&id_of(&p.plan, &bad), bad), Code::NotFound);
    assert_eq!(one("unchanged", vec![]), Code::NotFound);
    // Two halves of a permitted move end at a permitted place, but no search gives a layout like that.
    let halves = |m: &Move| {
        if let Move::Slide { object, by } = m { Move::Slide { object: *object, by: by.map(|x| x / 2.0) } } else { *m }
    };
    let twice = tidy(&p.plan, &[halves(&order[0].1[0]); 2]);
    assert_eq!(one(&id_of(&p.plan, &twice), twice), Code::NotFound);
    assert_eq!(go(&p.digest, &[order[0].clone(), order[0].clone()]).unwrap_err().code, Code::MalformedInput);
}

#[test]
fn work_is_bounded_and_can_be_cancelled() {
    let mut p = problem(rooms(1.2), vec![slide(rect(0.0, 0.0, 3.9, 4.0))], vec![WAY]);
    p.search.budget = Problem::MAX_BUDGET;
    assert_eq!(solve(&p, 10, &mut Work::steps(100_000)).unwrap_err().code, Code::WorkBudget);
    let cancel = Cancel::default();
    cancel.cancel();
    assert_eq!(solve(&p, 10, &mut Work::new(u64::MAX, cancel)).unwrap_err().code, Code::Cancelled);
    for (budget, grid) in [(0, 7), (Problem::MAX_BUDGET + 1, 7), (1, 1), (1, Problem::MAX_GRID + 1)] {
        p.search = Search { seed: 0, budget, grid };
        assert_eq!(p.validate().unwrap_err().code, Code::MalformedInput);
    }
    let out =
        solve(&problem(rooms(1.2), vec![slide(rect(0.0, 0.0, 3.9, 4.0))], vec![]), 0, &mut Work::unbounded()).unwrap();
    assert!(out.alternatives.is_empty() && out.left_out > 0);
}

#[test]
fn a_scene_gives_its_objects_and_refuses_when_some_are_withheld() {
    let object = |id: &str, turn: [f64; 3]| Object {
        id: id.into(),
        parent: Link::None,
        kind: if id == "w" { "wall" } else { "prop" }.into(),
        placement: Some(Placement { position: [5.0, 1.0, 2.0], rotation: turn, scale: [1.0; 3] }),
        size: Some([4.0, 2.0, 2.0]),
        material: Link::None,
        visible: true,
        locked: id == "w",
        measured: true,
    };
    let cue = sceno_scene::Cue { id: "c".into(), order: 0, trigger: Trigger::Time(48), targets: vec![] };
    let mut input = SceneInput {
        key: key(),
        view: Digest([2; 32]),
        partial: false,
        space: Space::World,
        objects: vec![object("a", [0.0, 90.0, 0.0]), object("t", [30.0, 0.0, 0.0]), object("w", [0.0; 3])],
        lights: vec![],
        cameras: vec![],
        cues: vec![cue],
        rules: vec![],
    };
    let scene = |i: &SceneInput| Scene::build(i.clone(), &Limits::MAX, &mut Work::unbounded()).unwrap();
    let (solids, cues) = solids_of(&scene(&input)).unwrap();
    assert_eq!(cues, [("c".to_owned(), Some(48))]);
    // Turned a quarter, 4 × 2 m is 2 × 4 m.
    let a = poly(solids[0].outline.clone());
    assert!((a.size(0) - 2.0).abs() < 1e-9 && (a.size(1) - 4.0).abs() < 1e-9);
    assert_eq!((solids[0].base, solids[0].top, solids[0].measured), (Some(0.0), Some(2.0), true));
    assert!(!solids[1].measured, "a tilted box has no exact outline");
    assert!(solids[2].wall && solids[2].locked);
    input.objects[1].placement = None;
    assert_eq!(solids_of(&scene(&input)).unwrap_err().code, Code::Withheld);
}

#[test]
fn small_rules_that_random_cases_seldom_meet() {
    // Below a lamp that hangs at 3 m there is room for a plinth of 3 m, and not for one of 3.1 m.
    let under = |top: f64| {
        let mut i = rooms(1.2);
        i.solids[2].top = Some(top);
        i.solids.push(Solid { base: Some(3.0), top: Some(4.0), ..solid("lamp", rect(1.0, 1.0, 2.0, 2.0)) });
        check(&problem(i, vec![slide(rect(0.0, 0.0, 3.9, 4.0))], vec![]), &[by(-1.5, -0.5)])
    };
    assert!(under(3.0).permitted());
    assert_eq!(why(&under(3.1)), [(Of::Overlap, Why::Overlaps)]);

    // Half a micrometre goes up, as `Math.round` does, and a move of nothing is no move.
    let p = problem(rooms(1.2), vec![], vec![]);
    assert_eq!(tidy(&p.plan, &[by(0.000_000_5, -0.000_000_5)]), [by(0.000_001, 0.0)]);
    assert!(tidy(&p.plan, &[by(-0.000_000_5, 0.000_000_4)]).is_empty());

    // In the hollow of a U it is 1 m from all sides, though every corner of the zone is in the U.
    let mut i = rooms(1.2);
    i.solids[2] = solid("plinth", rect(3.0, 3.0, 3.2, 3.2));
    let u = vec![[0.0, 0.0], [2.8, 0.0], [2.8, 2.8], [2.5, 2.8], [2.5, 0.3], [0.3, 0.3], [0.3, 2.8], [0.0, 2.8]];
    i.solids.push(solid("u", u));
    let out = answer(&problem(
        i,
        vec![slide(rect(0.0, 0.0, 2.8, 2.8))],
        vec![LimitKind::Separation { objects: [2, 3], min: 0.9 }],
    ));
    assert_eq!((out.status, out.conflicts.len()), (Status::Alternatives, 0));

    // As good on one goal and better on the other.
    let goals = [("a", GoalKind::Movement), ("b", GoalKind::Retiming)].map(|(id, kind)| Goal {
        id: id.into(),
        weight: 1.0,
        scale: 1.0,
        kind,
    });
    let [x, y, z] = [[1.0, 2.0], [1.0, 3.0], [2.0, 1.0]].map(|v| v.map(Some));
    assert!(dominates(&goals, &x, &y) && !dominates(&goals, &y, &x) && !dominates(&goals, &x, &x));
    assert!(!dominates(&goals, &x, &z) && !dominates(&goals, &z, &x));

    // Two rooms meet and no wall is drawn there: nobody knows what stands between them.
    let mut i = rooms(1.2);
    i.solids = vec![solid("far", rect(6.0, 0.5, 7.0, 1.5))];
    let see = |z: f64| LimitKind::Visible { eye: [1.0, 1.6, z], target: 0, points: vec![[6.0, 1.6, 1.5]] };
    let c = check(&problem(i.clone(), vec![], vec![see(0.5)]), &[]);
    let unknown = |r| Unknown { code: UnknownCode::UnknownHeight, about: Some(Name::Room(r)) };
    assert_eq!(c.failures[0].unknowns, [unknown(0), unknown(1)]);
    // Through the door, from 1.4 to 2.6.
    assert!(check(&problem(i, vec![], vec![see(3.0)]), &[]).permitted());

    // Something that is only drawn stands across the whole room. That is no proof that there is no way.
    let mut i = rooms(1.2);
    i.solids[2] = Solid { measured: false, ..solid("plinth", rect(2.0, 0.0, 2.5, 4.0)) };
    let out = answer(&problem(i, vec![], vec![WAY]));
    assert_eq!((out.status, out.unchanged.failures[0].why), (Status::Exhausted, Why::Unknown));
}

/// Each was a wrong yes or a wrong proof once. The answers are by hand.
#[test]
fn what_a_review_found_stays_repaired() {
    let far = |i: &mut PlanInput| i.solids[2] = solid("plinth", rect(0.0, 0.0, 0.1, 0.1));
    let wide = |d: f64| LimitKind::Passage {
        from: [1.0, 2.0],
        to: [7.0, 2.0],
        body: Footprint { diameter: d, margin: 0.0, height: None },
    };
    // Doors that touch or overlap are one opening of 2 m. A gap of 0.1 m between them is a post.
    let two = |a: f64, b: f64, measured: bool| {
        let mut i = rooms(2.0);
        far(&mut i);
        i.solids.truncate(3);
        i.solids.drain(..2);
        let half = |id: &str, from: f64, to: f64, measured| Portal {
            id: id.into(),
            rooms: ["L".into(), "R".into()],
            jambs: [[4.0, from], [4.0, to]],
            measured,
        };
        i.portals = vec![half("d1", 1.0, a, true), half("d2", b, 3.0, measured)];
        i
    };
    for (a, b, d, want) in [
        (2.0, 2.0, 1.2, Status::Alternatives),
        (2.1, 1.9, 1.2, Status::Alternatives),
        (2.0, 2.0, 2.1, Status::Infeasible),
        (1.95, 2.05, 1.2, Status::Infeasible),
        (1.95, 2.05, 0.9, Status::Alternatives),
    ] {
        let out = answer(&problem(two(a, b, true), vec![], vec![wide(d)]));
        assert_eq!((out.status, out.open), (want, None), "{a} {b} {d}");
    }
    // The other one was never measured: no yes, and no proof.
    for (a, b) in [(2.0, 2.0), (1.95, 2.05)] {
        let out = answer(&problem(two(a, b, false), vec![], vec![wide(1.2)]));
        assert_eq!((out.status, why(&out.unchanged)), (Status::Exhausted, vec![(Of::Limit(0), Why::Unknown)]));
    }

    // 0.4 + 0.2 is not quite 0.6, and 3 × 0.0254 is not quite 0.0762.
    let mut i = rooms(1.2);
    i.solids = vec![
        solid("a", rect(1.0, 1.0, 1.1, 1.1)),
        solid("b", rect(0.6, 0.0, 1.0, 1.0)),
        solid("c", rect(0.1, 0.0, 0.4, 1.0)),
    ];
    let p = problem(i, vec![slide(rect(0.0, 0.0, 4.0, 4.0))], vec![]);
    assert!(check(&p, &[by(0.2, 0.0)]).permitted());
    assert_eq!(why(&check(&p, &[by(0.200_001, 0.0)])), [(Of::Overlap, Why::Overlaps)]);
    let mut i = rooms(1.2);
    i.unit = Some(LengthUnit::In);
    i.portals.clear();
    i.solids = vec![solid("box", rect(3.0, 3.0, 9.0, 9.0))];
    let zone = |x: f64| LimitKind::Zone { object: 0, zone: poly(rect(x, 0.0, 1.0, 1.0)) };
    assert_eq!(answer(&problem(i.clone(), vec![], vec![zone(0.0762)])).status, Status::Alternatives);
    assert_eq!(answer(&problem(i, vec![], vec![zone(0.0763)])).status, Status::Infeasible);

    // A line out of the room through its corner crosses an edge where no wall is drawn.
    let mut i = rooms(1.2);
    let corner = [5.74, 3.74];
    i.rooms = vec![Room { id: "L".into(), outline: vec![[0.0, 0.0], [4.6, 0.0], corner, [0.0, 4.0]] }];
    i.portals.clear();
    for k in 1..200 {
        let eye = [0.9, 1.6, 0.5 + 0.015 * f64::from(k)];
        let to = [0, 1].map(|n| corner[n] + 0.7 * (corner[n] - [eye[0], eye[2]][n]));
        i.solids = vec![solid("far", rect(to[0] - 0.1, to[1] - 0.1, to[0] + 0.1, to[1] + 0.1))];
        let see = LimitKind::Visible { eye, target: 0, points: vec![[to[0], 1.6, to[1]]] };
        assert_eq!(why(&check(&problem(i.clone(), vec![], vec![see]), &[])), [(Of::Limit(0), Why::Unknown)], "{k}");
    }

    // Within an L the line only crosses where an edge would go on.
    i.rooms[0].outline = vec![[0.0, 0.0], [4.0, 0.0], [4.0, 2.0], [2.0, 2.0], [2.0, 4.0], [0.0, 4.0]];
    i.solids = vec![solid("near", rect(1.5, 0.5, 2.0, 1.0))];
    let see = LimitKind::Visible { eye: [0.5, 1.6, 3.0], target: 0, points: vec![[1.5, 1.6, 1.0]] };
    assert!(check(&problem(i, vec![], vec![see]), &[]).permitted());

    // One that is only drawn has no sure place and is not surely seen.
    let mut i = rooms(1.2);
    i.solids[2].measured = false;
    let see = LimitKind::Visible { eye: [1.0, 1.6, 2.0], target: 2, points: vec![[2.5, 0.5, 2.0]] };
    let p = problem(i, vec![slide(rect(0.0, 0.0, 3.9, 4.0))], vec![see]);
    let c = check(&p, &[by(-0.5, 0.0)]);
    let me = Of::Freedom(Name::Solid(2));
    assert_eq!(
        why(&c),
        [(me, Why::Unknown), (Of::Overlap, Why::Unknown), (Of::Overlap, Why::Unknown), (Of::Limit(0), Why::Unknown)]
    );
    assert_eq!(answer(&p).status, Status::Exhausted);

    // A floor is no obstacle, and a step of 1 cm is one.
    let mut i = rooms(1.2);
    far(&mut i);
    i.routes = vec![Route { id: "r".into(), points: vec![[1.0, 2.0], [7.0, 2.0]] }];
    for (top, want) in [(0.0, true), (0.01, false)] {
        i.solids[2] = Solid { base: Some(-0.1), top: Some(top), ..solid("floor", rect(0.0, 0.0, 8.0, 4.0)) };
        let route = LimitKind::Route { route: 0, body: BODY };
        assert_eq!(check(&problem(i.clone(), vec![], vec![WAY, route]), &[]).permitted(), want);
    }

    // Nothing is known about a route outside every room.
    let mut i = rooms(1.2);
    i.routes = vec![Route { id: "r".into(), points: vec![[100.0, 100.0], [110.0, 100.0]] }];
    let p = problem(i, vec![], vec![LimitKind::Route { route: 0, body: BODY }]);
    assert!(Checker::new(&p).unwrap_err().detail.contains("in no room"));

    // The best place of the grid is at exactly 0.1 m.
    let mut i = rooms(1.2);
    i.solids[2] = solid("plinth", rect(1.0, 1.0, 1.5, 1.5));
    let reach = Freedom::Slide { object: 2, zone: poly(rect(0.0, 0.0, 3.0, 3.0)), max_move: 0.1 };
    let mut p = problem(i, vec![reach], vec![]);
    p.search.grid = 3;
    let out = answer(&p);
    // Four places beside it. The corners of the square are farther than 0.1 m.
    assert!(out.baseline.complete && out.baseline.tried == 4 && out.baseline.permitted == 4, "{:?}", out.baseline);

    // A door round a corner is none.
    let ell = vec![[0.0, 0.0], [4.0, 0.0], [4.0, 2.0], [2.0, 2.0], [2.0, 4.0], [0.0, 4.0]];
    let rest = vec![[4.0, 2.0], [4.0, 4.0], [2.0, 4.0], [2.0, 2.0]];
    let mut i = rooms(1.2);
    i.rooms = vec![Room { id: "L".into(), outline: ell }, Room { id: "R".into(), outline: rest }];
    i.portals[0].jambs = [[3.5, 2.0], [2.0, 3.5]];
    assert!(Plan::build(i.clone(), &Limits::MAX).is_err());
    i.portals[0].jambs = [[3.5, 2.0], [2.5, 2.0]];
    assert!(Plan::build(i, &Limits::MAX).is_ok());
}

/// Small questions that once took seconds or gigabytes within a few steps.
#[test]
fn steps_are_counted_where_the_work_is() {
    let costs = |p: &Problem, least: u64| {
        let mut work = Work::steps(1 << 40);
        let _ = Checker::new(p).unwrap().check(&[], &mut work).unwrap();
        let used = (1 << 40) - work.left();
        assert!(used >= least, "{used} of {least}");
        let e = solve(p, 10, &mut Work::steps(least / 2)).unwrap_err();
        assert_eq!(e.code, Code::WorkBudget);
    };
    let round = |x: f64| -> Vec<P2> {
        (0..1024).map(|k| f64::from(k) * std::f64::consts::TAU / 1024.0).map(|a| [x + a.cos(), 2.0 + a.sin()]).collect()
    };
    let mut i = rooms(1.2);
    i.solids = vec![solid("a", round(2.0)), solid("b", round(6.0))];
    costs(&problem(i, vec![], vec![LimitKind::Separation { objects: [0, 1], min: 1.0 }]), 1 << 20);

    let mut i = rooms(1.2);
    i.solids.extend((0..500).map(|k| solid(&format!("s{k}"), rect(1.0, 1.0, 1.5, 1.5))));
    let points: Vec<P2> = (0..2000).map(|k| [2.0 + 0.0001 * f64::from(k), 2.0]).collect();
    i.routes = vec![Route { id: "r".into(), points }];
    costs(&problem(i.clone(), vec![], vec![LimitKind::Route { route: 0, body: BODY }]), 1_000_000);

    // Every solid hides every point. Each point keeps one, and not all.
    i.solids[2] = solid("plinth", rect(2.5, 0.5, 3.5, 2.5));
    let see = LimitKind::Visible { eye: [0.5, 0.5, 1.2], target: 2, points: vec![[2.5, 0.5, 1.2]; 2000] };
    let p = problem(i.clone(), vec![], vec![see]);
    costs(&p, 2000 * 2000);
    assert_eq!(check(&p, &[]).failures[0].witnesses.len(), 1000 + 1998);
    let many = LimitKind::Visible { eye: [0.5, 0.5, 1.2], target: 2, points: vec![[2.5, 0.5, 1.2]; 10_001] };
    assert!(Checker::new(&problem(i, vec![], vec![many])).is_err());

    let mut i = rooms(1.2);
    let names = |c: &str| (0..20_000).map(|k| format!("{c}{k}")).collect::<Vec<_>>();
    i.cues = ["a", "b"].map(|c| Cue { tracks: names(c), ..cue(c, Some(0), 5, &[]) }).to_vec();
    costs(&problem(i.clone(), vec![], vec![LimitKind::NoClash { cues: vec![0, 1] }]), 40_000);
    assert!(Checker::new(&problem(i.clone(), vec![], vec![LimitKind::NoClash { cues: vec![0, 1, 0] }])).is_err());
    i.cues[0].start = Some(1 << 53);
    assert!(Plan::build(i, &Limits::MAX).is_err());

    // A cue without a choice beside a long list. The order of the grid was quadratic.
    let mut i = rooms(1.2);
    i.cues = vec![cue("c", Some(5), 5, &[])];
    let fixed = Freedom::Shift { cue: 0, earliest: 5, latest: 5 };
    let mut p = problem(i, vec![slide(rect(0.0, 0.0, 3.9, 4.0)), fixed], vec![]);
    (p.search.budget, p.search.grid) = (20_000, 201);
    let start = std::time::Instant::now();
    assert_eq!(solve(&p, 10, &mut Work::unbounded()).unwrap().baseline.tried, 20_000);
    assert!(start.elapsed().as_secs() < 20, "{:?}", start.elapsed());
}

/// Broken versions that a second review found unnoticed.
#[test]
fn what_stays_may_stay_and_what_is_kept_is_small() {
    // The plinth stands 0.9 m from the box, and no place of its zone is so far away. It may stay.
    let mut i = rooms(1.2);
    i.solids = vec![
        solid("box", rect(3.0, 0.0, 3.5, 0.5)),
        solid("x", rect(0.0, 3.9, 0.1, 4.0)),
        solid("plinth", rect(1.6, 0.0, 2.1, 0.5)),
    ];
    let gap = LimitKind::Separation { objects: [0, 2], min: 0.9 };
    let near = slide(rect(2.2, 0.0, 2.9, 0.6));
    assert_eq!(answer(&problem(i.clone(), vec![near.clone()], vec![gap])).status, Status::Alternatives);
    let more = LimitKind::Separation { objects: [0, 2], min: 0.91 };
    assert_eq!(answer(&problem(i, vec![near], vec![more])).status, Status::Infeasible);
    // The same for a cue: it starts at 5, may go to 20 or later, and has to end by 10.
    let mut i = rooms(1.2);
    i.cues = vec![cue("c", Some(5), 5, &[])];
    let later = Freedom::Shift { cue: 0, earliest: 20, latest: 30 };
    let by_ten = |to: u64| LimitKind::Window { cue: 0, from: 0, to };
    assert_eq!(answer(&problem(i.clone(), vec![later.clone()], vec![by_ten(10)])).status, Status::Alternatives);
    assert_eq!(answer(&problem(i, vec![later], vec![by_ten(9)])).status, Status::Infeasible);

    // A door that nobody measured may be anywhere in its wall, so the wall hides nothing for sure.
    let mut i = rooms(1.2);
    i.solids[2] = solid("far", rect(6.0, 0.4, 6.5, 0.9));
    let see = LimitKind::Visible { eye: [1.0, 1.6, 0.5], target: 2, points: vec![[6.0, 1.6, 0.5]] };
    assert_eq!(why(&check(&problem(i.clone(), vec![], vec![see.clone()]), &[])), [(Of::Limit(0), Why::Hidden)]);
    i.portals[0].measured = false;
    let c = check(&problem(i, vec![], vec![see]), &[]);
    assert_eq!(c.failures[0].unknowns, [Unknown { code: UnknownCode::UnmeasuredPortal, about: Some(Name::Portal(0)) }]);

    // A layout with 900 limits has 900 witnesses. The answer has them, and each limit costs a step.
    let mut i = rooms(1.2);
    i.routes = vec![Route { id: "r".into(), points: vec![[1.0, 3.5], [2.0, 3.5]] }];
    i.solids[2] = solid("plinth", rect(1.0, 1.0, 1.5, 1.5));
    let mut p = problem(i, vec![slide(rect(0.0, 0.0, 3.0, 2.0))], vec![LimitKind::Route { route: 0, body: BODY }; 900]);
    p.search.budget = 20;
    let out = answer(&p);
    assert!(out.unchanged.permitted() && out.alternatives[0].layout.witnesses.len() == 900);
}
