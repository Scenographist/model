//! `sceno-job <light|rays> <cpu|software|hardware> <threads> <input> <output>`
//! `sceno-job kind` prints `cpu` or `gpu`: what this program was built with.
//!
//! Reads one file, writes one file, and prints one line of JSON about the device. It opens nothing else and has no
//! network code. The same input gives the same bytes, so a second attempt at a job has the same digest.
//!
//! Exit code 0: the output is complete. 2: refused, with a code on standard error. In every other case there is no output.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::process::ExitCode;
use std::sync::atomic::AtomicBool;

use sceno_simulation::light::{Light, illuminance};
use serde_json::{Value, json};

const MOST_BYTES: u64 = 64 << 20;
/// Numbers in one answer, about 80 MB as text.
const MOST_ANSWERS: usize = 1 << 22;
const MOST_THREADS: usize = 256;

struct Refused(&'static str, String);
fn bad(what: impl Into<String>) -> Refused {
    Refused("BAD_INPUT", what.into())
}

/// Named lists of rows of numbers. `null` stands for "no end".
struct Input(BTreeMap<String, Vec<Vec<Option<f64>>>>);

impl Input {
    fn read(path: &Path, names: &[&str]) -> Result<Self, Refused> {
        let size = fs::metadata(path).map_err(|e| bad(e.to_string()))?.len();
        if size > MOST_BYTES {
            return Err(Refused("OVER_LIMIT", format!("{size} bytes, and at most {MOST_BYTES} are read")));
        }
        let bytes = fs::read(path).map_err(|e| bad(e.to_string()))?;
        let map: BTreeMap<String, Vec<Vec<Option<f64>>>> =
            serde_json::from_slice(&bytes).map_err(|e| bad(e.to_string()))?;
        if map.len() != names.len() || !names.iter().all(|n| map.contains_key(*n)) {
            return Err(bad(format!("the input holds exactly: {}", names.join(", "))));
        }
        Ok(Self(map))
    }

    fn rows<const N: usize>(&self, name: &str) -> Result<Vec<[f64; N]>, Refused> {
        let wrong = || bad(format!("every row of {name} is {N} numbers"));
        let list = self.0.get(name).ok_or_else(wrong)?;
        list.iter()
            .map(|row| {
                row.iter().copied().collect::<Option<Vec<f64>>>().and_then(|r| r.try_into().ok()).ok_or_else(wrong)
            })
            .collect()
    }
}

struct Done {
    output: Value,
    items: usize,
    device: Value,
}

fn light(input: &Path, device: &str, threads: usize) -> Result<Done, Refused> {
    if device != "cpu" {
        return Err(Refused("UNSUPPORTED", "light is worked out on the CPU only".into()));
    }
    let input = Input::read(input, &["points", "normals", "lights", "triangles"])?;
    let lights: Vec<Light> =
        input.rows::<4>("lights")?.into_iter().map(|[x, y, z, intensity]| Light { at: [x, y, z], intensity }).collect();
    let triangles: Vec<[[f64; 3]; 3]> = input
        .rows::<9>("triangles")?
        .into_iter()
        .map(|[a, b, c, d, e, f, g, h, i]| [[a, b, c], [d, e, f], [g, h, i]])
        .collect();
    let points = input.rows("points")?;
    if points.len().checked_mul(lights.len()).is_none_or(|n| n > MOST_ANSWERS) {
        return Err(Refused("OVER_LIMIT", format!("points times lights is at most {MOST_ANSWERS}")));
    }
    let lux = illuminance(&points, &input.rows("normals")?, &lights, &triangles, threads, &AtomicBool::new(false))
        .map_err(|e| bad(format!("{e:?}")))?;
    // JSON has no infinity. It would be written as null, which looks like an answer.
    if !lux.iter().all(|x| x.is_finite()) {
        return Err(Refused("NOT_FINITE", "a light level is too large for a number".into()));
    }
    // One row per point, with a number for each light.
    let rows: Vec<&[f64]> =
        if lights.is_empty() { vec![&[]; points.len()] } else { lux.chunks(lights.len()).collect() };
    Ok(Done {
        items: rows.len(),
        output: json!({ "lux": rows }),
        device: json!({ "class": "cpu", "name": "cpu", "driver": null }),
    })
}

#[cfg(feature = "gpu")]
fn rays(input: &Path, device: &str, threads: usize) -> Result<Done, Refused> {
    use sceno_gpu::rays::{Aabb, Ray, nearest_cpu, nearest_device};
    use sceno_gpu::{Cancel, Engine, Want};

    /// Longer than any job here needs. The agent's own limit ends the process.
    const DEADLINE: std::time::Duration = std::time::Duration::from_secs(600);
    let refused = |e: sceno_gpu::Refusal| Refused(e.code(), format!("{e:?}"));
    let read = Input::read(input, &["rays", "boxes"])?;
    let boxes: Vec<Aabb> = read
        .rows::<6>("boxes")?
        .into_iter()
        .map(|[a, b, c, d, e, f]| Aabb { min: [a, b, c], max: [d, e, f] })
        .collect();
    let mut rays = Vec::new();
    for row in &read.0["rays"] {
        let [Some(a), Some(b), Some(c), Some(d), Some(e), Some(f), end] = row[..] else {
            return Err(bad("every row of rays is an origin, a direction and an end, which may be null"));
        };
        rays.push(Ray { origin: [a, b, c], direction: [d, e, f], t_max: end.unwrap_or(f64::INFINITY) });
    }
    let (hits, device) = match device {
        "cpu" => (
            nearest_cpu(&rays, &boxes, threads, &Cancel::default()).map_err(refused)?,
            json!({ "class": "cpu", "name": "cpu", "driver": null }),
        ),
        _ => {
            let (want, class) =
                if device == "hardware" { (Want::Hardware, "gpu") } else { (Want::Software, "gpu-simulated") };
            let engine = Engine::open(want).map_err(refused)?;
            let (hits, _) = nearest_device(&engine, &rays, &boxes, DEADLINE, &Cancel::default()).map_err(refused)?;
            let driver = format!("{} {}", engine.info.driver, engine.info.driver_info);
            (hits, json!({ "class": class, "name": engine.info.name, "driver": driver.trim() }))
        }
    };
    if !hits.iter().flatten().all(|h| h.t.is_finite()) {
        return Err(Refused("NOT_FINITE", "a hit is too far along its ray for a number".into()));
    }
    Ok(Done {
        items: hits.len(),
        output: json!({ "hits": hits.iter().map(|h| h.map(|h| (h.index, h.t))).collect::<Vec<_>>() }),
        device,
    })
}
#[cfg(not(feature = "gpu"))]
fn rays(_: &Path, _: &str, _: usize) -> Result<Done, Refused> {
    Err(Refused("UNSUPPORTED", "this build has no ray and box pass".into()))
}

fn run(args: &[String]) -> Result<Value, Refused> {
    let [work, device, threads, input, output] = args else {
        return Err(bad("usage: sceno-job <light|rays> <cpu|software|hardware> <threads> <input> <output>"));
    };
    if !["cpu", "software", "hardware"].contains(&device.as_str()) {
        return Err(bad("the device is cpu, software or hardware"));
    }
    let threads = threads
        .parse()
        .ok()
        .filter(|n| (1..=MOST_THREADS).contains(n))
        .ok_or_else(|| bad("threads is a number from 1 to 256"))?;
    let done = match work.as_str() {
        "light" => light(Path::new(input), device, threads)?,
        "rays" => rays(Path::new(input), device, threads)?,
        _ => return Err(bad("the work is light or rays")),
    };
    // Under another name until it is whole, so that a stopped process leaves nothing that looks finished.
    let part = format!("{output}.part");
    let write = || {
        fs::write(&part, serde_json::to_vec(&done.output)?)?;
        fs::rename(&part, output)
    };
    write().map_err(|e: std::io::Error| Refused("NOT_WRITTEN", e.to_string()))?;
    Ok(json!({ "items": done.items, "device": done.device }))
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args == ["kind"] {
        println!("{}", if cfg!(feature = "gpu") { "gpu" } else { "cpu" });
        return ExitCode::SUCCESS;
    }
    match run(&args) {
        Ok(report) => {
            println!("{report}");
            ExitCode::SUCCESS
        }
        Err(Refused(code, why)) => {
            eprintln!("refused {code}: {why}");
            ExitCode::from(2)
        }
    }
}
