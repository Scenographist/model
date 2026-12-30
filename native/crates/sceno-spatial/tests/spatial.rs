//! Every answer against a loop over everything, and contacts against Python's rational numbers.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_geometry::bounds::Overlap;
use sceno_geometry::sweep::segment_hits_triangle;
use sceno_geometry::{Aabb, Sweep};
use sceno_scene::{Link, Object, Scene, SceneInput, Space};
use sceno_spatial::*;
use sceno_types::*;
use serde_json::Value;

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
    /// Whole numbers, tenths, anything, and anything 9 km away.
    fn number(&mut self, kind: usize) -> f64 {
        match kind {
            0 => self.below(17) as f64 - 8.0,
            1 => self.below(161) as f64 / 10.0 - 8.0,
            2 => (self.next() >> 11) as f64 / (1u64 << 49) as f64 - 8.0,
            _ => 8.0 * self.number(1) + 9000.0,
        }
    }
    fn point(&mut self, kind: usize) -> P3 {
        [0; 3].map(|_| self.number(kind))
    }
    fn small(&mut self, kind: usize) -> Aabb {
        let a = self.point(kind);
        let size = [0; 3].map(|_| if self.below(4) == 0 { 0.0 } else { self.number(kind.min(2)).abs() / 2.0 });
        Aabb::new(a, [0, 1, 2].map(|k| a[k] + size[k])).unwrap()
    }
}
fn stamp(revision: u64) -> Stamp {
    let key = SceneKey { project: "p".into(), scene: "s".into(), revision, digest: Digest::of(b"scene") };
    Stamp { key, view: Digest::of(b"reader") }
}
fn build(boxes: Vec<Aabb>, layers: Vec<u32>) -> BoxIndex {
    BoxIndex::build(boxes, layers, stamp(1), &Limits::MAX, &mut Work::unbounded()).unwrap()
}
fn ask(x: &BoxIndex, q: Question) -> Vec<Found> {
    x.ask(x.stamp(), &[q], &Limits::MAX, &mut Work::unbounded()).unwrap().0
}
fn code<T: std::fmt::Debug>(r: Result<T>) -> Code {
    r.unwrap_err().code
}
fn hex(s: &Value) -> Vec<f64> {
    let b = s.as_str().unwrap().as_bytes();
    b.chunks(16).map(|c| f64::from_bits(u64::from_str_radix(std::str::from_utf8(c).unwrap(), 16).unwrap())).collect()
}
fn file() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/native-compute/fixtures/sweeps.v1.json");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}
fn near(got: f64, want: f64, units: f64) -> bool {
    (got - want).abs() <= units * f64::EPSILON * want.abs() + 1e-300
}

/// The plainest way to answer, with no tree and no early end.
fn brute(boxes: &[Aabb], layers: &[u32], q: &Question) -> Vec<Found> {
    let (f, k) = match q {
        Question::Overlap { filter, .. } => (filter, usize::MAX),
        Question::Nearest { filter, k, .. } | Question::First { filter, k, .. } => (filter, *k),
    };
    let mut all = vec![];
    for (i, b) in boxes.iter().enumerate() {
        if layers[i] & f.layers == 0 || f.except == Some(i as u32) {
            continue;
        }
        let item = i as u32;
        match q {
            Question::Overlap { with, .. } => {
                if (0..3).all(|k| b.min[k] <= with.max[k] && with.min[k] <= b.max[k]) {
                    // No volume in common, also if one of them has none.
                    let touching = (0..3).any(|k| b.min[k].max(with.min[k]) >= b.max[k].min(with.max[k]));
                    all.push(Found { item, value: 0.0, touching });
                }
            }
            Question::Nearest { to, far, .. } => {
                let d = [0, 1, 2].map(|k| (b.min[k] - to.max[k]).max(to.min[k] - b.max[k]).max(0.0));
                let value = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
                if value <= *far {
                    all.push(Found { item, value, touching: false });
                }
            }
            Question::First { by, .. } => {
                all.extend(by.meets(b).map(|c| Found { item, value: c.t, touching: c.grazing }));
            }
        }
    }
    if !matches!(q, Question::Overlap { .. }) {
        all.sort_by(|a, b| a.value.total_cmp(&b.value).then(a.item.cmp(&b.item)));
        all.truncate(k);
    }
    all
}
fn questions(r: &mut Rng, kind: usize, n: u64) -> Vec<Question> {
    (0..12)
        .map(|i| {
            let filter = Filter {
                layers: if r.below(2) == 0 { u32::MAX } else { 1 << r.below(3) },
                except: (r.below(2) == 0).then(|| r.below(n) as u32),
            };
            let k = [1, 2, 7, 1000][r.below(4) as usize];
            let motion = [0; 3].map(|_| if r.below(3) == 0 { 0.0 } else { r.number(kind.min(2)) });
            match i % 4 {
                0 => Question::Overlap { with: r.small(kind), filter },
                1 => Question::Nearest {
                    to: r.small(kind),
                    k,
                    far: [0.0, 1.0, f64::INFINITY][r.below(3) as usize],
                    filter,
                },
                2 => Question::First { by: Sweep::ray(r.point(kind), motion, 2.0).unwrap(), k, filter },
                _ => Question::First { by: Sweep::new(r.small(kind), motion, 1.0).unwrap(), k, filter },
            }
        })
        .collect()
}
#[test]
fn the_tree_answers_like_a_loop_over_everything() {
    let mut r = Rng(223);
    let (mut found, mut ties, mut rebuilt) = (0, 0, 0);
    for round in 0..1000 {
        let (kind, n) = (round % 4, 1 + r.below(120));
        let mut boxes: Vec<Aabb> = (0..n).map(|_| r.small(kind)).collect();
        let layers: Vec<u32> = (0..n).map(|_| r.below(8) as u32).collect();
        let mut x = build(boxes.clone(), layers.clone());
        for step in 0..3 {
            for q in questions(&mut r, kind, n) {
                let got = ask(&x, q);
                assert_eq!(got, brute(&boxes, &layers, &q), "round {round}, step {step}: {q:?}");
                found += got.len();
                ties += got.windows(2).filter(|w| w[0].value == w[1].value && w[0].value > 0.0).count();
            }
            let want: Vec<[u32; 2]> = (0..n as u32)
                .flat_map(|i| (i + 1..n as u32).map(move |j| [i, j]))
                .filter(|p| p.iter().all(|i| layers[*i as usize] & 3 != 0))
                .filter(|[i, j]| boxes[*i as usize].relation(&boxes[*j as usize]) != Overlap::Disjoint)
                .collect();
            assert_eq!(x.pairs(x.stamp(), 3, usize::MAX, &mut Work::unbounded()).unwrap(), want);
            // A few move, or all of them.
            for b in &mut boxes {
                if step == 1 || r.below(5) == 0 {
                    *b = r.small(kind);
                }
            }
            let old = *x.content();
            let (next, again) = x.refit(boxes.clone(), stamp(step as u64 + 2), &mut Work::unbounded()).unwrap();
            rebuilt += u32::from(again);
            x = next;
            assert!(x.stamp() == &stamp(step as u64 + 2));
            // The same content as an index that was built from nothing.
            assert_eq!(x.content(), build(boxes.clone(), layers.clone()).content());
            assert!(step != 1 || *x.content() != old);
        }
    }
    assert!(found > 40_000 && ties > 500 && rebuilt > 20, "{found} found, {ties} ties, {rebuilt} rebuilt");
}
#[test]
fn contacts_are_those_of_rational_numbers() {
    for c in file()["sweeps"].as_array().unwrap() {
        let x = hex(&c[0]);
        let three = |i: usize| [x[i], x[i + 1], x[i + 2]];
        let s = Sweep::new(Aabb { min: three(0), max: three(3) }, three(6), x[9]).unwrap();
        let b = Aabb { min: three(10), max: three(13) };
        let got = s.meets(&b);
        assert_eq!(got.is_none(), c[1].is_null(), "{x:?} {got:?}");
        if let Some(got) = got {
            let want = hex(&c[1][0])[0];
            assert!(near(got.t, want, 3.0), "{x:?} {got:?} {want}");
            assert_eq!(got.grazing, c[1][1].as_bool().unwrap(), "{x:?}");
            // The sieve lets it through, and not for a later time.
            assert!(s.earliest(&b).unwrap() <= got.t);
        }
    }
}
#[test]
fn hits_of_triangles_are_those_of_rational_numbers() {
    let mut worst = 0.0f64;
    for c in file()["segments"].as_array().unwrap() {
        let x = hex(&c[0]);
        let p: Vec<P3> = x.chunks(3).map(|c| [c[0], c[1], c[2]]).collect();
        for [a, b, d] in [[2, 3, 4], [3, 4, 2], [4, 3, 2]] {
            let got = segment_hits_triangle(&p[0], &p[1], [&p[a], &p[b], &p[d]]);
            assert_eq!(got.is_none(), c[1].is_null(), "{p:?} {got:?}");
            if let Some(t) = got {
                worst = worst.max((t - hex(&c[1])[0]).abs());
            }
        }
    }
    assert!(worst < 1e-13, "{worst}");
}
#[test]
fn a_fast_box_does_not_jump_through_a_thin_wall() {
    let wall = Aabb::new([5.0, -10.0, -10.0], [5.001, 10.0, 10.0]).unwrap();
    let x = build(vec![wall], vec![1]);
    let body = Aabb::new([-0.5; 3], [0.5; 3]).unwrap();
    let go = |q: Result<Question>| ask(&x, q.unwrap());
    // Clear at the start and at the end.
    let hit = go(Question::clear_way(body, [1000.0, 0.0, 0.0], 0.0, 1, Filter::ALL));
    assert_eq!(hit.len(), 1);
    assert!((hit[0].value - 0.0045).abs() < 1e-15);
    // It passes 0.3 m beside the end of the wall, which is too near for a clearance of 0.4 m.
    let beside = Aabb::new([-0.5, 10.3, -0.5], [0.5, 11.3, 0.5]).unwrap();
    assert!(go(Question::clear_way(beside, [1000.0, 0.0, 0.0], 0.2, 1, Filter::ALL)).is_empty());
    assert_eq!(go(Question::clear_way(beside, [1000.0, 0.0, 0.0], 0.4, 1, Filter::ALL)).len(), 1);
    // Zero and minus zero are the same time, so the lower number is first.
    let at = |x: f64| Aabb::new([x; 3], [x + 1.0; 3]).unwrap();
    for from in [0.0, -0.0] {
        for step in [1.0, -1.0] {
            let two = build(vec![at(from), at(-1.0), at(from), at(-0.5)], vec![1; 4]);
            let q =
                Question::First { by: Sweep::ray([0.0; 3], [step, 0.0, 0.0], 1.0).unwrap(), k: 4, filter: Filter::ALL };
            let got: Vec<_> = ask(&two, q).iter().map(|f| (f.item, f.value.to_bits())).collect();
            assert_eq!(got, [(0, 0), (1, 0), (2, 0), (3, 0)]);
        }
    }
    // A box that has no time to move is where it is.
    let still = |b: Aabb| Sweep::new(b, [1.0; 3], 0.0).unwrap().meets(&wall).map(|c| c.grazing);
    let at_four = |max: f64| Aabb::new([4.0; 3], [max; 3]).unwrap();
    assert_eq!([still(body), still(at_four(6.0)), still(at_four(5.0))], [None, Some(false), Some(true)]);
    // Along the face: they touch, and it is said so.
    let along = go(Question::along([5.0, 0.0, 0.0], [5.0, 3.0, 0.0], 1, Filter::ALL));
    assert_eq!(along, [Found { item: 0, value: 0.0, touching: true }]);
    assert!(
        go(Question::along([5.0f64.next_down(), 0.0, 0.0], [5.0f64.next_down(), 3.0, 0.0], 1, Filter::ALL)).is_empty()
    );
}
#[test]
fn faces_answer_like_a_loop_over_every_face() {
    let mut r = Rng(9);
    let (mut hits, mut shared) = (0, 0);
    for round in 0..300 {
        let (kind, n) = (round % 4, 3 + r.below(40));
        let points: Vec<P3> = (0..n).map(|_| r.point(kind)).collect();
        let faces: Vec<Tri> = (0..n * 2).map(|_| [0; 3].map(|_| r.below(n) as u32)).collect();
        let x = FaceIndex::build(points.clone(), faces.clone(), Digest::of(b"m"), &Limits::MAX, &mut Work::unbounded())
            .unwrap();
        for i in 0..60 {
            let from = r.point(kind);
            // Many go exactly through a corner.
            let corner = points[r.below(n) as usize];
            let to = match i % 4 {
                1 => corner,
                3 if kind < 3 => [0, 1, 2].map(|k| 2.0 * corner[k] - from[k]),
                _ => r.point(kind),
            };
            let all: Vec<(u32, f64)> = faces
                .iter()
                .enumerate()
                .filter_map(|(i, f)| {
                    Some((i as u32, segment_hits_triangle(&from, &to, f.map(|v| &points[v as usize]))?))
                })
                .collect();
            let t = all.iter().fold(f64::INFINITY, |m, x| m.min(x.1));
            let want = all.iter().find(|x| x.1 <= t + 1e-12).map(|x| Hit { face: x.0, t });
            assert_eq!(x.first(from, to, &mut Work::unbounded()).unwrap(), want);
            assert_eq!(x.free(from, to, &mut Work::unbounded()).unwrap(), all.is_empty());
            hits += all.len();
            shared += usize::from(all.iter().filter(|x| x.1 <= t + 1e-12).count() > 1);
        }
    }
    assert!(hits > 10_000 && shared > 500, "{hits} hits, {shared} in a shared corner");
}
#[test]
fn a_small_move_keeps_the_shape_of_the_tree() {
    let mut r = Rng(1);
    let boxes: Vec<Aabb> = (0..500).map(|_| r.small(2)).collect();
    let moved = boxes.iter().map(|b| Aabb::new(b.min.map(|x| x + 0.01), b.max.map(|x| x + 0.01)).unwrap()).collect();
    let (x, again) = build(boxes.clone(), vec![1; 500]).refit(moved, stamp(2), &mut Work::unbounded()).unwrap();
    assert!(!again);
    let mixed = (0..500).map(|i| boxes[i * 7 % 500]).collect();
    assert!(x.refit(mixed, stamp(3), &mut Work::unbounded()).unwrap().1);
}
#[test]
fn what_is_wrong_is_refused() {
    let one = Aabb::new([0.0; 3], [1.0; 3]).unwrap();
    let x = build(vec![one; 20], vec![1; 20]);
    let all = Question::Overlap { with: one, filter: Filter::ALL };
    let go = |s: &Stamp, q: &[Question], limits: &Limits, work: &mut Work| x.ask(s, q, limits, work);
    let free = &mut Work::unbounded();
    let few = Limits { results: 19, ..Limits::MAX };
    // A list that was cut is never given.
    assert_eq!(code(go(&stamp(1), &[all], &few, free)), Code::LimitExceeded);
    assert_eq!(code(x.pairs(&stamp(1), 1, 189, free)), Code::LimitExceeded);
    assert_eq!(x.pairs(&stamp(1), 1, 190, free).unwrap().len(), 190);
    assert_eq!(code(go(&stamp(2), &[all], &Limits::MAX, free)), Code::Stale);
    assert_eq!(code(x.pairs(&stamp(2), 1, 9, free)), Code::Stale);
    let mut other = stamp(1);
    other.view = Digest::of(b"another reader");
    assert_eq!(code(go(&other, &[all], &Limits::MAX, free)), Code::Stale);
    other = stamp(1);
    other.key.project = "q".into();
    assert_eq!(code(go(&other, &[all], &Limits::MAX, free)), Code::NotFound);
    assert_eq!(code(go(&stamp(1), &[all], &Limits::MAX, &mut Work::steps(3))), Code::WorkBudget);
    let cancel = Cancel::default();
    cancel.cancel();
    assert_eq!(code(go(&stamp(1), &vec![all; 2000], &Limits::MAX, &mut Work::new(u64::MAX, cancel))), Code::Cancelled);
    let nan = Aabb { min: [f64::NAN; 3], max: [1.0; 3] };
    let turned = Aabb { min: [1.0; 3], max: [0.0; 3] };
    for b in [nan, turned, Aabb { min: [0.0; 3], max: [1e5; 3] }, Aabb::EMPTY] {
        assert!(BoxIndex::build(vec![b], vec![1], stamp(1), &Limits::MAX, free).is_err());
        assert!(x.clone().refit(vec![b; 20], stamp(2), free).is_err());
        assert!(go(&stamp(1), &[Question::Overlap { with: b, filter: Filter::ALL }], &Limits::MAX, free).is_err());
        assert!(Sweep::new(b, [0.0; 3], 1.0).is_err());
    }
    assert!(x.clone().refit(vec![one; 19], stamp(2), free).is_err());
    assert!(BoxIndex::build(vec![one], vec![], stamp(1), &Limits::MAX, free).is_err());
    for far in [f64::NAN, -1.0] {
        assert!(Sweep::ray([0.0; 3], [1.0; 3], far).is_err());
        assert!(
            go(&stamp(1), &[Question::Nearest { to: one, k: 1, far, filter: Filter::ALL }], &Limits::MAX, free)
                .is_err()
        );
    }
    // Nothing in it is no error.
    let none = build(vec![], vec![]);
    assert!(none.is_empty() && ask(&none, all).is_empty());
    assert!(none.pairs(none.stamp(), 1, 0, free).unwrap().is_empty());
}
#[test]
fn an_index_of_a_scene_leaves_out_what_may_not_be_seen() {
    let object = |id: &str, x: f64, visible: bool| Object {
        id: id.into(),
        parent: Link::None,
        kind: "box".into(),
        placement: Some(sceno_geometry::Placement { position: [x, 0.0, 0.0], rotation: [0.0; 3], scale: [1.0; 3] }),
        size: Some([1.0; 3]),
        material: Link::None,
        visible,
        locked: false,
        measured: true,
    };
    let mut objects =
        vec![object("d", 9.0, false), object("a", 0.0, true), object("b", 3.0, true), object("c", 6.0, true)];
    objects[2].placement = None;
    let Stamp { key, view } = stamp(1);
    let input = SceneInput {
        key,
        view,
        partial: true,
        space: Space::World,
        objects,
        lights: vec![],
        cameras: vec![],
        cues: vec![],
        rules: vec![],
    };
    let s = Scene::build(input.clone(), &Limits::MAX, &mut Work::unbounded()).unwrap();
    let x = SceneIndex::of(&s, &Limits::MAX, &mut Work::unbounded()).unwrap();
    let line = |layers| {
        let q = Question::along([-9.0, 0.0, 0.0], [20.0, 0.0, 0.0], 9, Filter { layers, except: None }).unwrap();
        ask(x.boxes(), q).iter().map(|f| s.objects()[x.object(f.item) as usize].id.clone()).collect::<Vec<_>>()
    };
    assert_eq!(line(u32::MAX), ["a", "c", "d"]);
    assert_eq!(line(SceneIndex::SHOWN), ["a", "c"]);
    assert_eq!(line(SceneIndex::HIDDEN), ["d"]);
    // Light goes through a clear one. Whoever walks there still runs into it, also at a pane (#388).
    use sceno_scene::{About, Basis, Line, Optics, Statement, Verdict};
    let clear = |id: &str| Statement {
        about: About::Object(id.into()),
        optics: Optics::Clear,
        basis: Basis::Measured,
        record: "a test".into(),
    };
    let pane = Object { size: Some([0.01, 1.0, 1.0]), ..object("pane", 3.0, true) };
    let glass = SceneInput { partial: false, objects: vec![pane, object("block", 6.0, true)], ..input };
    let glass = Scene::build(glass, &Limits::MAX, &mut Work::unbounded()).unwrap();
    let y = SceneIndex::of(&glass, &Limits::MAX, &mut Work::unbounded()).unwrap();
    let way = Line { from: [0.0; 3], to: [9.0, 0.0, 0.0], ends: vec![] };
    let (key, view) = (glass.key(), glass.view());
    let said = [clear("pane"), clear("block")];
    let seen = glass.sight(key, view, &said, &[way], &Limits::MAX, &mut Work::unbounded()).unwrap();
    assert_eq!(seen[0].verdict, Verdict::Visible);
    let body = Aabb::new([-0.3; 3], [0.3; 3]).unwrap();
    let hit = ask(y.boxes(), Question::clear_way(body, [9.0, 0.0, 0.0], 0.0, 9, Filter::ALL).unwrap());
    let names: Vec<_> = hit.iter().map(|f| glass.objects()[y.object(f.item) as usize].id.as_str()).collect();
    assert_eq!(names, ["pane", "block"]);
    // The middle of an object ends at 10 km. Its box sticks out, and is found there.
    let edge = SceneInput {
        key: stamp(1).key,
        view: stamp(1).view,
        partial: false,
        space: Space::World,
        objects: vec![object("far", 10_000.0, true)],
        lights: vec![],
        cameras: vec![],
        cues: vec![],
        rules: vec![],
    };
    let e = Scene::build(edge, &Limits::MAX, &mut Work::unbounded()).unwrap();
    let e = SceneIndex::of(&e, &Limits::MAX, &mut Work::unbounded()).unwrap();
    let here = Aabb::new([9_999.9, 0.0, 0.0], [10_000.0, 0.1, 0.1]).unwrap();
    assert_eq!(ask(e.boxes(), Question::Overlap { with: here, filter: Filter::ALL }).len(), 1);
    assert_eq!((x.item(s.number("b").unwrap()), x.item(s.number("c").unwrap())), (None, Some(1)));
    let mut cache = IndexCache::new(2, 100);
    cache.put(std::sync::Arc::new(x));
    assert!(cache.get(&stamp(1).key, &stamp(1).view).is_some());
    assert!(cache.get(&stamp(2).key, &stamp(1).view).is_none());
    assert!(cache.get(&stamp(1).key, &Digest::of(b"another reader")).is_none());
}

#[test]
fn ties_at_the_end_of_a_motion_go_to_the_lower_number() {
    let one = Aabb::new([15.47, 0.0, 0.0], [16.47, 1.0, 1.0]).unwrap();
    let x = build(vec![one; 8], vec![1; 8]);
    let by = Sweep::ray([5.3, 0.5, 0.5], [11.3, 0.0, 0.0], 0.9).unwrap();
    for k in 1..=8 {
        let got = ask(&x, Question::First { by, k, filter: Filter::ALL });
        assert_eq!(got.iter().map(|f| f.item).collect::<Vec<_>>(), (0..k as u32).collect::<Vec<_>>());
        assert!(got.iter().all(|f| f.value <= 0.9));
    }
    // Contacts at the very end of motions of many lengths: what the tree gives is what the loop gives.
    let mut r = Rng(9);
    let mut ends = 0;
    for _ in 0..4000 {
        let (start, far) = (r.below(1000) as f64 / 100.0, (1 + r.below(30)) as f64 / 10.0);
        let step = (1 + r.below(200)) as f64 / 10.0;
        let wall = start + step * far;
        let boxes: Vec<Aabb> =
            (0..12).map(|i| Aabb::new([wall, 0.0, 0.0], [wall + f64::from(i % 3), 1.0, 1.0]).unwrap()).collect();
        let x = build(boxes.clone(), vec![1; 12]);
        let q = Question::First {
            by: Sweep::ray([start, 0.5, 0.5], [step, 0.0, 0.0], far).unwrap(),
            k: 5,
            filter: Filter::ALL,
        };
        let mut want = brute(&boxes, &[1; 12], &q);
        want.truncate(5);
        ends += usize::from(!want.is_empty());
        assert_eq!(ask(&x, q), want);
    }
    assert!(ends > 1000, "{ends}");
}

/// Asking for all of many equal boxes took quadratic time once, and the steps did not show it.
#[test]
fn asking_for_all_of_many_is_not_slow() {
    let one = Aabb::new([0.0; 3], [1.0; 3]).unwrap();
    let n = 200_000;
    let x = build(vec![one; n], vec![1; n]);
    let start = std::time::Instant::now();
    let got = ask(&x, Question::Nearest { to: one, k: n, far: 1.0, filter: Filter::ALL });
    assert!(got.len() == n && got.windows(2).all(|w| w[0].item < w[1].item));
    // About 0.1 s in a debug build. With the old way it was more than 9 s in a release build.
    assert!(start.elapsed().as_secs() < 5);
}

#[test]
fn the_border_of_the_range_is_allowed() {
    let e = 10_000.0;
    let points =
        vec![[e, 0.0, 0.0], [e, 1.0, 0.0], [e, 0.0, 1.0], [0.0, -1.0, -1.0], [0.0, 3.0, -1.0], [0.0, -1.0, 3.0]];
    let faces = vec![[0, 1, 2], [3, 4, 5]];
    let x = FaceIndex::build(points, faces, Digest::of(b"m"), &Limits::MAX, &mut Work::unbounded()).unwrap();
    let w = &mut Work::unbounded();
    let first = |a: P3, b: P3, w: &mut Work| x.first(a, b, w).unwrap().map(|h| (h.face, h.t));
    assert!(!x.free([-6000.0, 0.0, 0.0], [6000.0, 0.0, 0.0], w).unwrap());
    assert_eq!(first([-e, 0.25, 0.25], [e, 0.25, 0.25], w), Some((1, 0.5)));
    assert_eq!(first([e, 0.25, 0.25], [-e, 0.25, 0.25], w), Some((0, 0.0)));
    assert_eq!(code(x.free([e + 1.0, 0.0, 0.0], [0.0; 3], w)), Code::OutOfBounds);
    let edge = Aabb::new([e - 1.0, 0.0, 0.0], [e, 1.0, 1.0]).unwrap();
    assert!(Question::clear_way(edge, [-2.0 * e, 0.0, 0.0], 0.5, 1, Filter::ALL).is_ok());
    for (motion, want) in [([f64::NAN, 0.0, 0.0], Code::NonFinite), ([-2.1 * e, 0.0, 0.0], Code::OutOfBounds)] {
        assert_eq!(code(Question::clear_way(edge, motion, 0.5, 1, Filter::ALL)), want);
    }
}

/// Taking things away one after another: nothing that is gone is found again, and all that is left still is.
#[test]
fn what_was_removed_is_never_found_again() {
    let mut r = Rng(20);
    let (mut found, mut gone) = (0, 0);
    for round in 0..60 {
        let kind = round % 4;
        let mut left: Vec<(u32, Aabb, u32)> = (0..40).map(|name| (name, r.small(kind), r.below(8) as u32)).collect();
        let of = |left: &[(u32, Aabb, u32)]| -> (Vec<Aabb>, Vec<u32>) { left.iter().map(|x| (x.1, x.2)).unzip() };
        let mut revision = 1;
        let index = |left: &[(u32, Aabb, u32)], revision| {
            let (boxes, layers) = of(left);
            BoxIndex::build(boxes, layers, stamp(revision), &Limits::MAX, &mut Work::unbounded()).unwrap()
        };
        let mut x = index(&left, revision);
        while !left.is_empty() {
            let (name, was, layer) = left.remove(r.below(left.len() as u64) as usize);
            let (boxes, layers) = of(&left);
            // An index cannot lose a box by itself, and the old one does not answer for the new revision.
            assert!(x.clone().refit(boxes.clone(), stamp(revision + 1), &mut Work::unbounded()).is_err());
            revision += 1;
            let there = Question::Overlap { with: was, filter: Filter::ALL };
            let old = x.ask(&stamp(revision), &[there], &Limits::MAX, &mut Work::unbounded());
            assert_eq!(code(old), Code::Stale);
            let next = index(&left, revision);
            assert!(next.content() != x.content());
            for q in questions(&mut r, kind, 40).into_iter().chain([there]) {
                let got = ask(&next, q);
                assert_eq!(got, brute(&boxes, &layers, &q), "round {round}, without {name}: {q:?}");
                assert!(got.iter().all(|f| left[f.item as usize].0 != name));
                found += got.len();
            }
            // Before, it was there.
            gone += usize::from(layer != 0 && ask(&x, there).iter().any(|f| x.boxes()[f.item as usize] == was));
            x = next;
        }
        assert!(x.is_empty());
    }
    assert!(found > 5_000 && gone > 1_500, "{found} found, {gone} gone");
}
