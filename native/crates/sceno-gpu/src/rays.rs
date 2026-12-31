//! Which box does each ray meet first? On the CPU in f64, or on a device in f32 with f64 for what f32 cannot decide.
//!
//! Boxes are closed. A direction need not have length 1, and `t` counts in its units. The answer is the smallest `t`
//! from 0 to `t_max`; of equal ones, the box with the lowest index. These are the rules of `sceno-types` (#217).
use crate::{Batch, Cancel, Engine, Job, Refusal, Timing};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Ray {
    pub origin: [f64; 3],
    pub direction: [f64; 3],
    /// May be infinite.
    pub t_max: f64,
}
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Aabb {
    pub min: [f64; 3],
    pub max: [f64; 3],
}
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Hit {
    pub index: u32,
    pub t: f64,
}

pub const MAX_RAYS: usize = 1 << 22;
pub const MAX_BOXES: usize = 1 << 22;
/// Coordinates beyond this are refused. In metres it is more than the distance to the Sun.
pub const MAX_COORDINATE: f64 = (1u64 << 40) as f64;
/// Pairs in one submission. Cancelling and a driver's own time limit work between submissions.
const PAIRS_PER_BATCH: usize = 1 << 26;
const GROUP: usize = 64;
const SHADER: &str = include_str!("../shaders/ray_boxes.wgsl");
const NONE: u32 = u32::MAX;

fn check(rays: &[Ray], boxes: &[Aabb]) -> Result<(), Refusal> {
    if rays.len() > MAX_RAYS || boxes.len() > MAX_BOXES {
        return Err(Refusal::OverLimit(format!(
            "{} rays and {} boxes, and the limits are {MAX_RAYS} and {MAX_BOXES}",
            rays.len(),
            boxes.len()
        )));
    }
    let fits = |v: f64| v.abs() <= MAX_COORDINATE;
    for (i, r) in rays.iter().enumerate() {
        if !r.origin.iter().chain(&r.direction).all(|v| fits(*v))
            || r.direction == [0.0; 3]
            || r.t_max.is_nan()
            || r.t_max < 0.0
        {
            return Err(Refusal::BadInput(format!(
                "ray {i} needs coordinates up to {MAX_COORDINATE:e}, a direction, and a t_max of 0 or more"
            )));
        }
    }
    for (i, b) in boxes.iter().enumerate() {
        if !(0..3).all(|k| fits(b.min[k]) && fits(b.max[k]) && b.min[k] <= b.max[k]) {
            return Err(Refusal::BadInput(format!(
                "box {i} needs coordinates up to {MAX_COORDINATE:e}, and min no greater than max"
            )));
        }
    }
    Ok(())
}

/// One ray against one box, in f64. This is the rule that every other path has to agree with.
pub fn meet(r: &Ray, b: &Aabb) -> Option<f64> {
    let (mut enter, mut exit) = (0.0f64, r.t_max);
    for k in 0..3 {
        if r.direction[k] == 0.0 {
            if r.origin[k] < b.min[k] || r.origin[k] > b.max[k] {
                return None;
            }
            continue;
        }
        let (a, c) = ((b.min[k] - r.origin[k]) / r.direction[k], (b.max[k] - r.origin[k]) / r.direction[k]);
        let (near, far) = if r.direction[k] > 0.0 { (a, c) } else { (c, a) };
        // Compared by hand: `max` may turn 0 into minus 0.
        if near > enter {
            enter = near;
        }
        if far < exit {
            exit = far;
        }
    }
    (enter <= exit).then_some(enter)
}

/// The plain rule, one box after the other. The tests hold the fast versions against it.
pub fn nearest_one(r: &Ray, boxes: &[Aabb]) -> Option<Hit> {
    let mut best: Option<Hit> = None;
    for (i, b) in boxes.iter().enumerate() {
        if let Some(t) = meet(r, b)
            && best.is_none_or(|h| t < h.t)
        {
            best = Some(Hit { index: i as u32, t });
        }
    }
    best
}

/// Boxes by coordinate, so that the compiler can use vectors. Gives the same bits as `nearest_one`.
struct Columns {
    low: [Vec<f64>; 3],
    high: [Vec<f64>; 3],
}
impl Columns {
    fn new(boxes: &[Aabb]) -> Self {
        Self {
            low: [0, 1, 2].map(|k| boxes.iter().map(|b| b.min[k]).collect()),
            high: [0, 1, 2].map(|k| boxes.iter().map(|b| b.max[k]).collect()),
        }
    }
    fn nearest(&self, r: &Ray) -> Option<Hit> {
        const N: usize = 64;
        let count = self.low[0].len();
        let mut best = Hit { index: NONE, t: f64::INFINITY };
        let mut start = 0;
        while start < count {
            let n = N.min(count - start);
            let (mut enter, mut exit) = ([0.0f64; N], [r.t_max; N]);
            for k in 0..3 {
                let (low, high, o, d) =
                    (&self.low[k][start..start + n], &self.high[k][start..start + n], r.origin[k], r.direction[k]);
                if d == 0.0 {
                    for i in 0..n {
                        if o < low[i] || o > high[i] {
                            exit[i] = -1.0;
                        }
                    }
                } else {
                    let (near, far) = if d > 0.0 { (low, high) } else { (high, low) };
                    for i in 0..n {
                        let (a, c) = ((near[i] - o) / d, (far[i] - o) / d);
                        enter[i] = if a > enter[i] { a } else { enter[i] };
                        exit[i] = if c < exit[i] { c } else { exit[i] };
                    }
                }
            }
            for i in 0..n {
                if enter[i] <= exit[i] && (enter[i] < best.t || best.index == NONE) {
                    best = Hit { index: (start + i) as u32, t: enter[i] };
                }
            }
            start += n;
        }
        (best.index != NONE).then_some(best)
    }
}

pub const MAX_THREADS: usize = 256;

/// The CPU version, on up to `threads` threads, and never more than [`MAX_THREADS`].
pub fn nearest_cpu(rays: &[Ray], boxes: &[Aabb], threads: usize, cancel: &Cancel) -> Result<Vec<Option<Hit>>, Refusal> {
    check(rays, boxes)?;
    let columns = Columns::new(boxes);
    let mut out = vec![None; rays.len()];
    let share = rays.len().div_ceil(threads.clamp(1, MAX_THREADS)).max(1);
    std::thread::scope(|s| {
        for (rays, out) in rays.chunks(share).zip(out.chunks_mut(share)) {
            let columns = &columns;
            s.spawn(move || {
                for (r, o) in rays.iter().zip(out) {
                    if cancel.is_cancelled() {
                        return;
                    }
                    *o = columns.nearest(r);
                }
            });
        }
    });
    if cancel.is_cancelled() { Err(Refusal::Cancelled) } else { Ok(out) }
}

#[derive(Debug, Clone, Default)]
pub struct Report {
    /// Checking the input.
    pub check: Duration,
    /// Turning it into f32 for the device.
    pub pack: Duration,
    pub device: Timing,
    /// Holding every certain answer of the device against f64.
    pub validate: Duration,
    /// Working out in f64 what f32 could not decide.
    pub correct: Duration,
    /// From call to result, with checking, packing, the device and the f64 work after it.
    pub total: Duration,
    /// Rays that f32 could not decide. The host worked them out in f64.
    pub undecided: usize,
}

/// Values that f32 and the shader's margins are made for. Other rays are left to the host.
fn fits_device(r: &Ray) -> bool {
    r.direction.iter().all(|d| *d == 0.0 || d.abs() >= 1.0 / MAX_COORDINATE)
}

fn check_host(cancel: &Cancel, now: Instant, until: Instant) -> Result<(), Refusal> {
    if cancel.is_cancelled() {
        return Err(Refusal::Cancelled);
    }
    if now >= until {
        return Err(Refusal::TimedOut("the host did not finish before the deadline".into()));
    }
    Ok(())
}

/// The same answers as `nearest_cpu`, bit for bit. The device proposes, and f64 fills in what it could not decide.
pub fn nearest_device(
    engine: &Engine,
    rays: &[Ray],
    boxes: &[Aabb],
    deadline: Duration,
    cancel: &Cancel,
) -> Result<(Vec<Option<Hit>>, Report), Refusal> {
    let start = Instant::now();
    let Some(until) = start.checked_add(deadline) else {
        return Err(Refusal::BadInput("a deadline past the end of the clock".into()));
    };
    let check_host_now = || check_host(cancel, Instant::now(), until);
    if let Some(why) = engine.lost() {
        return Err(Refusal::Lost(why));
    }
    check(rays, boxes)?;
    check_host_now()?;
    let checked = start.elapsed();
    if rays.is_empty() || boxes.is_empty() {
        let answers = vec![None; rays.len()];
        if let Some(why) = engine.lost() {
            return Err(Refusal::Lost(why));
        }
        let end = Instant::now();
        check_host(cancel, end, until)?;
        return Ok((answers, Report { total: end - start, ..Default::default() }));
    }

    let put = |out: &mut Vec<u8>, v: f64| out.extend_from_slice(&(v as f32).to_le_bytes());
    let mut packed_rays = Vec::with_capacity(rays.len() * 32);
    for r in rays {
        for v in r.origin {
            put(&mut packed_rays, v);
        }
        put(&mut packed_rays, r.t_max.min(2f64.powi(100)));
        for d in r.direction {
            put(&mut packed_rays, if d == 0.0 || !fits_device(r) { 0.0 } else { 1.0 / d });
        }
        put(&mut packed_rays, 0.0);
    }
    let mut packed_boxes = Vec::with_capacity(boxes.len() * 32);
    for b in boxes {
        for side in [b.min, b.max] {
            for v in side {
                put(&mut packed_boxes, v);
            }
            put(&mut packed_boxes, 0.0);
        }
    }
    let widest = engine.limits.max_compute_workgroups_per_dimension as usize * GROUP;
    let step = (PAIRS_PER_BATCH / boxes.len() / GROUP * GROUP).clamp(GROUP, widest);
    let batches: Vec<Batch> = (0..rays.len())
        .step_by(step)
        .map(|first| {
            let count = step.min(rays.len() - first);
            Batch {
                uniform: [first as u32, count as u32, boxes.len() as u32, 0],
                groups: [count.div_ceil(GROUP) as u32, 1, 1],
            }
        })
        .collect();
    check_host_now()?;
    let packed = start.elapsed();
    let (out, device) = engine.run_before(
        &Job {
            shader: SHADER,
            entry: "main",
            inputs: &[&packed_rays, &packed_boxes],
            output_bytes: rays.len() as u64 * 8,
            batches: &batches,
            deadline,
        },
        cancel,
        until,
    )?;

    let (answers, mut report) = finish(rays, boxes, &out, cancel, check_host_now)?;
    if let Some(why) = engine.lost() {
        return Err(Refusal::Lost(why));
    }
    let end = Instant::now();
    check_host(cancel, end, until)?;
    report.check = checked;
    report.pack = packed - checked;
    report.device = device;
    report.total = end - start;
    Ok((answers, report))
}

fn finish(
    rays: &[Ray],
    boxes: &[Aabb],
    out: &[u8],
    cancel: &Cancel,
    mut check: impl FnMut() -> Result<(), Refusal>,
) -> Result<(Vec<Option<Hit>>, Report), Refusal> {
    if out.len() != rays.len() * 8 {
        return Err(Refusal::Device("the device did not return one record per ray".into()));
    }
    let back = Instant::now();
    let mut open = Vec::new();
    let mut answers = Vec::with_capacity(rays.len());
    for (i, (r, a)) in rays.iter().zip(out.chunks_exact(8)).enumerate() {
        if i % 1024 == 0 {
            check()?;
        }
        if cancel.is_cancelled() {
            return Err(Refusal::Cancelled);
        }
        let word = |i: usize| u32::from_le_bytes([a[i], a[i + 1], a[i + 2], a[i + 3]]);
        let index = word(0);
        if word(4) != 0 || !fits_device(r) {
            open.push(i);
            answers.push(None);
        } else if index == NONE {
            answers.push(None);
        } else {
            // A certain hit that f64 does not confirm, or a box that does not exist, means that the device is wrong.
            let Some(t) = boxes.get(index as usize).and_then(|b| meet(r, b)) else {
                return Err(Refusal::Device(format!(
                    "the device answered box {index} for a ray that does not meet it"
                )));
            };
            answers.push(Some(Hit { index, t }));
        }
    }
    let validate = back.elapsed();
    if !open.is_empty() {
        let columns = Columns::new(boxes);
        for i in &open {
            check()?;
            answers[*i] = columns.nearest(&rays[*i]);
        }
    }
    check()?;
    let correct = back.elapsed() - validate;
    Ok((answers, Report { validate, correct, undecided: open.len(), ..Default::default() }))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn cube(at: [f64; 3]) -> Aabb {
        Aabb { min: at, max: at.map(|v| v + 1.0) }
    }
    fn ray(origin: [f64; 3], direction: [f64; 3]) -> Ray {
        Ray { origin, direction, t_max: f64::INFINITY }
    }
    fn one(r: Ray, boxes: &[Aabb]) -> Option<Hit> {
        nearest_cpu(&[r], boxes, 1, &Cancel::default()).unwrap()[0]
    }

    #[test]
    fn correction_and_publish_obey_a_fixed_deadline_and_cancellation() {
        let rays = [ray([0.0, 0.5, 0.5], [1.0, 0.0, 0.0])];
        let boxes = [cube([2.0, 0.0, 0.0])];
        // A single record the shader left undecided. The exact hit is two units down the ray.
        let undecided = [0, 0, 0, 0, 1, 0, 0, 0];
        let (found, report) = finish(&rays, &boxes, &undecided, &Cancel::default(), || Ok(())).unwrap();
        assert_eq!(found, [Some(Hit { index: 0, t: 2.0 })]);
        assert_eq!(report.undecided, 1);
        for (stop, cancelled, code) in [(2, false, "TIMED_OUT"), (3, false, "TIMED_OUT"), (3, true, "CANCELLED")] {
            let start = Instant::now();
            let until = start + Duration::from_secs(60);
            let cancel = Cancel::default();
            let mut visits = 0;
            let stopped = finish(&rays, &boxes, &undecided, &cancel, || {
                visits += 1;
                let at = if visits == stop && !cancelled { until } else { start };
                if visits == stop && cancelled {
                    cancel.cancel();
                }
                check_host(&cancel, at, until)
            });
            assert_eq!(stopped.unwrap_err().code(), code);
            assert_eq!(visits, stop);
        }
        for bytes in [&undecided[..7], &[]] {
            assert_eq!(finish(&rays, &boxes, bytes, &Cancel::default(), || Ok(())).unwrap_err().code(), "DEVICE_ERROR");
        }
    }

    #[test]
    fn known_cases() {
        let boxes = [cube([4.0, 0.0, 0.0]), cube([2.0, 0.0, 0.0]), cube([2.0, 0.0, 0.0])];
        let hit = |index, t| Some(Hit { index, t });
        assert_eq!(
            one(ray([0.0, 0.5, 0.5], [2.0, 0.0, 0.0]), &boxes),
            hit(1, 1.0),
            "t counts in the direction's units, and the lower index wins"
        );
        assert_eq!(one(ray([2.5, 0.5, 0.5], [1.0, 0.0, 0.0]), &boxes), hit(1, 0.0), "inside");
        assert_eq!(one(ray([0.0, 1.0, 1.0], [1.0, 0.0, 0.0]), &boxes), hit(1, 2.0), "along an edge: boxes are closed");
        assert_eq!(one(ray([0.0, 1.0 + 1e-12, 0.5], [1.0, 0.0, 0.0]), &boxes), None);
        assert_eq!(one(ray([0.0, 0.5, 0.5], [-1.0, 0.0, 0.0]), &boxes), None, "behind");
        assert_eq!(
            one(Ray { t_max: 2.0, ..ray([0.0, 0.5, 0.5], [1.0, 0.0, 0.0]) }, &boxes),
            hit(1, 2.0),
            "t_max belongs to the ray"
        );
        assert_eq!(one(Ray { t_max: 1.999, ..ray([0.0, 0.5, 0.5], [1.0, 0.0, 0.0]) }, &boxes), None);
        assert_eq!(one(ray([0.0, 0.5, 0.5], [1.0, -0.0, 0.0]), &boxes), hit(1, 2.0), "minus zero is zero");
    }

    #[test]
    fn what_has_no_meaning_is_refused() {
        let (good, b) = (ray([0.0; 3], [1.0, 0.0, 0.0]), cube([0.0; 3]));
        let code = |r: Ray, b: Aabb| nearest_cpu(&[r], &[b], 1, &Cancel::default()).unwrap_err().code();
        for bad in [f64::NAN, f64::INFINITY, 1e13] {
            assert_eq!(code(Ray { origin: [bad, 0.0, 0.0], ..good }, b), "BAD_INPUT");
            assert_eq!(code(Ray { direction: [bad, 0.0, 0.0], ..good }, b), "BAD_INPUT");
            assert_eq!(code(good, Aabb { max: [bad, 1.0, 1.0], ..b }), "BAD_INPUT");
        }
        assert_eq!(code(Ray { direction: [0.0; 3], ..good }, b), "BAD_INPUT");
        assert_eq!(code(Ray { t_max: -1.0, ..good }, b), "BAD_INPUT");
        assert_eq!(code(Ray { t_max: f64::NAN, ..good }, b), "BAD_INPUT");
        assert_eq!(code(good, Aabb { min: [2.0, 0.0, 0.0], ..b }), "BAD_INPUT");
        assert_eq!(
            nearest_cpu(&vec![good; MAX_RAYS + 1], &[b], 1, &Cancel::default()).unwrap_err().code(),
            "OVER_LIMIT"
        );
    }

    #[test]
    fn vectors_and_threads_give_the_same_bits_as_the_plain_rule() {
        let mut s = 1u64;
        let mut next = || {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (s >> 33) as f64 / (1u64 << 31) as f64
        };
        let boxes: Vec<Aabb> = (0..157)
            .map(|_| {
                let c = [next() * 20.0, next() * 5.0, next() * 20.0];
                let h = next() * 3.0;
                Aabb { min: c, max: c.map(|v| v + h) }
            })
            .collect();
        let rays: Vec<Ray> = (0..801)
            .map(|i| {
                let mut d = [next() - 0.5, next() - 0.5, next() - 0.5];
                if i % 5 == 0 {
                    d[i % 3] = 0.0;
                }
                Ray {
                    origin: [next() * 20.0, next() * 5.0, next() * 20.0],
                    direction: d,
                    t_max: if i % 2 == 0 { f64::INFINITY } else { next() * 20.0 },
                }
            })
            .collect();
        let plain: Vec<Option<Hit>> = rays.iter().map(|r| nearest_one(r, &boxes)).collect();
        assert!(plain.iter().filter(|h| h.is_some()).count() > 200 && plain.iter().any(|h| h.is_none()));
        for threads in [1, 3, 64] {
            assert_eq!(nearest_cpu(&rays, &boxes, threads, &Cancel::default()).unwrap(), plain);
        }
        assert!(nearest_cpu(&[], &boxes, 4, &Cancel::default()).unwrap().is_empty());
        assert_eq!(nearest_cpu(&rays[..2], &[], 4, &Cancel::default()).unwrap(), [None, None]);
    }

    #[test]
    fn the_shader_is_valid_without_a_device() {
        let module = wgpu::naga::front::wgsl::parse_str(SHADER).unwrap();
        wgpu::naga::valid::Validator::new(
            wgpu::naga::valid::ValidationFlags::all(),
            wgpu::naga::valid::Capabilities::empty(),
        )
        .validate(&module)
        .unwrap();
        assert_eq!(module.entry_points[0].workgroup_size, [GROUP as u32, 1, 1]);
    }
}
