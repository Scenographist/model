//! What the solver finds and proves (#341), against answers from the definition. `scripts/layout-coverage.py` has the
//! larger comparison, in whole millimetres and in another language.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]
use sceno_constraints::*;
use sceno_geometry::Polygon;
use sceno_types::*;

const ROOM: [i64; 4] = [0, 0, 8000, 6000];
type Box = [i64; 4];

/// Whole millimetres from a seed.
struct Draw(u64);
impl Draw {
    fn of(&mut self, lo: i64, hi: i64, step: i64) -> i64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        lo + (self.0 % ((hi - lo) / step + 1) as u64) as i64 * step
    }
}
fn corners(b: Box) -> Vec<P2> {
    let m = |v: i64| v as f64 / 1000.0;
    vec![[m(b[0]), m(b[1])], [m(b[2]), m(b[1])], [m(b[2]), m(b[3])], [m(b[0]), m(b[3])]]
}
fn poly(b: Box) -> Polygon {
    Polygon::new(corners(b), "a test").unwrap()
}
fn solid(id: &str, b: Box, locked: bool) -> Solid {
    let outline = corners(b);
    Solid {
        id: id.into(),
        wall: false,
        outline,
        base: Some(0.0),
        top: Some(1.0),
        opaque: Some(true),
        locked,
        measured: true,
    }
}
/// The first box may move. The other ones stand still.
fn question(boxes: &[Box], max_move: i64, limits: Vec<LimitKind>, search: Search) -> Problem {
    question_in(ROOM, boxes, max_move, limits, search)
}
fn question_in(room: Box, boxes: &[Box], max_move: i64, limits: Vec<LimitKind>, search: Search) -> Problem {
    let input = PlanInput {
        key: SceneKey { project: "p".into(), scene: "s".into(), revision: 1, digest: Digest([1; 32]) },
        unit: Some(LengthUnit::M),
        rooms: vec![Room { id: "room".into(), outline: corners(room) }],
        solids: boxes.iter().enumerate().map(|(i, b)| solid(&format!("b{i}"), *b, i > 0)).collect(),
        portals: vec![],
        routes: vec![],
        cues: vec![],
    };
    Problem {
        plan: Plan::build(input, &Limits::MAX).unwrap().unwrap(),
        freedoms: vec![Freedom::Slide { object: 0, zone: poly(room), max_move: max_move as f64 / 1000.0 }],
        limits: limits.into_iter().enumerate().map(|(i, kind)| Limit { id: format!("l{i}"), kind }).collect(),
        goals: vec![Goal { id: "still".into(), weight: 1.0, scale: 1.0, kind: GoalKind::Movement }],
        search,
        digest: Digest([7; 32]),
    }
}
fn moved(b: Box, by: [i64; 2]) -> Box {
    [b[0] + by[0], b[1] + by[1], b[2] + by[0], b[3] + by[1]]
}
fn inside(a: Box, z: Box) -> bool {
    a[0] >= z[0] && a[1] >= z[1] && a[2] <= z[2] && a[3] <= z[3]
}
/// The square of the distance. 0 if they touch or overlap.
fn apart(a: Box, b: Box) -> i64 {
    let gap = |k: usize| (a[k] - b[k + 2]).max(b[k] - a[k + 2]).max(0);
    gap(0) * gap(0) + gap(1) * gap(1)
}
fn overlap(a: Box, b: Box) -> bool {
    (0..2).all(|k| a[k] < b[k + 2] && b[k] < a[k + 2])
}

/// One room, a column, a zone and a distance. Every place of a lattice of 100 mm is tried.
#[test]
fn a_proof_never_denies_a_place_that_is_there() {
    let mut draw = Draw(341);
    let (mut proved, mut found, mut open) = (0, 0, 0);
    for _ in 0..400 {
        let mut at = |w: i64, d: i64| {
            let (x, z) = (draw.of(0, ROOM[2] - w, 100), draw.of(0, ROOM[3] - d, 100));
            [x, z, x + w, z + d]
        };
        let (me, column, zone) = (at(800, 600), at(500, 500), at(1500, 1200));
        let (reach, gap) = (draw.of(200, 4000, 100), draw.of(100, 1500, 100));
        let limits = vec![
            LimitKind::Zone { object: 0, zone: poly(zone) },
            LimitKind::Separation { objects: [0, 1], min: gap as f64 / 1000.0 },
        ];
        let p = question(&[me, column], reach, limits, Search { seed: 1, budget: 300, grid: 15 });
        let out = solve(&p, 64, &mut Work::unbounded()).unwrap();
        let steps = |k: usize| (-(me[k] / 100)..=(ROOM[k + 2] - me[k + 2]) / 100).map(|i| i * 100);
        let there = steps(0).any(|x| {
            steps(1).any(|z| {
                let b = moved(me, [x, z]);
                let free = [x, z] == [0, 0] || !overlap(b, column);
                x * x + z * z <= reach * reach && inside(b, zone) && free && apart(b, column) >= gap * gap
            })
        });
        match out.status {
            Status::Infeasible => {
                proved += 1;
                assert!(!there, "a place is there: {me:?} {column:?} {zone:?} {reach} {gap}");
            }
            Status::Alternatives => found += 1,
            Status::Exhausted => open += 1,
        }
    }
    assert!(proved > 100 && found > 50, "{proved} {found} {open}");
}

/// The reported cases: a stop that has to come after another one, which is further away than the longest move.
#[test]
fn a_zone_that_is_too_far_is_proved() {
    let (me, column) = ([0, 0, 1000, 1000], [7000, 0, 8000, 1000]);
    let says = |zone: Box, reach: i64| {
        let p = question(
            &[me, column],
            reach,
            vec![LimitKind::Zone { object: 0, zone: poly(zone) }],
            Search { seed: 1, budget: 300, grid: 15 },
        );
        let out = solve(&p, 64, &mut Work::unbounded()).unwrap();
        (out.status, out.conflicts.first().map(|c| (c.why, c.best_and_need)))
    };
    // 3 m along one side. 3 and 4 m along both, so 5 m.
    assert_eq!(says([3000, 0, 8000, 6000], 2999), (Status::Infeasible, Some((Why::LeavesZone, Some([2.999, 3.0])))));
    assert_eq!(says([3000, 4000, 8000, 6000], 4999), (Status::Infeasible, Some((Why::LeavesZone, Some([4.999, 5.0])))));
    // One place is left, and no proof may deny it.
    assert_ne!(says([3000, 0, 8000, 6000], 3000).0, Status::Infeasible);
    assert_ne!(says([3000, 4000, 8000, 6000], 5000).0, Status::Infeasible);
}

/// 1 cm more than the object needs, in a room of 8 by 6 m: no grid over the whole room has a place in there.
#[test]
fn a_narrow_zone_is_searched_and_not_the_whole_room() {
    let (me, column, zone) = ([100, 100, 900, 900], [7000, 0, 8000, 1000], [4130, 3370, 4940, 4180]);
    let p = question(
        &[me, column],
        20_000,
        vec![LimitKind::Zone { object: 0, zone: poly(zone) }],
        Search { seed: 1, budget: 10, grid: 15 },
    );
    let out = solve(&p, 64, &mut Work::unbounded()).unwrap();
    assert_eq!((out.status, out.baseline.permitted, out.search.permitted), (Status::Alternatives, 0, 10));
}

#[test]
fn a_contact_at_the_requested_zone_recovers_a_missed_layout() {
    let room = [0, 0, 11000, 9000];
    let (me, column, zone) = ([8250, 2000, 9250, 3250], [6250, 3500, 8000, 6000], [3250, 5000, 6750, 8250]);
    let p = question_in(
        room,
        &[me, column],
        4250,
        vec![LimitKind::Zone { object: 0, zone: poly(zone) }],
        Search { seed: 1, budget: 2000, grid: 15 },
    );
    let at = moved(me, [-3000, 3000]);
    assert!(inside(at, zone) && !overlap(at, column));
    assert!(2 * 3000_i64.pow(2) <= 4250_i64.pow(2));
    let out = solve(&p, 64, &mut Work::unbounded()).unwrap();
    assert_eq!(out.status, Status::Alternatives);
    assert_eq!(out.alternatives[0].layout.moves, vec![Move::Slide { object: 0, by: [-3.0, 3.0] }]);
    assert_eq!(out.baseline.permitted, 0);
    assert_eq!(out.contacts.permitted, 1);
    assert!(out.baseline.tried + out.contacts.tried <= 2000 && out.search.tried <= 2000);
}

/// The original lattice must not move when a requested zone is added. A 2 m move is exactly on the
/// 7 x 7 grid of a 6 m reach, but not on the grid clipped to this off-centre requested zone.
#[test]
fn a_requested_zone_does_not_move_the_original_grid() {
    let (me, column) = ([3000, 2500, 4000, 3500], [0, 0, 1000, 1000]);
    let p = question(
        &[me, column],
        3000,
        vec![LimitKind::Zone { object: 0, zone: poly([4900, 2000, 7100, 4000]) }],
        Search { seed: 1, budget: 2000, grid: 7 },
    );
    let out = solve(&p, 64, &mut Work::unbounded()).unwrap();
    assert_eq!(out.status, Status::Alternatives);
    // The full grid spans centres 0.5..6.5 m, and at z = 3 m, x = 5.5 m is a 2 m move.
    assert_eq!(out.baseline.best_loss, Some(2.0));
}

/// Once the grid has met the zone, the search still looks in the whole room, as it did before there was a zone.
#[test]
fn a_zone_that_the_grid_met_does_not_narrow_the_search() {
    let (me, column) = ([3000, 2500, 4000, 3500], [0, 0, 1000, 1000]);
    let p = question(
        &[me, column],
        20_000,
        vec![LimitKind::Zone { object: 0, zone: poly([4900, 2000, 7100, 4000]) }],
        Search { seed: 1, budget: 200, grid: 7 },
    );
    let out = solve(&p, 64, &mut Work::unbounded()).unwrap();
    assert!(out.baseline.permitted > 0 && out.search.permitted > 0);
    // Inside the box around the zone every place is permitted, so a refused one was tried outside it.
    assert!(out.search.permitted < out.search.tried);
}
