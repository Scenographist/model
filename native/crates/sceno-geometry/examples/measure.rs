//! Time and memory of the kernel on one torus. One process for each measurement, so that the peak belongs to it alone.
//! `cargo run --release --locked --example measure -- <around> <across> <topology|volume|solid> [repeats]`
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_geometry::{Mesh, Solid, signed_volume, topology};
use sceno_types::{Limits, P3, Tri, Work};
use std::f64::consts::TAU;
use std::hint::black_box;
use std::time::Instant;

/// The same surface as `torus` in `scripts/native-benchmark.ts`.
fn torus(n: u32, m: u32) -> (Vec<P3>, Vec<Tri>) {
    let (mut v, mut t) = (vec![], vec![]);
    for i in 0..n {
        for j in 0..m {
            let (a, b) = (TAU * f64::from(i) / f64::from(n), TAU * f64::from(j) / f64::from(m));
            let r = 3.0 + b.cos();
            v.push([r * a.cos(), b.sin(), -r * a.sin()]);
            let (p, q) = (i * m + j, (i + 1) % n * m + j);
            let (r, s) = ((i + 1) % n * m + (j + 1) % m, i * m + (j + 1) % m);
            t.extend([[p, q, r], [p, r, s]]);
        }
    }
    (v, t)
}
fn peak_kb() -> u64 {
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    status.lines().find_map(|l| l.strip_prefix("VmHWM:")?.trim().strip_suffix(" kB")?.trim().parse().ok()).unwrap_or(0)
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let (n, m, what) = (a[0].parse().unwrap(), a[1].parse().unwrap(), a[2].as_str());
    let repeats = a.get(3).map_or(5, |x| x.parse().unwrap());
    let (v, t) = torus(n, m);
    let before = peak_kb();
    let mut ms = Vec::new();
    let mut result = String::new();
    for _ in 0..repeats {
        let start = Instant::now();
        let mesh = Mesh::new(black_box(&v), black_box(&t), &Limits::MAX).unwrap();
        let work = &mut Work::unbounded();
        result = match what {
            "topology" => {
                let t = topology(&mesh, work).unwrap();
                format!("\"watertight\":{},\"genus\":{}", t.watertight, t.genus.unwrap())
            }
            "volume" => format!("\"volume\":{}", signed_volume(&mesh, work).unwrap().value),
            "solid" => format!("\"volume\":{}", Solid::check(mesh, work).unwrap().unwrap().volume().value),
            other => panic!("there is no measurement called {other}"),
        };
        ms.push(start.elapsed().as_secs_f64() * 1e3);
    }
    ms.sort_by(f64::total_cmp);
    println!(
        "{{\"faces\":{},\"what\":\"{what}\",\"repeats\":{repeats},\"p50\":{:.3},\"p95\":{:.3},\"max\":{:.3},\"facesPerSecond\":{:.0},\"meshMb\":{:.1},\"peakMb\":{:.1},{result}}}",
        t.len(),
        ms[ms.len() / 2],
        ms[(ms.len() * 95 / 100).min(ms.len() - 1)],
        ms[ms.len() - 1],
        t.len() as f64 / ms[ms.len() / 2] * 1e3,
        before as f64 / 1024.0,
        peak_kb() as f64 / 1024.0
    );
}
