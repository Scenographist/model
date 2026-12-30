//! The same question asked in another way has the same answer (#223): moved, turned, mirrored, stretched, in other
//! units, the other way round, numbered anew. What it has to be comes from whole numbers and fractions of `i128`, which
//! share no code with the kernels.
//!
//! Coordinates are whole eighths of a metre. Then every map here but the change of units is exact in an `f64`, so the
//! answers have to be the same to the last bit, and not nearly the same.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]
use sceno_geometry::bounds::Overlap;
use sceno_geometry::obb::{Gap, Obb};
use sceno_geometry::sweep::segment_hits_triangle;
use sceno_geometry::{Aabb, Placement, Sweep};
use sceno_scene::*;
use sceno_spatial::*;
use sceno_types::*;
use std::cmp::Ordering;

type I3 = [i64; 3];
type Whole = [[i64; 3]; 3];

struct Rng(u64);
impl Rng {
    fn below(&mut self, n: i64) -> i64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        ((z ^ (z >> 31)) % n as u64) as i64
    }
    /// From `-n` to `n`.
    fn within(&mut self, n: i64) -> i64 {
        self.below(2 * n + 1) - n
    }
    fn point(&mut self, n: i64) -> I3 {
        [0; 3].map(|_| self.within(n))
    }
}
/// A fraction with a positive lower part.
#[derive(Clone, Copy, Debug)]
struct Q(i128, i128);
impl Q {
    fn new(n: i64, d: i64) -> Q {
        if d < 0 { Q(-i128::from(n), -i128::from(d)) } else { Q(i128::from(n), i128::from(d)) }
    }
    fn cmp(&self, o: &Q) -> Ordering {
        (self.0 * o.1).cmp(&(o.0 * self.1))
    }
    fn max(self, o: Q) -> Q {
        if self.cmp(&o).is_lt() { o } else { self }
    }
    fn min(self, o: Q) -> Q {
        if self.cmp(&o).is_gt() { o } else { self }
    }
    fn f64(&self) -> f64 {
        self.0 as f64 / self.1 as f64
    }
}
fn add(a: I3, b: I3) -> I3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn sub(a: I3, b: I3) -> I3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: I3, b: I3) -> i64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: I3, b: I3) -> I3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn times(m: &Whole, v: I3) -> I3 {
    m.map(|row| dot(row, v))
}
/// Eighths as metres. Exact.
fn m(p: I3) -> P3 {
    p.map(|x| x as f64 / 8.0)
}
/// A box in whole eighths: two opposite corners, lowest first.
type Box3 = [I3; 2];
fn sorted([a, b]: Box3) -> Box3 {
    [[0, 1, 2].map(|k| a[k].min(b[k])), [0, 1, 2].map(|k| a[k].max(b[k]))]
}
fn aabb(b: Box3) -> Aabb {
    Aabb::new(m(b[0]), m(b[1])).unwrap()
}
/// Some are plates, rods and points.
fn some_box(r: &mut Rng, reach: i64, size: i64) -> Box3 {
    let a = r.point(reach);
    [a, add(a, [0; 3].map(|_| if r.below(4) == 0 { 0 } else { r.below(size) }))]
}

/// Two of three are aimed at the other box or its surface. Some go along an axis.
fn some_way(r: &mut Rng, a: Box3, b: Box3) -> I3 {
    let aimed = r.below(3) > 0;
    let (from, to, by) = (a[r.below(2) as usize], b[r.below(2) as usize], 1 + r.below(2));
    [0, 1, 2].map(|k| match (r.below(4), aimed) {
        (0, _) => 0,
        (_, true) => (to[k] - from[k]) * by,
        _ => r.within(40),
    })
}

/// The 48 ways to put a cube onto itself: turns by 90 degrees and mirrors.
fn symmetries() -> Vec<Whole> {
    let mut out = vec![];
    for order in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] {
        for signs in 0..8 {
            let mut m = [[0; 3]; 3];
            for (k, row) in m.iter_mut().enumerate() {
                row[order[k]] = if signs >> k & 1 == 1 { -1 } else { 1 };
            }
            out.push(m);
        }
    }
    out
}
/// Turn or mirror, then move. The move is up to 8 km.
#[derive(Clone, Copy, Debug)]
struct Map {
    turn: Whole,
    by: I3,
}
impl Map {
    fn any(r: &mut Rng, all: &[Whole]) -> Map {
        Map { turn: all[r.below(all.len() as i64) as usize], by: r.point(64_000) }
    }
    fn way(&self, v: I3) -> I3 {
        times(&self.turn, v)
    }
    fn point(&self, p: I3) -> I3 {
        add(self.way(p), self.by)
    }
    fn body(&self, b: Box3) -> Box3 {
        sorted(b.map(|p| self.point(p)))
    }
}

/// When a moving box meets another, in fractions, and whether they only touch.
fn meets(a: Box3, v: I3, far: Q, b: Box3) -> Option<(Q, bool)> {
    let (mut enter, mut exit, mut inside) = (Q(0, 1), far, true);
    for k in 0..3 {
        if v[k] == 0 {
            if a[0][k] > b[1][k] || b[0][k] > a[1][k] {
                return None;
            }
            inside &= a[0][k] < b[1][k] && b[0][k] < a[1][k];
            continue;
        }
        let (s, t) = (Q::new(b[0][k] - a[1][k], v[k]), Q::new(b[1][k] - a[0][k], v[k]));
        (enter, exit) = (enter.max(s.min(t)), exit.min(s.max(t)));
    }
    match enter.cmp(&exit) {
        Ordering::Greater => None,
        o => Some((enter, !inside || o.is_eq())),
    }
}
fn said(a: Box3, v: I3, far: f64, b: Box3) -> Option<(u64, bool)> {
    let c = Sweep::new(aabb(a), m(v), far).unwrap().meets(&aabb(b))?;
    Some((c.t.to_bits(), c.grazing))
}
fn within(got: f64, want: f64, units: f64) -> bool {
    (got - want).abs() <= units * f64::EPSILON * want.abs()
}

#[test]
fn a_moving_box_meets_the_same_thing_wherever_and_however_it_is_put() {
    let (mut r, all) = (Rng(1), symmetries());
    let (mut hits, mut grazing, mut misses, mut close) = (0, 0, 0, 0);
    for i in 0..60_000 {
        let (mut a, b) = (some_box(&mut r, 24, 16), some_box(&mut r, 24, 16));
        if i % 3 == 0 {
            a[1] = a[0]; // a ray
        }
        let v = some_way(&mut r, a, b);
        let want = meets(a, v, Q(1, 1), b);
        let got = said(a, v, 1.0, b);
        assert_eq!(got.map(|g| g.1), want.map(|w| w.1), "{a:?} {v:?} {b:?}");
        if let (Some((t, _)), Some((q, _))) = (got, want) {
            assert!(within(f64::from_bits(t), q.f64(), 3.0));
        }
        match want {
            None => misses += 1,
            Some((_, true)) => grazing += 1,
            Some(_) => hits += 1,
        }
        // Moved up to 8 km, turned and mirrored.
        let f = Map::any(&mut r, &all);
        assert_eq!(said(f.body(a), f.way(v), 1.0, f.body(b)), got, "{f:?} {a:?} {v:?} {b:?}");
        // Another length of the same unit on each axis. Time does not change.
        let s = [0; 3].map(|_| 1 << r.below(5));
        let stretch = |p: I3| [0, 1, 2].map(|k| p[k] * s[k]);
        assert_eq!(said(a.map(stretch), stretch(v), 1.0, b.map(stretch)), got);
        // The other one moves, the other way.
        assert_eq!(said(b, v.map(|x| -x), 1.0, a), got);
        // Twice as fast for half as long.
        let half = |g: Option<(u64, bool)>| g.map(|(t, g)| ((f64::from_bits(t) / 2.0).to_bits(), g));
        assert_eq!(said(a, v.map(|x| 2 * x), 0.5, b), half(got));
        // Clearance is a larger body, or a larger obstacle.
        let c = r.below(6);
        let grown = |b: Box3| [b[0].map(|x| x - c), b[1].map(|x| x + c)];
        let clear = Sweep::new(aabb(a), m(v), 1.0).unwrap().grown(c as f64 / 8.0).meets(&aabb(b));
        let exact = meets(a, v, Q(1, 1), grown(b));
        // It is made larger by one step of an `f64` more, so what is exactly far enough away is met, and never missed.
        assert_eq!(clear.is_some(), exact.is_some(), "{a:?} {v:?} {b:?} {c}");
        if let (Some(x), Some((q, only))) = (clear, exact) {
            assert!(x.t <= q.f64() && q.f64() - x.t < 1e-14 && (only || !x.grazing));
            close += usize::from(only && c > 0);
        }
        assert!(got.is_none() || clear.is_some_and(|x| x.t <= f64::from_bits(got.unwrap().0)));
        // Backwards from the end it meets the thing too, or neither way does.
        let back = said(a.map(|p| add(p, v)), v.map(|x| -x), 1.0, b);
        assert_eq!(back.map(|g| g.1), got.map(|g| g.1));
        // And it leaves where it came in: both times together are the whole way or less.
        if let (Some((s, _)), Some((t, _))) = (got, back) {
            assert!(f64::from_bits(s) + f64::from_bits(t) <= 1.0 + 1e-15);
        }
    }
    assert!(hits > 5_000 && grazing > 500 && misses > 5_000 && close > 500, "{hits} {grazing} {misses} {close}");
}

/// Where a segment first meets a triangle, by cutting it with the plane and the three sides.
fn crossing(p: I3, q: I3, t: [I3; 3]) -> Option<Q> {
    let (n, d) = (cross(sub(t[1], t[0]), sub(t[2], t[0])), sub(q, p));
    if n == [0; 3] {
        return None;
    }
    let (mut lo, mut hi) = (Q(0, 1), Q(1, 1));
    let (s, v) = (dot(n, sub(p, t[0])), dot(n, d));
    if v != 0 {
        (lo, hi) = (lo.max(Q::new(-s, v)), hi.min(Q::new(-s, v)));
    } else if s != 0 {
        return None;
    }
    for (x, y) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
        let inward = cross(n, sub(y, x));
        let (s, v) = (dot(inward, sub(p, x)), dot(inward, d));
        match v.cmp(&0) {
            Ordering::Equal if s < 0 => return None,
            Ordering::Equal => {}
            Ordering::Greater => lo = lo.max(Q::new(-s, v)),
            Ordering::Less => hi = hi.min(Q::new(-s, v)),
        }
    }
    lo.cmp(&hi).is_le().then_some(lo)
}

#[test]
fn a_ray_meets_a_triangle_at_the_same_part_of_its_way() {
    let (mut r, all) = (Rng(2), symmetries());
    let (mut hits, mut edges, mut worst) = (0, 0, 0.0f64);
    for i in 0..60_000 {
        let t = [0; 3].map(|_| r.point(12));
        let p = r.point(12);
        // To a corner, through a corner, along the plane, anywhere.
        let mut q = match i % 4 {
            0 => t[0],
            1 => sub(add(t[0], t[0]), p),
            _ => r.point(12),
        };
        let mut t = t;
        let mut p = p;
        if i % 5 == 0 {
            let k = r.below(3) as usize;
            for x in [&mut p, &mut q].into_iter().chain(&mut t) {
                x[k] = 3;
            }
        }
        let want = crossing(p, q, t);
        let hit = |p: I3, q: I3, t: [I3; 3]| {
            let [a, b, c] = t.map(m);
            segment_hits_triangle(&m(p), &m(q), [&a, &b, &c])
        };
        let mut check = |p: I3, q: I3, t: [I3; 3], want: Option<Q>, how: &str| {
            let got = hit(p, q, t);
            assert_eq!(got.is_some(), want.is_some(), "{how}: {p:?} {q:?} {t:?}");
            if let (Some(got), Some(want)) = (got, want) {
                worst = worst.max((got - want.f64()).abs());
            }
        };
        check(p, q, t, want, "as it is");
        check(p, q, [t[1], t[2], t[0]], want, "from another corner");
        check(p, q, [t[0], t[2], t[1]], want, "seen from behind");
        let f = Map::any(&mut r, &all);
        check(f.point(p), f.point(q), t.map(|x| f.point(x)), want, "moved, turned, mirrored");
        // Any whole matrix that does not flatten space: stretched and slanted, and the part of the way is the same.
        let slant = loop {
            let s = [0; 3].map(|_| r.point(3));
            if dot(s[0], cross(s[1], s[2])) != 0 {
                break s;
            }
        };
        let g = |x: I3| times(&slant, x);
        check(g(p), g(q), t.map(g), want, "slanted");
        // The way back meets it too. Together the two are at most the whole way.
        let back = crossing(q, p, t);
        assert_eq!(back.is_some(), want.is_some());
        check(q, p, t, back, "backwards");
        hits += usize::from(want.is_some());
        edges += usize::from(want.is_some() && i % 4 < 2);
    }
    assert!(hits > 15_000 && edges > 10_000 && worst < 1e-12, "{hits} {edges} {worst}");
}

fn stamp() -> Stamp {
    let key = SceneKey { project: "p".into(), scene: "s".into(), revision: 1, digest: Digest::of(b"scene") };
    Stamp { key, view: Digest::of(b"reader") }
}
fn index(boxes: &[Box3]) -> BoxIndex {
    let (boxes, layers): (Vec<_>, _) = boxes.iter().map(|b| (aabb(*b), 1)).unzip();
    BoxIndex::build(boxes, layers, stamp(), &Limits::MAX, &mut Work::unbounded()).unwrap()
}
/// A question in whole eighths.
#[derive(Clone, Copy, Debug)]
enum Ask {
    Overlap(Box3),
    Nearest(Box3, usize),
    First(Box3, I3, usize),
}
impl Ask {
    fn put(&self, f: &Map) -> Ask {
        match *self {
            Ask::Overlap(b) => Ask::Overlap(f.body(b)),
            Ask::Nearest(b, k) => Ask::Nearest(f.body(b), k),
            Ask::First(b, v, k) => Ask::First(f.body(b), f.way(v), k),
        }
    }
    fn question(&self) -> Question {
        let filter = Filter::ALL;
        match *self {
            Ask::Overlap(b) => Question::Overlap { with: aabb(b), filter },
            Ask::Nearest(b, k) => Question::Nearest { to: aabb(b), k, far: f64::INFINITY, filter },
            Ask::First(b, v, k) => Question::First { by: Sweep::new(aabb(b), m(v), 1.0).unwrap(), k, filter },
        }
    }
    /// Item, value and whether they only touch, by a loop over everything in fractions. The value of `Nearest` is squared.
    fn answer(&self, boxes: &[Box3]) -> Vec<(u32, Q, bool)> {
        let apart = |a: Box3, b: Box3| -> i64 {
            (0..3).map(|k| (a[0][k] - b[1][k]).max(b[0][k] - a[1][k]).max(0).pow(2)).sum()
        };
        let each = boxes.iter().enumerate().filter_map(|(i, b)| {
            let (value, touching) = match *self {
                Ask::Overlap(a) => {
                    // Without a common volume they only touch, also if one is a plate in the middle of the other.
                    let inside = (0..3).all(|k| a[0][k].max(b[0][k]) < a[1][k].min(b[1][k]));
                    (apart(a, *b) == 0).then_some((Q(0, 1), !inside))?
                }
                Ask::Nearest(a, _) => (Q::new(apart(a, *b), 64), false),
                Ask::First(a, v, _) => meets(a, v, Q(1, 1), *b)?,
            };
            Some((i as u32, value, touching))
        });
        let mut all: Vec<_> = each.collect();
        all.sort_by(|x, y| x.1.cmp(&y.1).then(x.0.cmp(&y.0)));
        if let Ask::Nearest(_, k) | Ask::First(_, _, k) = *self {
            all.truncate(k);
        }
        all
    }
}
fn found(x: &BoxIndex, q: &Ask) -> Vec<(u32, u64, bool)> {
    let (all, _) = x.ask(x.stamp(), &[q.question()], &Limits::MAX, &mut Work::unbounded()).unwrap();
    all.iter().map(|f| (f.item, f.value.to_bits(), f.touching)).collect()
}

#[test]
fn an_index_gives_the_same_boxes_wherever_and_however_they_are_put() {
    let (mut r, all) = (Rng(3), symmetries());
    let (mut answers, mut ties) = (0, 0);
    for round in 0..400 {
        let n = 1 + r.below(60) as usize;
        let mut boxes: Vec<Box3> = (0..n).map(|_| some_box(&mut r, 20, 12)).collect();
        // Some are there twice, so that numbers decide.
        for _ in 0..n / 5 {
            boxes.push(boxes[r.below(n as i64) as usize]);
        }
        let n = boxes.len();
        let f = Map::any(&mut r, &all);
        let put: Vec<Box3> = boxes.iter().map(|b| f.body(*b)).collect();
        // Numbered anew.
        let mut order: Vec<usize> = (0..n).collect();
        (1..n).rev().for_each(|i| order.swap(i, r.below(i as i64 + 1) as usize));
        let mixed: Vec<Box3> = order.iter().map(|i| boxes[*i]).collect();
        // Things that are far away on every side of the last question.
        let mut more = boxes.clone();
        more.extend((0..20).map(|_| some_box(&mut r, 20, 12).map(|p| add(p, [4000, -4000, 4000]))));
        let [a, b, c, d] = [&boxes, &put, &mixed, &more].map(|b| index(b));
        for i in 0..30 {
            let (with, k) = (some_box(&mut r, 24, 12), 1 + r.below(n as i64) as usize);
            let q = match (round + i) % 3 {
                0 => Ask::Overlap(with),
                1 => Ask::Nearest(with, k),
                _ => Ask::First(with, r.point(40), k),
            };
            let (got, want) = (found(&a, &q), q.answer(&boxes));
            let same = |x: &(u32, u64, bool), y: &(u32, Q, bool)| (x.0, x.2) == (y.0, y.2);
            assert!(
                got.len() == want.len() && got.iter().zip(&want).all(|(x, y)| same(x, y)),
                "{q:?} {got:?} {want:?}"
            );
            for (g, w) in got.iter().zip(&want) {
                let value = if let Ask::Nearest(..) = q { w.1.f64().sqrt() } else { w.1.f64() };
                assert!(within(f64::from_bits(g.1), value, 3.0), "{q:?}");
            }
            assert_eq!(found(&b, &q.put(&f)), got, "{f:?} {q:?}");
            let numbers = |x: &[(u32, u64, bool)]| x.iter().map(|f| (f.1, f.2)).collect::<Vec<_>>();
            let (mut anew, mut before) = (numbers(&found(&c, &q)), numbers(&got));
            // Whether the last of a list that was cut touches depends on which of the equals was taken.
            if anew.len() == k {
                anew.iter_mut().chain(&mut before).for_each(|x| x.1 = false);
            }
            anew.sort_unstable();
            before.sort_unstable();
            assert_eq!(anew, before, "{q:?}");
            if !matches!(q, Ask::Nearest(..)) || k <= n && got.len() == k {
                assert_eq!(found(&d, &q), got, "something far away changed the answer to {q:?}");
            }
            // What was not in the answer can go.
            if let Some(last) = (0..n as u32).rev().find(|i| got.iter().all(|g| g.0 != *i)) {
                let fewer: Vec<Box3> = boxes.iter().enumerate().filter(|b| b.0 as u32 != last).map(|b| *b.1).collect();
                let moved = |i: u32| i - u32::from(i > last);
                let want: Vec<_> = got.iter().map(|g| (moved(g.0), g.1, g.2)).collect();
                if i % 6 == 0 && !fewer.is_empty() {
                    assert_eq!(found(&index(&fewer), &q), want);
                }
            }
            answers += got.len();
            ties += got.windows(2).filter(|w| w[0].1 == w[1].1).count();
        }
    }
    assert!(answers > 50_000 && ties > 3_000, "{answers} {ties}");
}

#[test]
fn the_first_face_of_a_mesh_is_the_same_wherever_and_however_it_is_put() {
    let (mut r, all) = (Rng(4), symmetries());
    let (mut hits, mut free) = (0, 0);
    for _ in 0..400 {
        let n = 3 + r.below(20);
        let points: Vec<I3> = (0..n).map(|_| r.point(12)).collect();
        let faces: Vec<Tri> = (0..2 * n).map(|_| [0; 3].map(|_| r.below(n) as u32)).collect();
        let f = Map::any(&mut r, &all);
        let make = |points: &[I3], faces: &[Tri]| {
            let points = points.iter().map(|p| m(*p)).collect();
            FaceIndex::build(points, faces.to_vec(), Digest::of(b"m"), &Limits::MAX, &mut Work::unbounded()).unwrap()
        };
        let put: Vec<I3> = points.iter().map(|p| f.point(*p)).collect();
        let behind: Vec<Tri> = faces.iter().map(|t| [t[2], t[1], t[0]]).collect();
        let [a, b, c] = [make(&points, &faces), make(&put, &faces), make(&points, &behind)];
        for i in 0..40 {
            let from = r.point(12);
            let to = if i % 3 == 0 { points[r.below(n) as usize] } else { r.point(12) };
            let mut first: Option<(Q, u32)> = None;
            for (i, t) in faces.iter().enumerate() {
                if let Some(q) = crossing(from, to, t.map(|v| points[v as usize]))
                    && first.is_none_or(|(best, _)| q.cmp(&best).is_lt())
                {
                    first = Some((q, i as u32));
                }
            }
            let ask = |x: &FaceIndex, from: I3, to: I3| {
                let free = x.free(m(from), m(to), &mut Work::unbounded()).unwrap();
                let hit = x.first(m(from), m(to), &mut Work::unbounded()).unwrap();
                assert_eq!(free, hit.is_none());
                hit
            };
            for hit in [ask(&a, from, to), ask(&b, f.point(from), f.point(to)), ask(&c, from, to)] {
                assert_eq!(hit.map(|h| h.face), first.map(|f| f.1), "{from:?} {to:?}");
                assert!(hit.is_none_or(|h| (h.t - first.unwrap().0.f64()).abs() < 1e-12));
            }
            // The way back is free if this one is.
            assert_eq!(ask(&a, to, from).is_none(), first.is_none());
            hits += usize::from(first.is_some());
            free += usize::from(first.is_none());
        }
    }
    assert!(hits > 3_000 && free > 1_000, "{hits} {free}");
}

/// A turn by whole numbers: the matrix `rows / length` of a quaternion of whole numbers.
#[derive(Clone, Copy, Debug)]
struct Turn {
    rows: Whole,
    length: i64,
}
impl Turn {
    fn any(r: &mut Rng) -> Turn {
        let [w, x, y, z] = loop {
            let q = [0; 4].map(|_| r.within(3));
            if q != [0; 4] {
                break q;
            }
        };
        let rows = [
            [w * w + x * x - y * y - z * z, 2 * (x * y - w * z), 2 * (x * z + w * y)],
            [2 * (x * y + w * z), w * w - x * x + y * y - z * z, 2 * (y * z - w * x)],
            [2 * (x * z - w * y), 2 * (y * z + w * x), w * w - x * x - y * y + z * z],
        ];
        Turn { rows, length: w * w + x * x + y * y + z * z }
    }
    fn axis(&self, k: usize) -> I3 {
        self.rows.map(|r| r[k])
    }
}
/// A turned box in whole eighths: middle and half sizes.
#[derive(Clone, Copy, Debug)]
struct Turned {
    centre: I3,
    half: I3,
    turn: Turn,
}
impl Turned {
    fn obb(&self) -> Obb {
        let rotation = self.turn.rows.map(|r| r.map(|x| x as f64 / self.turn.length as f64));
        Obb { centre: m(self.centre), half: m(self.half), rotation }
    }
    fn put(&self, f: &Map) -> Turned {
        let rows = [0, 1, 2].map(|i| [0, 1, 2].map(|j| (0..3).map(|k| f.turn[i][k] * self.turn.rows[k][j]).sum()));
        Turned { centre: f.point(self.centre), turn: Turn { rows, ..self.turn }, ..*self }
    }
}
/// How two turned boxes stand, by the sign of whole numbers along the 15 directions that can separate them.
fn stand(a: &Turned, b: &Turned) -> Ordering {
    let axes = |o: &Turned| [0, 1, 2].map(|k| o.turn.axis(k));
    let (u, v, d) = (axes(a), axes(b), sub(b.centre, a.centre));
    let mut directions: Vec<I3> = u.iter().chain(&v).copied().collect();
    directions.extend(u.iter().flat_map(|x| v.iter().map(|y| cross(*x, *y))).filter(|n| *n != [0; 3]));
    let wide = |o: &Turned, axes: &[I3; 3], n: I3| -> i128 {
        (0..3).map(|k| i128::from(o.half[k]) * i128::from(dot(axes[k], n).abs())).sum()
    };
    let (p, q) = (i128::from(a.turn.length), i128::from(b.turn.length));
    let gap = |n: I3| i128::from(dot(d, n).abs()) * p * q - wide(a, &u, n) * q - wide(b, &v, n) * p;
    directions.iter().map(|n| gap(*n)).max().unwrap().cmp(&0)
}
fn verdict(g: &Gap) -> Ordering {
    match g {
        Gap::Apart { .. } => Ordering::Greater,
        Gap::Touching => Ordering::Equal,
        Gap::Overlapping => Ordering::Less,
    }
}
fn metres(g: &Gap) -> f64 {
    if let Gap::Apart { distance, .. } = g { *distance } else { 0.0 }
}

#[test]
fn turned_boxes_are_as_far_apart_wherever_and_however_they_are_put() {
    let (mut r, all) = (Rng(5), symmetries());
    let mut seen = [0; 3];
    for i in 0..40_000 {
        let reach = 40;
        let mut one = |turn: Turn| Turned { centre: r.point(reach), half: r.point(12).map(i64::abs), turn };
        let mut r = Rng(i);
        let (s, t) = (Turn::any(&mut r), Turn::any(&mut r));
        let (a, mut b) = (one(s), one(t));
        let mut known = None;
        if i % 4 == 0 {
            // Both turned alike, so the gap is known: in the axes of the boxes, all sizes are multiples of `length`.
            let l = s.length;
            let (h, k) = (r.point(4).map(i64::abs), r.point(4).map(i64::abs));
            let way = r.point(8);
            let a = Turned { half: h.map(|x| x * l), ..a };
            b = Turned { centre: add(a.centre, times(&s.rows, way)), half: k.map(|x| x * l), turn: s };
            let square: i64 = (0..3).map(|i| (way[i].abs() - h[i] - k[i]).max(0).pow(2)).sum();
            known = Some((a, l as f64 * (square as f64).sqrt() / 8.0));
        }
        let a = known.map_or(a, |k| k.0);
        let (want, got) = (stand(&a, &b), a.obb().gap(&b.obb()));
        assert_eq!(verdict(&got), want, "{a:?} {b:?} {got:?}");
        seen[(want as i8 + 1) as usize] += 1;
        let d = metres(&got);
        if let Some((_, k)) = known {
            assert!((d - k).abs() < 1e-11, "{d} {k}");
        }
        // Turned by quarters and mirrored, about the origin and up to 8 km away. The corners are rounded there.
        let same = |a: Obb, b: Obb, factor: f64, by: f64, how: &str| {
            let g = a.gap(&b);
            assert_eq!(verdict(&g), want, "{how}: {a:?} {b:?}");
            assert!((metres(&g) - factor * d).abs() <= by, "{how}: {} and {d}", metres(&g));
        };
        same(b.obb(), a.obb(), 1.0, 1e-12, "the other way round");
        let f = Map::any(&mut r, &all);
        same(a.put(&Map { by: [0; 3], ..f }).obb(), b.put(&Map { by: [0; 3], ..f }).obb(), 1.0, 1e-12, "turned");
        same(a.put(&f).obb(), b.put(&f).obb(), 1.0, 1e-9, "turned and moved");
        // Twice as large.
        let two = |o: Obb| Obb { centre: o.centre.map(|x| x * 2.0), half: o.half.map(|x| x * 2.0), ..o };
        same(two(a.obb()), two(b.obb()), 2.0, 1e-12, "twice as large");
        // A box of another name: its sides counted from another corner.
        let other = |o: Obb| Obb {
            half: [o.half[2], o.half[0], o.half[1]],
            rotation: o.rotation.map(|r| [-r[2], r[0], r[1]]),
            ..o
        };
        same(other(a.obb()), b.obb(), 1.0, 1e-12, "with other names for its sides");
    }
    assert!(seen.iter().all(|n| *n > 500), "{seen:?}");
}

/// Files come in inches, feet and millimetres and with Z up. A coordinate is rounded once on the way to metres.
///
/// What is surely apart or surely in each other stays so. Where two boxes share a face, rounding both the same way keeps
/// it shared. A contact of moving boxes that hangs on a sum of two coordinates can be lost or found: that is counted.
#[test]
fn a_scene_in_other_units_has_the_same_answers() {
    let mut r = Rng(6);
    for unit in LengthUnit::ALL {
        let one = f64::from(unit.tenth_millimetres()) / 1e4;
        let (mut sure, mut touching, mut lost) = (0, 0, 0);
        for axes in [Axes::SCENE, Axes::Z_UP] {
            let change = FrameChange::between(Frame { unit, axes }, Frame::SCENE);
            let put = |p: I3| change.point(p.map(|x| x as f64));
            let boxed = |b: Box3| Aabb::of([put(b[0]), put(b[1])].iter());
            for _ in 0..5_000 {
                let (a, b) = (some_box(&mut r, 24, 16), some_box(&mut r, 24, 16));
                let v = some_way(&mut r, a, b);
                // Standing still: nothing is added, so touching stays touching.
                let still = |x: Box3, y: Box3| Ask::Overlap(x).answer(&[y]).first().map(|f| f.2);
                let relation = match still(a, b) {
                    None => Overlap::Disjoint,
                    Some(true) => Overlap::Touch,
                    Some(false) => Overlap::Overlap,
                };
                assert_eq!(boxed(a).relation(&boxed(b)), relation);
                let apart = Ask::Nearest(a, 1).answer(&[b])[0].1.f64().sqrt() * 8.0 * one;
                assert!((boxed(a).distance_squared(&boxed(b)).sqrt() - apart).abs() < 1e-12);
                // Moving.
                let want = meets(a, v, Q(1, 1), b);
                let got = Sweep::new(boxed(a), put(v), 1.0).unwrap().meets(&boxed(b));
                let grazing = want.is_some_and(|w| w.1);
                if let (Some(g), Some(w)) = (got, want) {
                    assert!((g.t - w.0.f64()).abs() < 1e-12);
                }
                if grazing {
                    touching += 1;
                    lost += usize::from(got.is_none());
                    // A clearance of a millionth of a millimetre finds them all.
                    let near = Sweep::new(boxed(a), put(v), 1.0).unwrap().grown(1e-9);
                    assert!(near.meets(&boxed(b)).is_some(), "{unit:?} {a:?} {v:?} {b:?}");
                } else {
                    // Without a contact in whole numbers there is none in metres, not even one that only touches.
                    assert_eq!(got.map(|g| g.grazing), want.map(|w| w.1), "{unit:?} {a:?} {v:?} {b:?}");
                    sure += 1;
                }
            }
        }
        // Turned boxes, up to 8 km away on the far side of every axis. Their gap is known, and often it is zero.
        let mut seen = [0; 3];
        for _ in 0..5_000 {
            let turn = Turn::any(&mut r);
            let (h, k) = (r.point(4).map(i64::abs), r.point(4).map(i64::abs));
            let (way, far) = (r.point(8), [0; 3].map(|_| -r.below((8000.0 / one) as i64)));
            let change = FrameChange::between(Frame { unit, axes: Axes::SCENE }, Frame::SCENE);
            let put = |p: I3| change.point(p.map(|x| x as f64));
            let make = |centre: I3, half: I3| Obb {
                centre: put(centre),
                half: put(half.map(|x| x * turn.length)),
                rotation: turn.rows.map(|r| r.map(|x| x as f64 / turn.length as f64)),
            };
            let got = make(far, h).gap(&make(add(far, times(&turn.rows, way)), k));
            let deep = [0, 1, 2].map(|i| way[i].abs() - h[i] - k[i]);
            let want = deep.iter().max().unwrap().cmp(&0);
            assert_eq!(verdict(&got), want, "{unit:?} {far:?} {turn:?} {h:?} {k:?} {way:?} {got:?}");
            let square: i64 = deep.iter().map(|x| x.max(&0).pow(2)).sum();
            assert!((metres(&got) - turn.length as f64 * (square as f64).sqrt() * one).abs() < 1e-8);
            seen[(want as i8 + 1) as usize] += 1;
        }
        assert!(seen.iter().all(|n| *n > 300), "{seen:?}");
        println!("{unit:?}: {touching} only touch, and {lost} of them are missed after rounding");
        assert!(sure > 7_000 && touching > 200, "{sure} {touching}");
        // A whole number of metres is not rounded.
        assert!(unit != LengthUnit::M || lost == 0);
    }
}

fn scene(space: Space, objects: Vec<Object>) -> Scene {
    let key = SceneKey { project: "p".into(), scene: "s".into(), revision: 1, digest: Digest::of(b"d") };
    let input = SceneInput {
        key,
        view: Digest::of(b"v"),
        partial: false,
        space,
        objects,
        lights: vec![],
        cameras: vec![],
        cues: vec![],
        rules: vec![],
    };
    Scene::build(input, &Limits::MAX, &mut Work::unbounded()).unwrap()
}
fn thing(id: &str, parent: &str, placement: Placement, size: Option<P3>) -> Object {
    Object {
        id: id.into(),
        parent: if parent.is_empty() { Link::None } else { Link::To(parent.into()) },
        kind: "box".into(),
        placement: Some(placement),
        size,
        material: Link::None,
        visible: true,
        locked: false,
        measured: true,
    }
}
fn facts(s: &Scene, questions: &[Query<'_>]) -> Vec<Fact> {
    let all = s.ask(s.key(), s.view(), questions, &Limits::MAX, &mut Work::unbounded()).unwrap();
    all.into_iter().map(|a| a.unwrap().fact).collect()
}
fn close(a: &Fact, b: &Fact, factor: f64) -> bool {
    match (a, b) {
        (Fact::Metres(x), Fact::Metres(y)) => (x * factor - y).abs() < 1e-9 * factor.max(1.0),
        (Fact::Transform(x), Fact::Transform(y)) => {
            let turned = x.linear.iter().flatten().zip(y.linear.iter().flatten()).all(|(x, y)| (x - y).abs() < 1e-9);
            turned && x.origin.iter().zip(y.origin).all(|(x, y)| (x - y).abs() < 1e-9)
        }
        _ => a == b,
    }
}
const AT_ORIGIN: Placement = Placement { position: [0.0; 3], rotation: [0.0; 3], scale: [1.0; 3] };

/// A tree of groups inside groups is put into one more: moved, turned, mirrored, made larger. Then nothing in it stands
/// otherwise to anything else in it.
#[test]
fn a_whole_group_can_be_moved_turned_mirrored_and_made_larger() {
    let mut r = Rng(7);
    let mut apart = 0;
    for round in 0..300 {
        let names: Vec<String> = (0..12).map(|i| format!("o{i:02}")).collect();
        let turn = |r: &mut Rng| [0; 3].map(|_| r.within(180) as f64);
        let objects = |root: Option<Placement>, r: &mut Rng| -> Vec<Object> {
            let above = if root.is_some() { "root" } else { "" };
            let mut all: Vec<Object> = names
                .iter()
                .enumerate()
                .map(|(i, name)| {
                    let parent = if i < 2 { above } else { &names[r.below(i as i64) as usize] };
                    // Groups keep right angles: the same scale on every side, and some are mirrored.
                    let s = [0.5, 1.0, 1.0, 2.0][r.below(4) as usize];
                    let scale = [if r.below(3) == 0 { -s } else { s }, s, s];
                    let place = Placement { position: m(r.point(16)), rotation: turn(r), scale };
                    thing(name, parent, place, Some(m(r.point(8).map(i64::abs))))
                })
                .collect();
            all.extend(root.map(|p| thing("root", "", p, None)));
            all
        };
        let factor = [1.0, 0.25, 3.0][round % 3];
        let mirror = if round % 2 == 0 { -factor } else { factor };
        let root = Placement { position: m(r.point(8000)), rotation: turn(&mut r), scale: [factor, mirror, factor] };
        let seed = r.below(1 << 40) as u64;
        let (one, other) = (
            scene(Space::Parent, objects(None, &mut Rng(seed))),
            scene(Space::Parent, objects(Some(root), &mut Rng(seed))),
        );
        let mut questions = vec![];
        for a in &names {
            for b in &names {
                questions.extend([Query::ClearGap(a, b), Query::CentreDistance(a, b), Query::Relative(a, b)]);
            }
        }
        for ((q, x), y) in questions.iter().zip(facts(&one, &questions)).zip(facts(&other, &questions)) {
            assert!(close(&x, &y, factor), "{q:?}: {x:?} {y:?} under {root:?}");
            apart += usize::from(matches!((q, &x), (Query::ClearGap(..), Fact::Metres(_))));
        }
    }
    assert!(apart > 5_000, "{apart}");
}

/// Move, turn and scale may be in one placement or in three, one inside the other. A scale that differs by axis may be
/// above a quarter turn or below it, with its axes changed over.
#[test]
fn one_placement_is_the_same_as_three_inside_each_other() {
    let mut r = Rng(8);
    for _ in 0..2_000 {
        let size = Some(m(r.point(8).map(|x| x.abs() + 1)));
        let signs = r.below(8);
        let scale = [0, 1, 2].map(|k| (1 + r.below(8)) as f64 / 4.0 * if signs >> k & 1 == 1 { -1.0 } else { 1.0 });
        let whole = Placement { position: m(r.point(80)), rotation: [0; 3].map(|_| r.within(720) as f64 / 2.0), scale };
        let quarter = Placement { rotation: [0.0, 90.0, 0.0], ..AT_ORIGIN };
        let s = scene(
            Space::Parent,
            vec![
                thing("whole", "", whole, size),
                thing("move", "", Placement { position: whole.position, ..AT_ORIGIN }, None),
                thing("turn", "move", Placement { rotation: whole.rotation, ..AT_ORIGIN }, None),
                thing("scale", "turn", Placement { scale, ..AT_ORIGIN }, size),
                thing("above", "", Placement { scale, ..AT_ORIGIN }, None),
                thing("turned", "above", quarter, size),
                thing("below", "", Placement { scale: [scale[2], scale[1], scale[0]], ..quarter }, size),
                thing("wall", "", Placement { position: [30.0, 0.0, 0.0], ..AT_ORIGIN }, Some([1.0; 3])),
            ],
        );
        let pairs = [("whole", "scale"), ("turned", "below")];
        for (a, b) in pairs {
            let ask = |id| facts(&s, &[Query::World(id), Query::Bounds(id), Query::ClearGap(id, "wall")]);
            let (x, y) = (ask(a), ask(b));
            assert!(close(&x[0], &y[0], 1.0) && close(&x[2], &y[2], 1.0), "{a} {b}: {x:?} {y:?}");
            let (Fact::Box(p), Fact::Box(q)) = (&x[1], &y[1]) else { panic!("{x:?}") };
            assert!((0..3).all(|k| (p.min[k] - q.min[k]).abs() < 1e-9 && (p.max[k] - q.max[k]).abs() < 1e-9));
        }
    }
}
