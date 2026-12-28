//! Time from call to result. Takes the signals that `ml/tests/scientific/bench_audio.py` wrote.
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use sceno_temporal::clock::{Rate, Rounding, to_ticks};
use sceno_temporal::signal::{Search, offset_by};

fn median(mut run: impl FnMut() -> Result<(), String>) -> Result<f64, String> {
    let mut ms = Vec::new();
    for _ in 0..7 {
        let start = Instant::now();
        run()?;
        ms.push(start.elapsed().as_secs_f64() * 1e3);
    }
    ms.sort_by(f64::total_cmp);
    Ok(ms[3])
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let frames: Vec<u64> = (0..1_000_000).collect();
    for (num, den) in [(30_000, 1001), (11, 3)] {
        let rate = Rate::new(num, den).map_err(|e| format!("{e:?}"))?;
        let ms = median(|| to_ticks(&frames, rate, Rounding::Nearest).map(drop).map_err(|e| format!("{e:?}")))?;
        println!("{{\"frames\":1000000,\"rate\":\"{num}/{den}\",\"ms\":{ms:.2}}}");
    }
    let path = std::env::args().nth(1).ok_or("give the file with the signals")?;
    let samples: Vec<f32> = std::fs::read(path)?.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
    let (a, b) = samples.split_at(samples.len() / 2);
    let never = AtomicBool::new(false);
    // Lengths and reaches around the point where the transform starts to pay, and the full signals.
    for (n, reach) in [
        (4_800, 48),
        (48_000, 4),
        (48_000, 48),
        (48_000, 480),
        (480_000, 48),
        (480_000, 480),
        (a.len(), 48),
        (a.len(), 2400),
    ] {
        for threads in [1, 4] {
            let run = |search| {
                let mut found = 0;
                let ms = median(|| {
                    found = offset_by(search, &a[..n], &b[..n], reach, threads, &never)
                        .map_err(|e| format!("{e:?}"))?
                        .samples;
                    Ok(())
                })?;
                Ok::<_, String>((found, ms))
            };
            let ((one, each), (other, fourier)) = (run(Search::Each)?, run(Search::Fourier)?);
            assert_eq!(one, other);
            let picked = Search::for_size(n, reach, threads);
            println!(
                "{{\"samples\":{n},\"reach\":{reach},\"threads\":{threads},\"found\":{one},\"eachMs\":{each:.2},\"fourierMs\":{fourier:.2},\"picked\":\"{picked:?}\"}}"
            );
        }
    }
    Ok(())
}
