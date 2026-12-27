//! Time and memory of the box index. One process for each size, so that the peak belongs to it alone.
//! `cargo run --release --locked --example measure_spatial -- <boxes>`
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_geometry::{Aabb, Sweep};
use sceno_spatial::*;
use sceno_types::*;
use std::time::Instant;

fn main() {
    let n: usize = std::env::args().nth(1).and_then(|s| s.parse().ok()).unwrap_or(100_000);
    // The same numbers as in scripts/native-boxes-benchmark.ts.
    let mut seed = 1u64;
    let mut random = || {
        seed = (seed * 48_271) % 2_147_483_647;
        seed as f64 / 2_147_483_647.0
    };
    let side = (n as f64).cbrt() * 2.0;
    let mut point = || [random() * side, random() * side, random() * side];
    let small = |a: P3| Aabb { min: a, max: a.map(|x| x + 1.0) };
    let boxes: Vec<Aabb> = (0..n).map(|_| small(point())).collect();
    let asked: Vec<(P3, P3)> = (0..5000).map(|_| (point(), point())).collect();
    let key = SceneKey { project: "p".into(), scene: "s".into(), revision: 1, digest: Digest::of(b"s") };
    let stamp = Stamp { key, view: Digest::of(b"v") };
    let show = |what: &str, mut t: Vec<f64>, unit: &str| {
        t.sort_by(f64::total_cmp);
        println!("{what:22} p50 {:10.2} {unit}  p95 {:10.2} {unit}", t[t.len() / 2], t[t.len() * 95 / 100]);
    };
    let runs = if n > 300_000 { 5 } else { 15 };
    let free = || Work::unbounded();
    let (mut built, mut refits) = (vec![], vec![]);
    let moved: Vec<Aabb> = boxes.iter().map(|b| small([b.min[0] + 0.1, b.min[1], b.min[2] - 0.1])).collect();
    let mut index = None;
    for _ in 0..runs {
        let own = boxes.clone();
        let t = Instant::now();
        let x = BoxIndex::build(own, vec![1; n], stamp.clone(), &Limits::MAX, &mut free()).unwrap();
        built.push(t.elapsed().as_secs_f64() * 1e3);
        let own = moved.clone();
        let t = Instant::now();
        let (x, again) = x.refit(own, stamp.clone(), &mut free()).unwrap();
        refits.push(t.elapsed().as_secs_f64() * 1e3);
        assert!(!again);
        index = Some(x);
    }
    let index = index.unwrap();
    println!("{n} boxes in a cube of {side:.0} m, {runs} runs, {} questions of each kind", asked.len());
    show("build", built, "ms");
    show("refit", refits, "ms");
    let filter = Filter::ALL;
    type Make = fn(&(P3, P3), Filter) -> Question;
    let kinds: [(&str, Make); 5] = [
        ("overlap of 2 m", |p, filter| Question::Overlap {
            with: Aabb { min: p.0, max: p.0.map(|x| x + 2.0) },
            filter,
        }),
        ("nearest", |p, filter| Question::Nearest {
            to: Aabb { min: p.0, max: p.0 },
            k: 1,
            far: f64::INFINITY,
            filter,
        }),
        ("ten nearest", |p, filter| Question::Nearest {
            to: Aabb { min: p.0, max: p.0 },
            k: 10,
            far: f64::INFINITY,
            filter,
        }),
        ("first on a segment", |p, filter| Question::along(p.0, p.1, 1, filter).unwrap()),
        ("first for a moving box", |p, filter| Question::First {
            by: Sweep::new(Aabb { min: p.0, max: p.0.map(|x| x + 0.5) }, [0, 1, 2].map(|k| p.1[k] - p.0[k]), 1.0)
                .unwrap(),
            k: 1,
            filter,
        }),
    ];
    let mut found = 0;
    for (what, make) in kinds {
        let mut t = vec![];
        for p in &asked {
            let q = make(p, filter);
            let start = Instant::now();
            let (f, _) = index.ask(&stamp, &[q], &Limits::MAX, &mut free()).unwrap();
            t.push(start.elapsed().as_secs_f64() * 1e6);
            found += f.len();
        }
        show(what, t, "µs");
    }
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    println!("{found} found; {}", status.lines().find(|l| l.starts_with("VmHWM")).unwrap_or(""));
}
