//! Does the solver find a layout wherever there is one, and does it say "proved" only where there is none (#341)?
//!
//! The reference here is complete and shares no code with the solver. One box slides among boxes that stand still, all
//! of them square to the axes and in whole quarters of a metre. The places where it may stand are then a closed area
//! with sides along the axes. The point of it that is nearest to the start is the start itself, the foot of a square
//! on a side, or a corner. All of these are pairs of an x and a z from two short lists, so whole numbers decide it.
//! `scripts/layout-coverage.py` asks the built program the same in Python, and has the ten cases of the planner.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]
use sceno_constraints::*;
use sceno_geometry::Polygon;
use sceno_types::*;

/// x0, z0, x1, z1 in quarters of a metre.
type Box4 = [i64; 4];
const Q: f64 = 0.25;
const ROOM: Box4 = [0, 0, 48, 40];

fn rect(b: Box4) -> Vec<P2> {
    let [x0, z0, x1, z1] = b.map(|v| v as f64 * Q);
    vec![[x0, z0], [x1, z0], [x1, z1], [x0, z1]]
}
#[derive(Clone, Debug)]
struct Case {
    mover: Box4,
    others: Vec<Box4>,
    zone: Box4,
    reach: i64,
}
impl Case {
    fn input(&self) -> PlanInput {
        let solid = |id: String, b: Box4, locked: bool| Solid {
            id,
            wall: false,
            outline: rect(b),
            base: Some(0.0),
            top: Some(2.0),
            opaque: Some(true),
            locked,
            measured: true,
        };
        let mut solids = vec![solid("mover".into(), self.mover, false)];
        solids.extend(self.others.iter().enumerate().map(|(i, b)| solid(format!("other-{i}"), *b, true)));
        PlanInput {
            key: SceneKey { project: "p".into(), scene: "s".into(), revision: 1, digest: Digest([1; 32]) },
            unit: Some(LengthUnit::M),
            rooms: vec![Room { id: "room".into(), outline: rect(ROOM) }],
            solids,
            portals: vec![],
            routes: vec![],
            cues: vec![],
        }
    }
    fn question(&self, search: Search) -> Problem {
        let poly = |b: Box4| Polygon::new(rect(b), "a zone").unwrap();
        Problem {
            plan: Plan::build(self.input(), &Limits::MAX).unwrap().unwrap(),
            freedoms: vec![Freedom::Slide { object: 0, zone: poly(ROOM), max_move: self.reach as f64 * Q }],
            limits: vec![Limit { id: "in".into(), kind: LimitKind::Zone { object: 0, zone: poly(self.zone) } }],
            goals: vec![Goal { id: "still".into(), weight: 1.0, scale: 1.0, kind: GoalKind::Movement }],
            search,
            digest: Digest([7; 32]),
        }
    }
    fn at(&self, [x, z]: [i64; 2]) -> Box4 {
        let m = self.mover;
        [m[0] + x, m[1] + z, m[2] + x, m[3] + z]
    }
    fn permitted(&self, by: [i64; 2]) -> bool {
        let b = self.at(by);
        let inside = |z: Box4| b[0] >= z[0] && b[1] >= z[1] && b[2] <= z[2] && b[3] <= z[3];
        let apart = |o: &Box4| b[0] >= o[2] || o[0] >= b[2] || b[1] >= o[3] || o[1] >= b[3];
        inside(self.zone)
            && inside(ROOM)
            && self.others.iter().all(apart)
            && by[0] * by[0] + by[1] * by[1] <= self.reach * self.reach
    }
    /// The square of the shortest permitted way, in quarters of a metre, or none if no way is permitted.
    fn nearest(&self) -> Option<i64> {
        let list = |k: usize| {
            let (lo, hi) = (self.mover[k], self.mover[k + 2]);
            let sides = |b: &Box4| [b[k] - lo, b[k + 2] - hi];
            let contact = |b: &Box4| [b[k] - hi, b[k + 2] - lo];
            let mut all = vec![0];
            all.extend(sides(&self.zone).into_iter().chain(sides(&ROOM)));
            all.extend(self.others.iter().flat_map(contact));
            all
        };
        let (xs, zs) = (list(0), list(1));
        let pairs = xs.iter().flat_map(|x| zs.iter().map(|z| [*x, *z]));
        pairs.filter(|by| self.permitted(*by)).map(|[x, z]| x * x + z * z).min()
    }
}
struct Random(u64);
impl Random {
    /// From `lo` to `hi`, both included.
    fn from(&mut self, lo: i64, hi: i64) -> i64 {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        lo + ((self.0 >> 33) % (hi - lo + 1) as u64) as i64
    }
    fn rect(&mut self, least: i64, most: i64) -> Box4 {
        let (w, d) = (self.from(least, most), self.from(least, most));
        let (x, z) = (self.from(ROOM[0], ROOM[2] - w), self.from(ROOM[1], ROOM[3] - d));
        [x, z, x + w, z + d]
    }
    fn case(&mut self) -> Case {
        let mover = self.rect(2, 8);
        let apart = |o: &Box4| mover[0] >= o[2] || o[0] >= mover[2] || mover[1] >= o[3] || o[1] >= mover[3];
        let many = self.from(0, 6);
        let others = (0..many).map(|_| self.rect(2, 16)).filter(apart).collect();
        Case { mover, others, zone: self.rect(4, 24), reach: self.from(2, 40) }
    }
}
const SEARCH: Search = Search { seed: 1, budget: 2000, grid: 15 };

#[test]
fn it_never_contradicts_the_complete_reference_and_misses_few() {
    let mut random = Random(341);
    let (mut there, mut found, mut proved, mut none, mut far) = (0, 0, 0, 0, 0.0f64);
    let mut missed = vec![];
    // A debug build is slow. It sees the first 400 of the same scenes.
    let many = if cfg!(debug_assertions) { 400 } else { 1500 };
    for n in 0..many {
        let case = random.case();
        let p = case.question(SEARCH);
        let out = solve(&p, 64, &mut Work::unbounded()).unwrap();
        let mut checker = Checker::new(&p).unwrap();
        assert!(checker.check(&[], &mut Work::unbounded()).unwrap().permitted() == case.permitted([0, 0]), "{case:?}");
        match (case.nearest(), out.status) {
            (Some(way), Status::Alternatives) => {
                (there, found) = (there + 1, found + 1);
                let best = out.alternatives[0].loss;
                let least = (way as f64).sqrt() * Q;
                assert!(best >= least - 1e-9, "{n}: {best} is better than the best there is, {least}: {case:?}");
                far = far.max(best - least);
            }
            (Some(_), Status::Exhausted) => {
                there += 1;
                missed.push(n);
            }
            (None, Status::Infeasible) => (none, proved) = (none + 1, proved + 1),
            (None, Status::Exhausted) => none += 1,
            (way, said) => panic!("{n}: the reference has {way:?} and the solver says {said:?}: {case:?}"),
        }
    }
    println!(
        "{found} of {there} found, at most {far:.3} m farther than needed, missed {missed:?}; {proved} of {none} proved"
    );
    assert!(there * 4 > many && none * 4 > many, "{there} and {none} are too few to say anything");
    assert!(found == there, "{found} of {there}");
    assert!(proved * 100 >= none * 80, "{proved} of {none}");
}

/// The eight layouts of `route-order`, in centimetres: where the third stop is, where the second one is, and that it
/// has to stand to the right of it. The zone is the one that the planner sends: from there to the wall of the room.
#[test]
fn a_zone_that_is_out_of_reach_is_proved_and_not_tried() {
    let cases = [(1200, 300), (1609, 402), (1599, 400), (1331, 333), (1765, 441), (1523, 381)];
    for (width, second) in cases {
        let (half, edge) = (f64::from(width) / 200.0, f64::from(second) / 100.0 + 1e-5 - 0.5);
        let poly =
            |x0: f64, x1: f64| Polygon::new(vec![[x0, -4.0], [x1, -4.0], [x1, 4.0], [x0, 4.0]], "a zone").unwrap();
        let case = Case { mover: [0, 0, 4, 4], others: vec![], zone: ROOM, reach: 12 };
        let ask = |reach: f64| {
            let mut p = case.question(SEARCH);
            let square = vec![[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
            let mut input = case.input();
            input.rooms[0].outline = poly(-half, half).points().to_vec();
            input.solids[0].outline = square;
            p.plan = Plan::build(input, &Limits::MAX).unwrap().unwrap();
            p.freedoms = vec![Freedom::Slide { object: 0, zone: poly(-half, half), max_move: reach }];
            p.limits = vec![Limit { id: "right".into(), kind: LimitKind::Zone { object: 0, zone: poly(edge, half) } }];
            solve(&p, 64, &mut Work::unbounded()).unwrap()
        };
        let (short, long) = (ask(3.0), ask(f64::from(second) / 100.0 + 0.5));
        assert_eq!((short.status, short.open, short.search.tried), (Status::Infeasible, None, 0), "{second}");
        let c = &short.conflicts[0];
        assert_eq!((c.of, c.why, c.names.as_slice()), (Of::Limit(0), Why::LeavesZone, &[Name::Solid(0)][..]));
        let [reach, needed] = c.best_and_need.unwrap();
        assert!(reach == 3.0 && (needed - f64::from(second) / 100.0 - 1e-5).abs() < 1e-9, "{needed}");
        assert_eq!(long.status, Status::Alternatives, "{second}");
    }
}
#[test]
fn a_zone_just_within_reach_is_no_proof() {
    // Three to the right and four up are five, in quarters of a metre.
    let case = |reach| Case { mover: [0, 0, 4, 4], others: vec![], zone: [3, 4, 7, 8], reach };
    let say = |c: &Case| solve(&c.question(SEARCH), 64, &mut Work::unbounded()).unwrap();
    assert_eq!((case(5).nearest(), case(4).nearest()), (Some(25), None));
    assert_eq!(say(&case(4)).status, Status::Infeasible);
    // Exactly one place is left. To miss it is allowed, to call it impossible is not.
    assert_ne!(say(&case(5)).status, Status::Infeasible);
    assert_eq!(say(&case(6)).status, Status::Alternatives);
}
#[test]
fn a_zone_outside_of_its_own_zone_is_proved_however_far_it_may_move() {
    let mut p = Case { mover: [0, 0, 4, 4], others: vec![], zone: [20, 20, 30, 30], reach: 400 }.question(SEARCH);
    p.freedoms =
        vec![Freedom::Slide { object: 0, zone: Polygon::new(rect([0, 0, 22, 40]), "own").unwrap(), max_move: 100.0 }];
    let out = solve(&p, 64, &mut Work::unbounded()).unwrap();
    assert_eq!((out.status, out.conflicts.len(), out.conflicts[0].best_and_need), (Status::Infeasible, 1, None));
    // It may stay where it is, also when that is outside of the zone that it may move in.
    p.freedoms =
        vec![Freedom::Slide { object: 0, zone: Polygon::new(rect([20, 20, 40, 40]), "own").unwrap(), max_move: 1.0 }];
    p.limits = vec![Limit {
        id: "in".into(),
        kind: LimitKind::Zone { object: 0, zone: Polygon::new(rect([0, 0, 8, 8]), "here").unwrap() },
    }];
    assert_eq!(solve(&p, 64, &mut Work::unbounded()).unwrap().status, Status::Alternatives);
}
#[test]
fn a_slanted_zone_is_proved_by_its_sides() {
    // The half of a square below its diagonal. The box around it is touched long before the zone itself.
    let mut p = Case { mover: [20, 20, 24, 24], others: vec![], zone: ROOM, reach: 8 }.question(SEARCH);
    let zone = |turned: bool| {
        let mut corners = vec![[0.0, 0.0], [8.0, 0.0], [0.0, 8.0]];
        if turned {
            corners.reverse();
        }
        LimitKind::Zone { object: 0, zone: Polygon::new(corners, "half").unwrap() }
    };
    for turned in [false, true] {
        // The corner at (6, 6) is 4 / √2 = 2.83 m beyond the line x + z = 8.
        for (reach, want) in [(2.8, Status::Infeasible), (2.9, Status::Alternatives)] {
            p.limits = vec![Limit { id: "half".into(), kind: zone(turned) }];
            p.freedoms =
                vec![Freedom::Slide { object: 0, zone: Polygon::new(rect(ROOM), "own").unwrap(), max_move: reach }];
            p.search.budget = 20_000;
            p.search.grid = 101;
            assert_eq!(solve(&p, 64, &mut Work::unbounded()).unwrap().status, want, "{turned} {reach}");
        }
    }
}
#[test]
fn the_order_of_the_question_changes_no_layout_and_a_lock_does() {
    let mut random = Random(77);
    let mut seen = [0; 2];
    for _ in 0..200 {
        let case = random.case();
        let mut p = case.question(SEARCH);
        let extra = |i: u32| Limit { id: format!("gap-{i}"), kind: LimitKind::Separation { objects: [0, i], min: Q } };
        p.limits.extend((1..=case.others.len() as u32).map(extra));
        let one = solve(&p, 64, &mut Work::unbounded()).unwrap();
        p.limits.reverse();
        let other = solve(&p, 64, &mut Work::unbounded()).unwrap();
        let ids = |o: &Outcome| o.alternatives.iter().map(|a| a.layout.id.clone()).collect::<Vec<_>>();
        assert_eq!((one.status, ids(&one)), (other.status, ids(&other)));
        let mut input = case.input();
        input.solids[0].locked = true;
        p.plan = Plan::build(input, &Limits::MAX).unwrap().unwrap();
        let locked = solve(&p, 64, &mut Work::unbounded()).unwrap();
        assert_eq!((locked.status, locked.alternatives.len()), (Status::Infeasible, 0));
        assert!(locked.conflicts.iter().any(|c| c.why == Why::MayNotMove));
        seen[usize::from(one.status == Status::Alternatives)] += 1;
    }
    assert!(seen.iter().all(|n| *n > 20), "{seen:?}");
}
/// Two goals that pull apart give a long list. Each size is the beginning of every longer one.
#[test]
fn a_shorter_list_is_the_beginning_of_a_longer_one() {
    let mut p = Case { mover: [0, 0, 4, 4], others: vec![[20, 0, 24, 30]], zone: ROOM, reach: 200 }.question(SEARCH);
    p.goals.push(Goal {
        id: "wish".into(),
        weight: 1.0,
        scale: 1.0,
        kind: GoalKind::Placement { object: 0, at: [11.0, 9.0] },
    });
    p.search = Search { seed: 1, budget: 20_000, grid: 101 };
    let all = solve(&p, usize::MAX, &mut Work::unbounded()).unwrap();
    let ids: Vec<_> = all.alternatives.iter().map(|a| a.layout.id.clone()).collect();
    assert!(ids.len() > 128 && all.left_out == 0, "{}", ids.len());
    for keep in [1, 16, 63, 64, 65, 128] {
        let some = solve(&p, keep, &mut Work::unbounded()).unwrap();
        assert_eq!(some.alternatives.iter().map(|a| a.layout.id.clone()).collect::<Vec<_>>(), ids[..keep]);
        assert_eq!(some.left_out as usize, ids.len() - keep);
    }
}
/// Where just one place is left, a grid and a search that look between the walls do not hit it.
#[test]
fn a_place_that_just_fits_is_found_and_counted_apart() {
    // Two walls with a gap that is as wide as the box, behind which nothing else is free.
    let mut case =
        Case { mover: [0, 0, 4, 4], others: vec![[13, 0, 17, 40], [21, 0, 25, 40]], zone: [14, 0, 25, 40], reach: 30 };
    let out = solve(&case.question(SEARCH), 64, &mut Work::unbounded()).unwrap();
    let edges = out.edges.unwrap();
    assert_eq!((out.status, out.baseline.permitted, out.search.permitted), (Status::Alternatives, 0, 0));
    assert!(edges.permitted > 0 && edges.tried >= edges.permitted);
    let Move::Slide { by, .. } = out.alternatives[0].layout.moves[0] else { panic!() };
    assert_eq!((case.nearest(), by), (Some(17 * 17), [4.25, 0.0]));
    // Narrower by a quarter: nothing, and only the grid and the search count what failed.
    case.others[1][0] = 20;
    let out = solve(&case.question(SEARCH), 64, &mut Work::unbounded()).unwrap();
    assert_eq!((case.nearest(), out.status), (None, Status::Exhausted));
    let edges = out.edges.unwrap();
    assert!(edges.tried > 0 && edges.permitted == 0);
    let most = out.failing.values().max().copied().unwrap();
    assert!(most <= 1 + out.baseline.tried + out.search.tried, "{most}");
}
#[test]
fn a_distance_that_just_fits_is_found() {
    // The zone holds the box exactly at the distance that is asked for, in both directions of the pair.
    for objects in [[0, 1], [1, 0]] {
        let case = Case { mover: [0, 0, 4, 4], others: vec![[30, 0, 34, 40]], zone: [19, 0, 40, 40], reach: 30 };
        let mut p = case.question(SEARCH);
        p.limits.push(Limit { id: "apart".into(), kind: LimitKind::Separation { objects, min: 7.0 * Q } });
        let out = solve(&p, 64, &mut Work::unbounded()).unwrap();
        assert_eq!((out.status, out.baseline.permitted + out.search.permitted), (Status::Alternatives, 0));
        let Move::Slide { by, .. } = out.alternatives[0].layout.moves[0] else { panic!() };
        assert_eq!(by, [4.75, 0.0]);
    }
}
/// A cue of ten ticks that fits at one start only, among a million of them.
#[test]
fn a_start_that_just_fits_is_found() {
    const FAR: u64 = 1_000_003;
    let cue = |id: &str, start: u64, ticks: u64| Cue {
        id: id.into(),
        tracks: vec!["light".into()],
        start: Some(start),
        ticks,
    };
    let ask = |others: [[u64; 2]; 2], limits: Vec<LimitKind>| {
        let mut p = Case { mover: [0, 0, 4, 4], others: vec![], zone: ROOM, reach: 4 }.question(SEARCH);
        let mut input = Case { mover: [0, 0, 4, 4], others: vec![], zone: ROOM, reach: 4 }.input();
        input.cues = vec![cue("free", 500_000, 10)];
        input.cues.extend(others.iter().enumerate().map(|(i, [a, b])| cue(&format!("cue-{i}"), *a, b - a)));
        p.plan = Plan::build(input, &Limits::MAX).unwrap().unwrap();
        p.freedoms = vec![Freedom::Shift { cue: 0, earliest: 0, latest: 2 * FAR + 77 }];
        let clash = LimitKind::NoClash { cues: vec![0, 1, 2] };
        p.limits = std::iter::once(clash)
            .chain(limits)
            .enumerate()
            .map(|(i, kind)| Limit { id: format!("l{i}"), kind })
            .collect();
        p.goals = vec![Goal { id: "still".into(), weight: 1.0, scale: 1.0, kind: GoalKind::Retiming }];
        let out = solve(&p, 64, &mut Work::unbounded()).unwrap();
        assert_eq!((out.status, out.baseline.permitted + out.search.permitted), (Status::Alternatives, 0));
        let Move::Shift { by, .. } = out.alternatives[0].layout.moves[0] else { panic!() };
        by + 500_000
    };
    // Between two others on the same track.
    assert_eq!(ask([[0, FAR], [FAR + 10, 3 * FAR]], vec![]), FAR as i64);
    // Three ticks after the first one, and in a window that ends just then.
    let after = |first, then| LimitKind::After { first, then, gap: 3 };
    let window = |from, to| LimitKind::Window { cue: 0, from, to };
    assert_eq!(ask([[0, FAR], [3 * FAR, 4 * FAR]], vec![after(1, 0), window(0, FAR + 13)]), FAR as i64 + 3);
    assert_eq!(ask([[0, 10], [FAR, 4 * FAR]], vec![after(0, 2), window(FAR - 13, 4 * FAR)]), FAR as i64 - 13);
}
