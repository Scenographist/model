//! Compares the ray kernel with the box index of #223. Not built here, because both branches are needed:
//! a crate that depends on sceno-gpu, sceno-spatial, sceno-geometry and sceno-types, with thin LTO and one codegen unit.
use sceno_geometry::{Aabb as B, Sweep};
use sceno_gpu::rays::{Aabb, Hit, Ray, nearest_cpu, nearest_device};
use sceno_gpu::{Cancel, Engine, Want};
use sceno_spatial::*;
use sceno_types::*;
use std::time::{Duration, Instant};

struct R(u64);
impl R {
    fn u(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 33) as f64 / (1u64 << 31) as f64
    }
    fn w(&mut self, n: f64) -> f64 {
        (self.u() * n).floor()
    }
}
fn stamp() -> Stamp {
    Stamp {
        key: SceneKey {
            project: "p".into(),
            scene: "s".into(),
            revision: 1,
            digest: Digest::of(b"s"),
        },
        view: Digest::of(b"v"),
    }
}
fn index(rays: &[Ray], boxes: &[Aabb]) -> Vec<Option<Hit>> {
    let b: Vec<B> = boxes.iter().map(|b| B { min: b.min, max: b.max }).collect();
    let n = b.len();
    let ix = BoxIndex::build(b, vec![1; n], stamp(), &Limits::MAX, &mut Work::unbounded()).unwrap();
    let mut out = Vec::with_capacity(rays.len());
    for part in rays.chunks(10_000) {
        let q: Vec<Question> = part
            .iter()
            .map(|r| Question::First {
                by: Sweep::ray(r.origin, r.direction, r.t_max.min(1e12)).unwrap(),
                k: 1,
                filter: Filter::ALL,
            })
            .collect();
        let (found, ends) = ix.ask(&stamp(), &q, &Limits::MAX, &mut Work::unbounded()).unwrap();
        let ends: Vec<usize> = ends.iter().map(|e| *e as usize).collect();
        // Either starts (n+1) or ends (n).
        let at = |i: usize| {
            if ends.len() == q.len() + 1 {
                (ends[i], ends[i + 1])
            } else {
                (if i == 0 { 0 } else { ends[i - 1] }, ends[i])
            }
        };
        for i in 0..q.len() {
            let (a, z) = at(i);
            out.push((z > a).then(|| Hit {
                index: found[a].item,
                t: found[a].value,
            }));
        }
    }
    out
}
fn agree(a: &[Option<Hit>], b: &[Option<Hit>], what: &str) {
    let (mut other, mut worst, mut hits) = (0, 0u64, 0);
    for (x, y) in a.iter().zip(b) {
        match (x, y) {
            (Some(x), Some(y)) if x.index == y.index => {
                hits += 1;
                worst = worst.max((x.t + 0.0).to_bits().abs_diff((y.t + 0.0).to_bits()));
            }
            (None, None) => {}
            _ => {
                other += 1;
                if other < 4 {
                    println!("  differ: {x:?} {y:?}");
                }
            }
        }
    }
    println!(
        "{what}: {} rays, {hits} hits, {other} differ in the box, t at most {worst} ulp apart",
        a.len()
    );
}
fn main() {
    let e = Engine::open(Want::Software).unwrap();
    let c = Cancel::default();
    let mut r = R(5);
    // Whole numbers: edges, corners, ties, flat boxes, parallel rays.
    let boxes: Vec<Aabb> = (0..300)
        .map(|_| {
            let l = [r.w(16.), r.w(16.), r.w(16.)];
            Aabb {
                min: l,
                max: l.map(|v| v + r.w(4.)),
            }
        })
        .collect();
    let rays: Vec<Ray> = (0..30_000)
        .map(|i| {
            let d = [r.w(7.) - 3., r.w(7.) - 3., r.w(7.) - 3.];
            Ray {
                origin: [r.w(24.) - 4., r.w(24.) - 4., r.w(24.) - 4.],
                direction: if d == [0.; 3] { [1., 0., 0.] } else { d },
                t_max: if i % 2 == 0 { f64::INFINITY } else { r.w(6.) },
            }
        })
        .collect();
    let d = nearest_device(&e, &rays, &boxes, Duration::from_secs(60), &c).unwrap().0;
    agree(&d, &index(&rays, &boxes), "whole numbers, device and index");
    let mut times = Vec::new();
    for (nr, nb) in [(100, 200), (1_000, 200), (10_000, 200), (1_000, 2_000), (10_000, 2_000), (100_000, 2_000), (10_000, 20_000)] {
        let mut r = R(11);
        let boxes: Vec<Aabb> = (0..nb)
            .map(|_| {
                let p = [r.u() * 40., r.u() * 6., r.u() * 40.];
                let h = [r.u(), r.u(), r.u()].map(|v| v * 0.5 + 0.05);
                Aabb {
                    min: [0, 1, 2].map(|k| p[k] - h[k]),
                    max: [0, 1, 2].map(|k| p[k] + h[k]),
                }
            })
            .collect();
        let rays: Vec<Ray> = (0..nr)
            .map(|_| Ray {
                origin: [r.u() * 40., r.u() * 6., r.u() * 40.],
                direction: [r.u() - 0.5, r.u() - 0.5, r.u() - 0.5],
                t_max: f64::INFINITY,
            })
            .collect();
        let time = |f: &dyn Fn() -> Vec<Option<Hit>>| {
            let a = f();
            let mut t: Vec<f64> = (0..7)
                .map(|_| {
                    let s = Instant::now();
                    f();
                    s.elapsed().as_secs_f64() * 1e3
                })
                .collect();
            t.sort_by(f64::total_cmp);
            (t[3], a)
        };
        let (ti, ai) = time(&|| index(&rays, &boxes));
        let (t4, a4) = time(&|| nearest_cpu(&rays, &boxes, 4, &c).unwrap());
        let (td, ad) = time(&|| nearest_device(&e, &rays, &boxes, Duration::from_secs(60), &c).unwrap().0);
        assert_eq!(a4, ad);
        agree(&ad, &ai, "room, device and index");
        println!(
            "{{\"rays\":{nr},\"boxes\":{nb},\"indexOneThreadWithBuildMs\":{ti:.2},\"everyPairFourThreadsMs\":{t4:.2},\"softwareDeviceMs\":{td:.2}}}"
        );
        times.push(format!("\"{nr}x{nb}\":{ti:.3}"));
    }
    // For `examples/bench_rays.rs`.
    std::fs::write(std::env::args().nth(1).unwrap(), format!("{{{}}}", times.join(","))).unwrap();
}
