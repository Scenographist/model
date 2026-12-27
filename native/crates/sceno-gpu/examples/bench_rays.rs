//! Times the nearest-box query on the CPU and on a device, from call to result, and says which one to use.
//!
//!   cargo run --locked --release --example bench_rays -- <software|hardware|nvidia|apple> [index.json]
//!
//! `index.json` has the times of the box index of #223, which is the best CPU version: `{"<rays>x<boxes>": ms}`, written
//! by `evidence/compare_index.rs`. Without it no device is chosen.
//!
//! Build with RUSTFLAGS="-C target-cpu=native", so that the CPU version uses the vectors of this CPU.
use sceno_gpu::rays::{Aabb, Ray, nearest_cpu, nearest_device};
use sceno_gpu::select::{Choice, Measured, REQUIRED_GAIN, choose};
use sceno_gpu::{Cancel, Engine, Want};
use serde_json::json;
use std::time::{Duration, Instant};

const REPEATS: usize = 7;

fn scene(rays: usize, boxes: usize) -> (Vec<Ray>, Vec<Aabb>) {
    let mut s = 11u64;
    let mut unit = || {
        s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (s >> 33) as f64 / (1u64 << 31) as f64
    };
    let boxes = (0..boxes)
        .map(|_| {
            let c = [unit() * 40.0, unit() * 6.0, unit() * 40.0];
            let h = [unit(), unit(), unit()].map(|v| v * 0.5 + 0.05);
            Aabb { min: [0, 1, 2].map(|k| c[k] - h[k]), max: [0, 1, 2].map(|k| c[k] + h[k]) }
        })
        .collect();
    let rays = (0..rays)
        .map(|_| Ray {
            origin: [unit() * 40.0, unit() * 6.0, unit() * 40.0],
            direction: [unit() - 0.5, unit() - 0.5, unit() - 0.5],
            t_max: f64::INFINITY,
        })
        .collect();
    (rays, boxes)
}
/// Median and slowest, in milliseconds.
fn spread(mut v: Vec<f64>) -> (f64, f64) {
    v.sort_by(f64::total_cmp);
    (v[v.len() / 2], v[v.len() - 1])
}
fn ms(d: Duration) -> f64 {
    d.as_secs_f64() * 1e3
}
fn round(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

fn main() {
    let want = match std::env::args().nth(1).as_deref() {
        Some("software") => Want::Software,
        Some("hardware") => Want::Hardware,
        Some("nvidia") => Want::Nvidia,
        Some("apple") => Want::Apple,
        _ => panic!("say software, hardware, nvidia or apple"),
    };
    let engine = match Engine::open(want) {
        Ok(e) => e,
        Err(e) => {
            eprintln!("refused {e}");
            std::process::exit(3)
        }
    };
    let (cancel, threads) = (Cancel::default(), std::thread::available_parallelism().map_or(1, |n| n.get()));
    let index: serde_json::Value = std::env::args()
        .nth(2)
        .map_or(json!({}), |p| serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap());
    let mut rows = Vec::new();
    for (r, b) in
        [(100, 200), (1_000, 200), (10_000, 200), (1_000, 2_000), (10_000, 2_000), (100_000, 2_000), (10_000, 20_000)]
    {
        let (rays, boxes) = scene(r, b);
        let time_cpu = |threads| {
            let v: Vec<(f64, Vec<_>)> = (0..REPEATS)
                .map(|_| {
                    let t = Instant::now();
                    let a = nearest_cpu(&rays, &boxes, threads, &cancel).unwrap();
                    (ms(t.elapsed()), a)
                })
                .collect();
            let answer = v[0].1.clone();
            (spread(v.into_iter().map(|x| x.0).collect()), answer)
        };
        let (one, reference) = time_cpu(1);
        let (all, _) = time_cpu(threads);
        let runs: Vec<_> = (0..REPEATS + 1)
            .map(|_| nearest_device(&engine, &rays, &boxes, Duration::from_secs(60), &cancel).unwrap())
            .collect();
        let correct = runs.iter().all(|(a, _)| *a == reference);
        let part =
            |f: fn(&sceno_gpu::rays::Report) -> Duration| spread(runs[1..].iter().map(|(_, r)| ms(f(r))).collect()).0;
        let total = spread(runs[1..].iter().map(|(_, r)| ms(r.total)).collect());
        let workload = format!("nearest box, {r} rays, {b} boxes");
        let indexed = index[format!("{r}x{b}")].as_f64();
        let best_cpu = one.0.min(all.0).min(indexed.unwrap_or(f64::INFINITY));
        let device = Measured {
            name: engine.info.name.clone(),
            class: engine.class,
            workload: workload.clone(),
            end_to_end_ms: total.0,
            correct,
        };
        let choice = match choose(
            &workload,
            &[
                ("every pair, one thread", Some(one.0)),
                ("every pair, all threads", Some(all.0)),
                ("the index", indexed),
            ],
            &[device],
        ) {
            Choice::Cpu { reason } => json!({ "use": "cpu", "reason": reason }),
            Choice::Device { name, gain } => json!({ "use": name, "gain": round(gain) }),
        };
        rows.push(json!({ "rays": r, "boxes": b, "cpuOneThreadMs": round(one.0), "cpuAllThreadsMs": round(all.0), "cpuAllThreadsSlowestMs": round(all.1), "indexOneThreadMs": indexed.map(round),
            "deviceMs": round(total.0), "deviceSlowestMs": round(total.1), "firstRunMs": round(ms(runs[0].1.total)),
            "stages": { "checkMs": round(part(|r| r.check)), "packMs": round(part(|r| r.pack)), "prepareMs": round(part(|r| r.device.prepare)), "uploadMs": round(part(|r| r.device.upload)),
                "dispatchMs": round(part(|r| r.device.dispatch)), "computeMs": round(part(|r| r.device.compute)), "readbackMs": round(part(|r| r.device.readback)), "validateMs": round(part(|r| r.validate)), "correctMs": round(part(|r| r.correct)) },
            "undecided": runs[0].1.undecided, "equalToReference": correct, "deviceTimesFasterThanCpu": round(best_cpu / total.0), "choice": choice }));
    }
    println!("{}", serde_json::to_string_pretty(&json!({
        "schema": "sceno.model.gpu-benchmark/v2", "workload": "nearest box per ray", "repeats": REPEATS, "statistic": "median", "requiredGain": REQUIRED_GAIN,
        "device": { "name": engine.info.name, "driver": engine.info.driver, "driverInfo": engine.info.driver_info, "kind": engine.kind.name(), "class": engine.class.name() },
        "cpuThreads": threads, "cpuVectors": if cfg!(target_feature = "avx512f") { "avx512" } else if cfg!(target_feature = "avx2") { "avx2" } else { "baseline" }, "rows": rows })).unwrap());
}
