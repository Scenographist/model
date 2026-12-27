//! Shadow rays with the face index of #223 against testing every triangle. Not built here, because both branches are
//! needed: a crate that depends on sceno-simulation, sceno-spatial, sceno-types and serde_json.
//! It reads the scene that `ml/tests/scientific/bench_light.py` wrote.
use sceno_simulation::V3;
use sceno_simulation::light::{Light, illuminance};
use sceno_spatial::FaceIndex;
use sceno_types::{Digest, Limits, Work};
use std::sync::atomic::AtomicBool;
use std::time::Instant;

fn median(run: &dyn Fn() -> Vec<f64>) -> (f64, Vec<f64>) {
    let mut ms = Vec::new();
    let mut out = vec![];
    for _ in 0..9 {
        let start = Instant::now();
        out = run();
        ms.push(start.elapsed().as_secs_f64() * 1e3);
    }
    ms.sort_by(f64::total_cmp);
    (ms[4], out)
}

fn indexed(points: &[V3], normals: &[V3], lights: &[Light], triangles: &[[V3; 3]], threads: usize) -> Vec<f64> {
    let faces = (0..triangles.len() as u32).map(|i| [3 * i, 3 * i + 1, 3 * i + 2]).collect();
    let corners = triangles.iter().flatten().copied().collect();
    let index = FaceIndex::build(corners, faces, Digest::of(b"room"), &Limits::MAX, &mut Work::unbounded()).unwrap();
    let mut lux = vec![0.0; points.len() * lights.len()];
    let part = points.len().div_ceil(threads);
    std::thread::scope(|scope| {
        for (out, (ps, ns)) in lux.chunks_mut(part * lights.len()).zip(points.chunks(part).zip(normals.chunks(part))) {
            let index = &index;
            scope.spawn(move || {
                let mut work = Work::unbounded();
                for (i, (p, n)) in ps.iter().zip(ns).enumerate() {
                    for (k, light) in lights.iter().enumerate() {
                        let to = [0, 1, 2].map(|j| light.at[j] - p[j]);
                        let d = to.iter().map(|x| x * x).sum::<f64>().sqrt();
                        let cosine = (0..3).map(|j| to[j] / d * n[j]).sum::<f64>() / n.iter().map(|x| x * x).sum::<f64>().sqrt();
                        // The same distance is kept from both ends as in `illuminance`.
                        let at = |t: f64| [0, 1, 2].map(|j| p[j] + to[j] / d * t);
                        if cosine > 0.0 && index.free(at(1e-6), at(d - 1e-6), &mut work).unwrap() {
                            out[i * lights.len() + k] = light.intensity * cosine / (d * d);
                        }
                    }
                }
            });
        }
    });
    lux
}

fn main() {
    let scene: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(std::env::args().nth(1).unwrap()).unwrap()).unwrap();
    let get = |k: &str| scene["light"][k].clone();
    let points: Vec<V3> = serde_json::from_value(get("points")).unwrap();
    let normals: Vec<V3> = serde_json::from_value(get("normals")).unwrap();
    let at: Vec<V3> = serde_json::from_value(get("lights")).unwrap();
    let candela: Vec<f64> = serde_json::from_value(get("candela")).unwrap();
    let all: Vec<[V3; 3]> = serde_json::from_value(get("triangles")).unwrap();
    let lights: Vec<Light> = at.into_iter().zip(candela).map(|(at, intensity)| Light { at, intensity }).collect();
    let never = AtomicBool::new(false);
    for n in [20, 200, 2_000] {
        let triangles = &all[..n.min(all.len())];
        let mut row = format!("{{\"rays\":{},\"triangles\":{}", points.len() * lights.len(), triangles.len());
        for threads in [1, 4] {
            let (plain, a) = median(&|| illuminance(&points, &normals, &lights, triangles, threads, &never).unwrap());
            let (index, b) = median(&|| indexed(&points, &normals, &lights, triangles, threads));
            let other = a.iter().zip(&b).filter(|(a, b)| (**a == 0.0) != (**b == 0.0)).count();
            let worst = a.iter().zip(&b).map(|(a, b)| (a - b).abs() / a.max(1e-300)).fold(0.0, f64::max);
            assert!(other == 0 && worst < 1e-12, "{other} rays differ, {worst}");
            row += &format!(",\"everyTriangle{threads}ThreadMs\":{plain:.2},\"index{threads}ThreadWithBuildMs\":{index:.2}");
        }
        println!("{row}}}");
    }
}
