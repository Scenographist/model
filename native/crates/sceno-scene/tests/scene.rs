//! Expected values are counted by hand, follow from whole numbers, or are certificates that prove an answer.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_geometry::obb::Gap;
use sceno_geometry::transform::rotation_xyz;
use sceno_geometry::{Obb, Placement, bounds::Overlap};
use sceno_scene::*;
use sceno_types::*;
use std::sync::Arc;

/// SplitMix64
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
}
fn key(project: &str, revision: u64) -> SceneKey {
    let digest = Digest::of(format!("{project}{revision}").as_bytes());
    SceneKey { project: project.into(), scene: "s".into(), revision, digest }
}
fn to(id: &str) -> Link {
    Link::To(id.into())
}
fn at(id: &str, position: P3) -> Object {
    Object {
        id: id.into(),
        parent: Link::None,
        kind: "box".into(),
        placement: Some(Placement { position, rotation: [0.0; 3], scale: [1.0; 3] }),
        size: Some([1.0; 3]),
        material: Link::None,
        visible: true,
        locked: false,
        measured: true,
    }
}
fn under(id: &str, parent: &str, position: P3) -> Object {
    Object { parent: to(parent), ..at(id, position) }
}
fn input(space: Space, objects: Vec<Object>) -> SceneInput {
    SceneInput {
        key: key("p", 1),
        view: Digest::of(b"reader"),
        partial: false,
        space,
        objects,
        lights: vec![],
        cameras: vec![],
        cues: vec![],
    }
}
fn build(i: SceneInput) -> Result<Scene> {
    Scene::build(i, &Limits::MAX, &mut Work::unbounded())
}
fn code<T: std::fmt::Debug>(r: Result<T>) -> Code {
    r.unwrap_err().code
}
fn ask(s: &Scene, q: Query<'_>) -> Result<Answer> {
    let (key, view) = (s.key().clone(), *s.view());
    s.ask(&key, &view, &[q], &Limits::MAX, &mut Work::unbounded()).unwrap().remove(0)
}
fn fact(s: &Scene, q: Query<'_>) -> Fact {
    ask(s, q).unwrap().fact
}
fn sub(a: P3, b: P3) -> P3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: P3, b: P3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[test]
fn loops_and_missing_parents_are_refused() {
    let zero = [0.0; 3];
    let cases = [
        vec![under("a", "a", zero)],
        vec![under("a", "b", zero), under("b", "a", zero)],
        vec![
            at("root", zero),
            under("a", "b", zero),
            under("b", "c", zero),
            under("c", "b", zero),
            under("d", "root", zero),
        ],
        vec![under("a", "gone", zero)],
        vec![at("a", zero), at("a", zero)],
        vec![at("", zero)],
        vec![Object { size: Some([1.0, -1.0, 1.0]), ..at("a", zero) }],
    ];
    for space in [Space::World, Space::Parent] {
        for c in &cases {
            assert_eq!(code(build(input(space, c.clone()))), Code::MalformedInput, "{c:?}");
        }
        assert_eq!(code(build(input(space, vec![at("a", [f64::NAN, 0.0, 0.0])]))), Code::NonFinite);
        assert_eq!(code(build(input(space, vec![at("a", [1e5, 0.0, 0.0])]))), Code::OutOfBounds);
        assert!(build(input(space, vec![])).unwrap().is_empty());
    }
    // Every step is allowed and their sum is not.
    let far = vec![at("a", [9e3, 0.0, 0.0]), under("b", "a", [9e3, 0.0, 0.0])];
    assert!(build(input(Space::World, far.clone())).is_ok());
    assert_eq!(code(build(input(Space::Parent, far))), Code::OutOfBounds);
    let flat = Placement { position: zero, rotation: zero, scale: [1.0, 0.0, 1.0] };
    assert!(build(input(Space::World, vec![Object { placement: Some(flat), ..at("a", zero) }])).is_err());
}

#[test]
fn a_parent_moves_its_children_only_where_the_format_says_so() {
    let objects = vec![at("table", [10.0, 0.0, 0.0]), under("lamp", "table", [0.0, 1.0, 0.0])];
    for (space, x) in [(Space::World, 0.0), (Space::Parent, 10.0)] {
        let s = build(input(space, objects.clone())).unwrap();
        let Fact::Transform(t) = fact(&s, Query::World("lamp")) else { panic!() };
        assert_eq!(t.origin, [x, 1.0, 0.0]);
        let Fact::Transform(t) = fact(&s, Query::Local("lamp")) else { panic!() };
        assert_eq!(t.origin, [x - 10.0, 1.0, 0.0]);
    }
}

/// Quarter turns and small whole scales take whole numbers to whole numbers, which `i64` follows without rounding.
#[test]
fn a_chain_of_transforms_matches_whole_number_arithmetic() {
    let mut r = Rng(224);
    let turn = |axis: usize, n: u64, p: [i64; 3]| {
        // Turning around x takes y to z, around y takes z to x, around z takes x to y.
        let (i, j) = [(1, 2), (2, 0), (0, 1)][axis];
        (0..n).fold(p, |p, _| {
            let mut q = p;
            (q[i], q[j]) = (-p[j], p[i]);
            q
        })
    };
    for _ in 0..500 {
        let depth = 1 + r.below(6) as usize;
        let steps: Vec<_> = (0..depth)
            .map(|_| {
                let at = [0; 3].map(|_| r.below(9) as i64 - 4);
                let turns = [0; 3].map(|_| r.below(4));
                (at, turns, [0; 3].map(|_| [1, 2, -1, -2][r.below(4) as usize]))
            })
            .collect();
        let objects = steps.iter().enumerate().map(|(k, (at_, turns, scale))| Object {
            parent: if k == 0 { Link::None } else { to(&format!("n{}", k - 1)) },
            placement: Some(Placement {
                position: at_.map(|x| x as f64),
                rotation: turns.map(|t| t as f64 * 90.0),
                scale: scale.map(|x: i64| x as f64),
            }),
            ..at(&format!("n{k}"), [0.0; 3])
        });
        let s = build(input(Space::Parent, objects.collect())).unwrap();
        let last = s.number(&format!("n{}", depth - 1)).unwrap();
        for p in [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [3, -2, 1]] {
            let want = steps.iter().rev().fold(p, |p, (at, turns, scale)| {
                let q = [0, 1, 2].map(|k| p[k] * scale[k]);
                let q = (0..3).fold(q, |q, axis| turn(axis, turns[axis], q));
                [0, 1, 2].map(|k| q[k] + at[k])
            });
            let got = s.worlds()[last as usize].point(&p.map(|x| x as f64));
            assert!((0..3).all(|k| (got[k] - want[k] as f64).abs() < 1e-10), "{got:?} {want:?}");
        }
        // The turned box has the corners that the transform gives.
        if let Ok(o) = s.obb(last) {
            let b = s.bounds()[last as usize].unwrap();
            assert!(o.corners().iter().all(|c| (0..3).all(|k| c[k] >= b.min[k] - 1e-9 && c[k] <= b.max[k] + 1e-9)));
        }
    }
}

#[test]
fn a_sheared_object_is_no_box() {
    let parent = Object {
        placement: Some(Placement { position: [0.0; 3], rotation: [0.0; 3], scale: [1.0, 3.0, 1.0] }),
        ..at("a", [0.0; 3])
    };
    let child = Object {
        placement: Some(Placement { position: [0.0; 3], rotation: [0.0, 0.0, 30.0], scale: [1.0; 3] }),
        ..under("b", "a", [0.0; 3])
    };
    let s = build(input(Space::Parent, vec![parent, child, at("c", [9.0, 0.0, 0.0])])).unwrap();
    assert_eq!(code(ask(&s, Query::ClearGap("b", "c"))), Code::Unsupported);
    assert!(matches!(fact(&s, Query::ClearGap("a", "c")), Fact::Metres(d) if d == 8.0));
    assert!(ask(&s, Query::Bounds("b")).is_ok());
}

/// Two points, one of each box, are the closest if the planes through them, square to the line between them,
/// have the boxes on their far sides. No other pair can then be closer. This needs no second algorithm.
#[test]
fn every_gap_comes_with_a_proof() {
    let mut r = Rng(7);
    let mut seen = [0; 3];
    for i in 0..60_000 {
        let whole = i % 3 == 0;
        let mut one = |reach: f64| {
            let mut n = |s: f64| if whole { (r.unit() * 2.0 * s).round() - s } else { (r.unit() * 2.0 - 1.0) * s };
            let (centre, turn) = ([0; 3].map(|_| n(reach)), [0; 3].map(|_| n(2.0) * if whole { 45.0 } else { 90.0 }));
            // Some are plates, rods or points.
            let half = [0; 3].map(|_| n(1.5).abs());
            Obb { centre, half, rotation: rotation_xyz(turn).unwrap() }
        };
        let (a, b) = (one(4.0), one(4.0));
        match (a.gap(&b), b.gap(&a)) {
            (Gap::Apart { distance, points: [p, q] }, Gap::Apart { distance: back, .. }) => {
                seen[0] += 1;
                assert!((distance - back).abs() < 1e-9);
                let n = sub(q, p).map(|x| x / distance);
                assert!((dot(sub(q, p), n) - distance).abs() < 1e-9 && distance > 0.0);
                let slack = 1e-9 / distance.min(1.0);
                assert!(a.corners().iter().all(|c| dot(sub(*c, p), n) <= slack), "{a:?} {b:?}");
                assert!(b.corners().iter().all(|c| dot(sub(*c, q), n) >= -slack), "{a:?} {b:?}");
                assert!(
                    [(&a, p), (&b, q)].iter().all(|(o, p)| dot(sub(o.closest(p), *p), sub(o.closest(p), *p)) < 1e-18)
                );
            }
            (Gap::Overlapping, Gap::Overlapping) => {
                seen[1] += 1;
                // Going back and forth to the closest point comes to a common one.
                let mut p = a.centre;
                let mut d = sub(b.closest(&p), p);
                for _ in 0..5000 {
                    if dot(d, d) < 1e-6 {
                        break;
                    }
                    p = a.closest(&b.closest(&p));
                    d = sub(b.closest(&p), p);
                }
                assert!(dot(d, d).sqrt() < 1e-2, "{a:?} {b:?} {d:?}");
            }
            (Gap::Touching, Gap::Touching) => seen[2] += 1,
            x => panic!("{x:?} {a:?} {b:?}"),
        }
    }
    assert!(seen.iter().all(|n| *n > 50), "{seen:?}");
}

#[test]
fn gaps_counted_by_hand() {
    let turned = |id: &str, position: P3, rotation: P3| Object {
        placement: Some(Placement { position, rotation, scale: [1.0; 3] }),
        size: Some([2.0; 3]),
        ..at(id, position)
    };
    let s = build(input(
        Space::World,
        vec![
            turned("a", [0.0; 3], [0.0; 3]),
            turned("face", [5.0, 0.0, 0.0], [0.0; 3]),
            turned("corner", [5.0, 6.0, 0.0], [0.0; 3]),
            turned("edge", [5.0, 0.0, 0.0], [0.0, 45.0, 0.0]),
            turned("touch", [2.0, 0.0, 0.0], [0.0; 3]),
            turned("inside", [0.1, 0.0, 0.0], [3.0, 5.0, 7.0]),
            turned("above", [0.0, 7.0, 0.0], [0.0, 30.0, 0.0]),
        ],
    ))
    .unwrap();
    let metres = |id: &str| match fact(&s, Query::ClearGap("a", id)) {
        Fact::Metres(d) => d,
        f => panic!("{f:?}"),
    };
    assert_eq!(metres("face"), 3.0);
    assert_eq!(metres("corner"), 5.0); // 3 across and 4 up
    assert!((metres("edge") - (4.0 - 2f64.sqrt())).abs() < 1e-12);
    assert!((metres("above") - 5.0).abs() < 1e-12);
    assert_eq!(fact(&s, Query::ClearGap("a", "touch")), Fact::Contact { overlapping: false });
    assert_eq!(fact(&s, Query::ClearGap("a", "inside")), Fact::Contact { overlapping: true });
    assert_eq!(fact(&s, Query::ClearGap("a", "a")), Fact::Contact { overlapping: true });
    assert_eq!(fact(&s, Query::CentreDistance("a", "face")), Fact::Metres(5.0));
    assert!(
        matches!(fact(&s, Query::Relation("face", "a")), Fact::Relation { relation: Overlap::Disjoint, offset } if offset == [5.0, 0.0, 0.0])
    );
}

/// Boxes whose sides are at equal numbers touch. Their stored boxes are slightly larger, and that must not show.
#[test]
fn boxes_side_by_side_touch() {
    let sized = |id: &str, position: P3, size: P3| Object { size: Some(size), ..at(id, position) };
    let far = 9000.0;
    let s = build(input(
        Space::World,
        vec![
            at("a", [0.0; 3]),
            at("beside", [1.0, 0.0, 0.0]),
            at("on", [0.0, 1.0, 0.0]),
            at("corner", [1.0, 1.0, 1.0]),
            at("deep", [0.999_999, 0.0, 0.0]),
            at("near", [1.000_001, 0.0, 0.0]),
            sized("poster", [0.0, 0.0, 0.5], [1.0, 1.0, 0.0]),
            sized("p", [far, 0.0, 0.0], [0.2; 3]),
            sized("q", [far + 0.3, 0.0, 0.0], [0.4, 0.2, 0.2]),
            sized("r", [far + 0.301, 0.0, 0.0], [0.4, 0.2, 0.2]),
            at("turned", [0.0, 0.0, 3.0]),
        ],
    ))
    .unwrap();
    let relation = |a: &str, b: &str| match (fact(&s, Query::Relation(a, b)), fact(&s, Query::Relation(b, a))) {
        (Fact::Relation { relation: x, .. }, Fact::Relation { relation: y, .. }) if x == y => x,
        f => panic!("{f:?}"),
    };
    for id in ["beside", "on", "corner", "poster"] {
        assert_eq!(relation("a", id), Overlap::Touch, "{id}");
        assert_eq!(fact(&s, Query::ClearGap("a", id)), Fact::Contact { overlapping: false }, "{id}");
    }
    assert_eq!((relation("a", "deep"), relation("a", "near")), (Overlap::Overlap, Overlap::Disjoint));
    assert_eq!((relation("a", "a"), relation("a", "turned")), (Overlap::Overlap, Overlap::Disjoint));
    assert_eq!((relation("p", "q"), relation("p", "r")), (Overlap::Touch, Overlap::Disjoint));
}

/// Every object asks for all above it. The answers would hold far more than the scene.
#[test]
fn a_small_batch_cannot_ask_for_a_huge_answer() {
    let name = |i: usize| format!("{i:0>200}");
    let mut chain: Vec<Object> = (0..400).map(|i| at(&name(i), [0.0; 3])).collect();
    (1..400).for_each(|i| chain[i].parent = to(&name(i - 1)));
    let i = input(Space::World, chain);
    let s = build(i.clone()).unwrap();
    let ids: Vec<String> = (0..400).map(name).collect();
    let all: Vec<Query<'_>> = ids.iter().map(|i| Query::Ancestors(i)).collect();
    let ask = |q: &[Query<'_>], l: Limits| s.ask(&i.key, &i.view, q, &l, &mut Work::unbounded()).map(|a| a.len());
    // 400 with each: itself and those above it as witnesses, and the same for the list.
    let names = 400 * 401;
    assert_eq!(ask(&all, Limits { results: names, ..Limits::MAX }).unwrap(), 400);
    assert_eq!(ask(&all, Limits { results: names - 1, ..Limits::MAX }).unwrap_err().code, Code::LimitExceeded);
    assert_eq!(ask(&all, Limits { bytes: 200 * names, ..Limits::MAX }).unwrap(), 400);
    assert_eq!(ask(&all, Limits { bytes: 200 * names - 1, ..Limits::MAX }).unwrap_err().code, Code::LimitExceeded);
    // One question alone can be too much as well, before anything is copied.
    assert!(ask(&all[399..], Limits { results: 399, ..Limits::MAX }).is_err());
}

fn show() -> SceneInput {
    let mut i = input(
        Space::World,
        vec![
            at("wall", [0.0; 3]),
            under("door", "wall", [1.0, 0.0, 0.0]),
            under("handle", "door", [1.5, 0.0, 0.0]),
            at("bar", [0.0, 5.0, 0.0]),
            at("lamp", [0.0, 5.0, 0.0]),
            at("dark", [9.0, 9.0, 9.0]),
            Object { size: None, ..at("group", [2.0, 2.0, 2.0]) },
        ],
    );
    let light =
        |object: &str, focus: P3| Light { object: object.into(), mounted_on: to("bar"), beam_degrees: 90.0, focus };
    // The middle of "door" is atan(1/5) = 11.3 degrees off the axis.
    i.lights = vec![light("lamp", [0.0; 3]), light("dark", [9.0; 3])];
    i.cameras = vec![Camera { object: "bar".into(), sensor_mm: [36.0, 24.0], focal_mm: 50.0 }];
    let cue =
        |id: &str, order: u32, trigger: Trigger, targets: Vec<Link>| Cue { id: id.into(), order, trigger, targets };
    i.cues = vec![
        cue("late", 2, Trigger::Waits, vec![to("door"), to("wall")]),
        cue("early", 1, Trigger::Time(48_000), vec![to("door")]),
        cue("other", 0, Trigger::Time(0), vec![to("a zone")]),
    ];
    i
}
#[test]
fn facts_and_their_witnesses() {
    let s = build(show()).unwrap();
    let a = ask(&s, Query::Ancestors("handle")).unwrap();
    assert_eq!(a.fact, Fact::Objects(vec!["door".into(), "wall".into()]));
    assert_eq!(a.witnesses, ["door", "handle", "wall"]);
    assert!(a.complete);
    assert_eq!(fact(&s, Query::Children("wall")), Fact::Objects(vec!["door".into()]));
    assert_eq!(fact(&s, Query::Children("handle")), Fact::Objects(vec![]));
    let a = ask(&s, Query::LitBy("door")).unwrap();
    let Fact::Lights(l) = &a.fact else { panic!() };
    assert_eq!(l.len(), 2);
    // A light without a direction is not said to miss.
    assert_eq!(l[0], ("dark".into(), Aim::Undecided, None));
    assert_eq!((l[1].0.as_str(), l[1].1), ("lamp", Aim::Inside));
    assert!((l[1].2.unwrap() - 0.2f64.atan().to_degrees()).abs() < 1e-12);
    assert_eq!(a.witnesses, ["dark", "door", "lamp"]);
    assert_eq!(fact(&s, Query::Cues("door")), Fact::Cues(vec![("early".into(), Some(48_000)), ("late".into(), None)]));
    assert_eq!(code(ask(&s, Query::Bounds("group"))), Code::Unsupported);
    assert_eq!(code(ask(&s, Query::World("nobody"))), Code::NotFound);
}
#[test]
fn the_edge_of_a_beam_is_not_decided() {
    let mut i = show();
    // 45 degrees off the axis of a beam of 90 degrees.
    i.objects.push(at("edge", [5.0, 0.0, 0.0]));
    i.objects.push(at("past", [5.01, 0.0, 0.0]));
    i.lights.truncate(1);
    let s = build(i).unwrap();
    assert!(matches!(fact(&s, Query::LitBy("edge")), Fact::Lights(l) if l.len() == 1 && l[0].1 == Aim::Undecided));
    assert_eq!(fact(&s, Query::LitBy("past")), Fact::Lights(vec![]));
}
#[test]
fn what_may_not_be_seen_is_never_called_absent() {
    let mut i = show();
    i.objects[0].parent = Link::Withheld;
    i.objects[1].placement = None;
    let s = build(i).unwrap();
    assert!(s.partial());
    for q in [
        Query::Ancestors("handle"),
        Query::World("door"),
        Query::Bounds("door"),
        Query::ClearGap("door", "bar"),
        Query::Relative("bar", "door"),
        Query::CentreDistance("bar", "door"),
        Query::LitBy("door"),
        Query::Local("wall"),
        Query::Relation("door", "bar"),
    ] {
        assert_eq!(code(ask(&s, q)), Code::Withheld, "{q:?}");
    }
    assert!(!ask(&s, Query::Children("wall")).unwrap().complete);
    assert!(s.worlds()[s.number("door").unwrap() as usize].origin[0].is_nan());
    assert!(s.bounds()[s.number("door").unwrap() as usize].is_none());
    // Where a parent moves its children, they are withheld with it.
    let mut i = show();
    i.space = Space::Parent;
    i.objects[0].placement = None;
    let s = build(i).unwrap();
    assert_eq!(code(ask(&s, Query::World("handle"))), Code::Withheld);
    assert!(ask(&s, Query::World("bar")).is_ok());
}
#[test]
fn another_revision_project_or_reader_gets_nothing() {
    let s = build(show()).unwrap();
    let go = |k: &SceneKey, v: &Digest| {
        s.ask(k, v, &[Query::World("wall")], &Limits::MAX, &mut Work::unbounded()).map_err(|e| e.code)
    };
    let (k, v) = (s.key().clone(), *s.view());
    assert!(go(&k, &v).is_ok());
    assert_eq!(go(&k, &Digest::of(b"somebody else")).unwrap_err(), Code::Stale);
    assert_eq!(go(&SceneKey { revision: 2, ..k.clone() }, &v).unwrap_err(), Code::Stale);
    assert_eq!(go(&SceneKey { digest: Digest::of(b"x"), ..k.clone() }, &v).unwrap_err(), Code::Stale);
    assert_eq!(go(&SceneKey { project: "q".into(), ..k.clone() }, &v).unwrap_err(), Code::NotFound);
    let questions = vec![Query::World("wall"); 100];
    let r = s.ask(&k, &v, &questions, &Limits::MAX, &mut Work::steps(50));
    assert_eq!(code(r), Code::WorkBudget);
}
#[test]
fn the_order_of_the_input_does_not_matter() {
    let whole = |i: SceneInput| {
        let s = build(i).unwrap();
        let ids: Vec<String> = s.objects().iter().map(|o| o.id.clone()).collect();
        let all: Vec<_> = ids
            .iter()
            .flat_map(|i| [Query::World(i), Query::Children(i), Query::Cues(i), Query::LitBy(i)])
            .map(|q| ask(&s, q))
            .collect();
        (ids.clone(), format!("{all:?}"))
    };
    let mut back = show();
    back.objects.reverse();
    back.lights.reverse();
    back.cues.reverse();
    assert_eq!(whole(show()), whole(back));
}
#[test]
fn a_deep_scene_needs_no_deep_stack() {
    let n = 100_000;
    let name = |i: usize| format!("{i:06}");
    let objects =
        (0..n).map(|i| if i == 0 { at(&name(0), [0.0; 3]) } else { under(&name(i), &name(i - 1), [0.0, 0.0, 0.05]) });
    let s = build(input(Space::Parent, objects.collect())).unwrap();
    assert!((s.worlds()[n - 1].origin[2] - 0.05 * (n - 1) as f64).abs() < 1e-6);
    let small = Limits { objects: 10, ..Limits::MAX };
    let r = Scene::build(
        input(Space::World, (0..11).map(|i| at(&name(i), [0.0; 3])).collect()),
        &small,
        &mut Work::unbounded(),
    );
    assert_eq!(code(r), Code::LimitExceeded);
}
#[test]
fn the_cache_gives_only_what_was_asked_for() {
    let scene = |project: &str, revision: u64, view: &[u8]| {
        Arc::new(build(SceneInput { key: key(project, revision), view: Digest::of(view), ..show() }).unwrap())
    };
    let (a, b) = (Digest::of(b"a"), Digest::of(b"b"));
    let mut c = SceneCache::new(3, 1000);
    c.put(scene("p", 1, b"a"));
    c.put(scene("p", 1, b"b"));
    c.put(scene("q", 1, b"a"));
    assert_eq!(c.get(&key("p", 1), &a).unwrap().view(), &a);
    assert!(c.get(&key("p", 1), &Digest::of(b"c")).is_none());
    assert!(c.get(&key("r", 1), &a).is_none());
    // The one that was used longest ago goes first.
    c.put(scene("r", 1, b"a"));
    assert!(c.get(&key("p", 1), &b).is_none() && c.get(&key("p", 1), &a).is_some());
    c.put(scene("p", 2, b"a"));
    assert!(c.get(&key("p", 1), &a).is_none() && c.get(&key("p", 2), &a).is_some());
    c.forget("p");
    assert!(c.get(&key("p", 2), &a).is_none() && c.get(&key("q", 1), &a).is_some());
    // Seven objects do not fit into a cache for six.
    let mut c = SceneCache::new(3, 6);
    c.put(scene("p", 1, b"a"));
    assert!(c.is_empty());
}
