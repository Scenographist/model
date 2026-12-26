//! Time from call to result of the light calculation, for the scene that
//! `ml/tests/scientific/bench_light.py` wrote. Refuses to report if the answer differs.
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use sceno_simulation::V3;
use sceno_simulation::light::{Light, illuminance};
use serde_json::Value;

type Error = Box<dyn std::error::Error>;

fn list(v: &Value) -> Result<Vec<f64>, Error> {
    Ok(serde_json::from_value(v.clone())?)
}

fn main() -> Result<(), Error> {
    let path = std::env::args().nth(1).ok_or("give the scene file")?;
    let scene: Value = serde_json::from_str(&std::fs::read_to_string(path)?)?;
    let s = &scene["light"];
    let points: Vec<V3> = serde_json::from_value(s["points"].clone())?;
    let normals: Vec<V3> = serde_json::from_value(s["normals"].clone())?;
    let at: Vec<V3> = serde_json::from_value(s["lights"].clone())?;
    let triangles: Vec<[V3; 3]> = serde_json::from_value(s["triangles"].clone())?;
    let want: Vec<Vec<f64>> = serde_json::from_value(s["lux"].clone())?;
    let lights: Vec<Light> =
        at.into_iter().zip(list(&s["candela"])?).map(|(at, intensity)| Light { at, intensity }).collect();

    let never = AtomicBool::new(false);
    let (mut medians, mut worst) = ([0.0; 2], 0.0_f64);
    for (median, threads) in medians.iter_mut().zip([1, 4]) {
        let mut ms = Vec::new();
        for _ in 0..9 {
            let start = Instant::now();
            let got =
                illuminance(&points, &normals, &lights, &triangles, threads, &never).map_err(|e| format!("{e:?}"))?;
            ms.push(start.elapsed().as_secs_f64() * 1e3);
            for (g, w) in got.iter().zip(want.iter().flatten()) {
                if (*g == 0.0) != (*w == 0.0) {
                    return Err("lit in one and dark in the other".into());
                }
                worst = worst.max((g - w).abs() / w.max(f64::MIN_POSITIVE));
            }
        }
        ms.sort_by(f64::total_cmp);
        *median = ms[4];
    }
    println!(
        "{{\"points\":{},\"lights\":{},\"triangles\":{},\"oneThreadMs\":{:.2},\"fourThreadsMs\":{:.2},\"largestRelativeDifference\":{worst:e}}}",
        points.len(),
        lights.len(),
        triangles.len(),
        medians[0],
        medians[1]
    );
    if worst > 1e-12 { Err("differs from the reference".into()) } else { Ok(()) }
}
