//! Time and peak memory of reading one GLB, without the process boundary: measure_glb <file> <0|1|2>
#![allow(clippy::unwrap_used, clippy::expect_used)]
use sceno_interop::glb::{Look, read};
use sceno_types::{Limits, Work};

fn peak_mb() -> f64 {
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let line = status.lines().find(|l| l.starts_with("VmHWM")).unwrap_or_default().to_owned();
    line.split_whitespace().nth(1).and_then(|x| x.parse::<f64>().ok()).unwrap_or(f64::NAN) / 1024.0
}
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let file = std::fs::read(&args[1]).expect("a file");
    let look = [Look::Nothing, Look::Topology, Look::Solid][args[2].parse::<usize>().expect("0, 1 or 2")];
    let before = peak_mb();
    let mut ms: Vec<f64> = (0..5)
        .map(|_| {
            let t = std::time::Instant::now();
            let g = read(&file, look, &Limits::MAX, &mut Work::unbounded()).expect("a file that can be read");
            std::hint::black_box(g);
            t.elapsed().as_secs_f64() * 1e3
        })
        .collect();
    ms.sort_by(f64::total_cmp);
    println!("p50 {:.1} ms, p95 {:.1} ms, peak +{:.0} MB", ms[2], ms[4], peak_mb() - before);
}
