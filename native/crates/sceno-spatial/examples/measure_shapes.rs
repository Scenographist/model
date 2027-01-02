//! The box index over scenes that suit it and scenes that do not, next to a plain loop over every box.
//! `cargo run --release --locked --example measure_shapes -- <boxes> <shape> [questions]` prints one line of JSON.
//! The first 100 answers of each kind are compared with the loop, which knows nothing of the tree.
//! With 0 questions only the build runs, so `valgrind` can count allocations of the build and of the questions apart.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_geometry::Aabb;
use sceno_spatial::*;
use sceno_types::*;
use std::time::Instant;

struct Random(u64);
impl Random {
    fn next(&mut self) -> f64 {
        self.0 = (self.0 * 48_271) % 2_147_483_647;
        self.0 as f64 / 2_147_483_647.0
    }
    fn point(&mut self, side: f64) -> P3 {
        [self.next() * side, self.next() * side, self.next() * side]
    }
}
/// The boxes, and the length of the room.
fn boxes(shape: &str, n: usize, r: &mut Random) -> (Vec<Aabb>, f64) {
    let side = (n as f64).cbrt() * 2.0;
    let at = |a: P3, size: P3| Aabb { min: a, max: [0, 1, 2].map(|k| a[k] + size[k]) };
    let all = match shape {
        // 1 m each, anywhere.
        "even" => (0..n).map(|_| at(r.point(side), [1.0; 3])).collect(),
        // 20 heaps, each in a fortieth of the room.
        "heaps" => {
            let heaps: Vec<P3> = (0..20).map(|_| r.point(side)).collect();
            let near = side / 40.0;
            (0..n)
                .map(|i| {
                    let p = r.point(near);
                    at([0, 1, 2].map(|k| heaps[i % 20][k] + p[k]), [0.1; 3])
                })
                .collect()
        }
        // Rails and pipes: as long as half of the room and 5 cm thick.
        "rails" => (0..n)
            .map(|i| {
                let mut size = [0.05; 3];
                size[i % 3] = side / 2.0;
                at(r.point(side), size)
            })
            .collect(),
        // Everything stands on one floor.
        "floor" => {
            let wide = (n as f64).sqrt() * 2.0;
            let all = (0..n).map(|_| at([r.next() * wide, 0.0, r.next() * wide], [1.0, 1.0 + r.next(), 1.0])).collect();
            return (all, wide);
        }
        // From 1 cm to an eighth of the room.
        "mixed" => (0..n)
            .map(|_| {
                let size = 0.01 * (side * 12.5).powf(r.next());
                at(r.point(side), [size; 3])
            })
            .collect(),
        // One place for all: stresses tie handling.
        "same" => vec![at([side / 2.0; 3], [1.0; 3]); n],
        _ => panic!("even, heaps, rails, floor, mixed or same"),
    };
    (all, side)
}
fn overlaps(all: &[Aabb], b: &Aabb) -> Vec<u32> {
    let meets = |x: &Aabb| (0..3).all(|k| x.min[k] <= b.max[k] && b.min[k] <= x.max[k]);
    all.iter().zip(0..).filter(|(x, _)| meets(x)).map(|(_, i)| i).collect()
}
fn nearest(all: &[Aabb], p: &P3) -> f64 {
    let far = |x: &Aabb| (0..3).map(|k| (x.min[k] - p[k]).max(p[k] - x.max[k]).max(0.0).powi(2)).sum::<f64>();
    all.iter().map(far).fold(f64::INFINITY, f64::min).sqrt()
}
/// The first time on the way from `p` to `q`, by slabs.
fn first(all: &[Aabb], p: &P3, q: &P3) -> f64 {
    let hit = |x: &Aabb| {
        let (mut from, mut to) = (0.0f64, 1.0f64);
        for k in 0..3 {
            let v = q[k] - p[k];
            let (a, b) = ((x.min[k] - p[k]) / v, (x.max[k] - p[k]) / v);
            from = from.max(a.min(b));
            to = to.min(a.max(b));
        }
        if from <= to { from } else { f64::INFINITY }
    };
    all.iter().map(hit).fold(f64::INFINITY, f64::min)
}
/// p50, p95.
fn show(mut t: Vec<f64>) -> String {
    t.sort_by(f64::total_cmp);
    format!("[{:.3},{:.3}]", t[t.len() / 2], t[(t.len() * 95 / 100).min(t.len() - 1)])
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (n, shape) = (args[1].parse::<usize>().unwrap(), args[2].as_str());
    let count: usize = args.get(3).map_or(2000, |s| s.parse().unwrap());
    let (all, side) = boxes(shape, n, &mut Random(1));
    let key = SceneKey { project: "p".into(), scene: "s".into(), revision: 1, digest: Digest::of(b"s") };
    let stamp = Stamp { key, view: Digest::of(b"v") };
    let free = || Work::unbounded();
    let build = || BoxIndex::build(all.clone(), vec![1; n], stamp.clone(), &Limits::MAX, &mut free()).unwrap();
    if count == 0 {
        println!("{{\"built\":{}}}", build().ask(&stamp, &[], &Limits::MAX, &mut free()).is_ok());
        return;
    }
    let runs = if n > 300_000 { 3 } else { 11 };
    let mut built = vec![];
    for _ in 0..runs {
        let t = Instant::now();
        std::hint::black_box(build());
        built.push(t.elapsed().as_secs_f64() * 1e3);
    }
    let index = build();
    let mut r = Random(7);
    let mut asked: Vec<(P3, P3)> = (0..count).map(|_| (r.point(side), r.point(side))).collect();
    if shape == "floor" {
        asked.iter_mut().for_each(|(p, q)| (p[1], q[1]) = (0.5, 0.5));
    }
    let mut out = format!("{{\"boxes\":{n},\"shape\":\"{shape}\",\"questions\":{count},\"buildMs\":{}", show(built));
    let filter = Filter::ALL;
    for kind in ["overlap", "nearest", "first"] {
        let (mut tree, mut plain, mut found, mut same) = (vec![], vec![], 0usize, 0);
        for (i, (p, q)) in asked.iter().enumerate() {
            let with = Aabb { min: *p, max: p.map(|x| x + 2.0) };
            let question = match kind {
                "overlap" => Question::Overlap { with, filter },
                "nearest" => Question::Nearest { to: Aabb { min: *p, max: *p }, k: 1, far: f64::INFINITY, filter },
                _ => Question::along(*p, *q, 1, filter).unwrap(),
            };
            let t = Instant::now();
            let (got, _) = index.ask(&stamp, &[question], &Limits::MAX, &mut free()).unwrap();
            tree.push(t.elapsed().as_secs_f64() * 1e6);
            found += got.len();
            if i >= 100 {
                continue;
            }
            let t = Instant::now();
            let close = |a: f64| {
                let b = got.first().map_or(f64::INFINITY, |f| f.value);
                a == b || (a - b).abs() <= 1e-9 * side
            };
            same += usize::from(match kind {
                "overlap" => {
                    let want = overlaps(&all, &with);
                    plain.push(t.elapsed().as_secs_f64() * 1e6);
                    want.iter().eq(got.iter().map(|f| &f.item))
                }
                "nearest" => {
                    let want = nearest(&all, p);
                    plain.push(t.elapsed().as_secs_f64() * 1e6);
                    close(want)
                }
                _ => {
                    let want = first(&all, p, q);
                    plain.push(t.elapsed().as_secs_f64() * 1e6);
                    close(want)
                }
            });
        }
        assert_eq!(same, asked.len().min(100), "{shape}, {kind}: the loop says something else");
        out += &format!(
            ",\"{kind}\":{{\"us\":{},\"loopUs\":{},\"perQuestion\":{:.2}}}",
            show(tree),
            show(plain),
            found as f64 / count as f64
        );
    }
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let peak =
        status.lines().find_map(|l| l.strip_prefix("VmHWM:")).and_then(|l| l.split_whitespace().next()).unwrap_or("0");
    println!("{out},\"sameAsLoop\":true,\"peakKB\":{peak}}}");
}
