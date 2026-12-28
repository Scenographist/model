//! Times building the box index of #223 apart from asking it, on five kinds of rays, beside the ray kernel. Not built
//! here, for the reason and with the settings that `compare_index.rs` gives.
//!
//! Every method has to give the same box and the same `t`, bit for bit, and all have to refuse a direction of zero.
use sceno_geometry::{Aabb as B, Sweep};
use sceno_gpu::rays::{Aabb, Hit, Ray, nearest_cpu, nearest_device};
use sceno_gpu::{Cancel, Engine, Want};
use sceno_spatial::*;
use sceno_types::*;
use std::time::{Duration, Instant};

const REPEATS: usize = 7;

struct R(u64);
impl R {
    fn u(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 33) as f64 / (1u64 << 31) as f64
    }
}
fn stamp() -> Stamp {
    let key = SceneKey { project: "p".into(), scene: "s".into(), revision: 1, digest: Digest::of(b"s") };
    Stamp { key, view: Digest::of(b"v") }
}
fn build(boxes: &[Aabb]) -> BoxIndex {
    let b: Vec<B> = boxes.iter().map(|b| B { min: b.min, max: b.max }).collect();
    let n = b.len();
    BoxIndex::build(b, vec![1; n], stamp(), &Limits::MAX, &mut Work::unbounded()).unwrap()
}
fn ask(index: &BoxIndex, rays: &[Ray]) -> Vec<Option<Hit>> {
    let q: Vec<Question> = rays
        .iter()
        .map(|r| {
            let by = Sweep::ray(r.origin, r.direction, r.t_max.min(1e12)).unwrap();
            Question::First { by, k: 1, filter: Filter::ALL }
        })
        .collect();
    let (found, ends) = index.ask(&stamp(), &q, &Limits::MAX, &mut Work::unbounded()).unwrap();
    let mut start = 0;
    ends.iter()
        .map(|end| {
            let hit = (*end as usize > start).then(|| Hit { index: found[start].item, t: found[start].value });
            start = *end as usize;
            hit
        })
        .collect()
}
fn room(r: &mut R, n: usize) -> Vec<Aabb> {
    (0..n)
        .map(|_| {
            let p = [r.u() * 40., r.u() * 6., r.u() * 40.];
            let h = [r.u(), r.u(), r.u()].map(|v| v * 0.5 + 0.05);
            Aabb { min: [0, 1, 2].map(|k| p[k] - h[k]), max: [0, 1, 2].map(|k| p[k] + h[k]) }
        })
        .collect()
}
fn median(f: &mut dyn FnMut()) -> f64 {
    let mut t: Vec<f64> = (0..REPEATS)
        .map(|_| {
            let s = Instant::now();
            f();
            s.elapsed().as_secs_f64() * 1e3
        })
        .collect();
    t.sort_by(f64::total_cmp);
    t[REPEATS / 2]
}
fn main() {
    let (engine, cancel, long) = (Engine::open(Want::Software).unwrap(), Cancel::default(), Duration::from_secs(60));
    let ray = |origin, direction| Ray { origin, direction, t_max: f64::INFINITY };
    let side = 100; // 10,000 rays
    let mut rows = Vec::new();
    for kind in ["coherent", "random", "grazing", "nearly coincident", "9 km from the origin"] {
        let mut r = R(23);
        let mut boxes = room(&mut r, 2_000);
        if kind == "nearly coincident" {
            // Every second box is the one before it, moved by less than f32 can tell.
            for i in (1..boxes.len()).step_by(2) {
                let by = 1e-9 * (r.u() - 0.5);
                boxes[i] = Aabb { min: boxes[i - 1].min.map(|v| v + by), max: boxes[i - 1].max.map(|v| v + by) };
            }
        }
        let mut rays: Vec<Ray> = (0..side * side)
            .map(|i| match kind {
                // The rays of one camera, row by row.
                "coherent" => {
                    let (x, y) = ((i % side) as f64 / 99. - 0.5, (i / side) as f64 / 99. - 0.5);
                    ray([20., 3., -5.], [x, y, 1.])
                }
                // Along a face, in its plane or one step of f64 beside it.
                "grazing" => {
                    let b = boxes[i % boxes.len()];
                    let at = [b.min[1], b.max[1], b.min[1].next_down(), b.max[1].next_up()][i / boxes.len() % 4];
                    ray([-1., at, (b.min[2] + b.max[2]) / 2.], [1., 0., 0.])
                }
                _ => ray([r.u() * 40., r.u() * 6., r.u() * 40.], [r.u() - 0.5, r.u() - 0.5, r.u() - 0.5]),
            })
            .collect();
        if kind == "9 km from the origin" {
            let far = |v: [f64; 3]| v.map(|x| x + 9e3);
            boxes = boxes.iter().map(|b| Aabb { min: far(b.min), max: far(b.max) }).collect();
            rays = rays.iter().map(|x| ray(far(x.origin), x.direction)).collect();
        }
        let index = build(&boxes);
        let want = ask(&index, &rays);
        let same = |got: &[Option<Hit>]| {
            got.iter().zip(&want).all(|(a, b)| match (a, b) {
                (Some(a), Some(b)) => a.index == b.index && (a.t + 0.0).to_bits() == (b.t + 0.0).to_bits(),
                (None, None) => true,
                _ => false,
            })
        };
        assert!(same(&nearest_cpu(&rays, &boxes, 4, &cancel).unwrap()), "{kind}: every pair");
        let (got, report) = nearest_device(&engine, &rays, &boxes, long, &cancel).unwrap();
        assert!(same(&got), "{kind}: device");
        let cold = median(&mut || drop(build(&boxes)));
        let warm = median(&mut || drop(ask(&index, &rays)));
        let pairs = median(&mut || drop(nearest_cpu(&rays, &boxes, 4, &cancel).unwrap()));
        let mut stages = Vec::new();
        let device = median(&mut || stages.push(nearest_device(&engine, &rays, &boxes, long, &cancel).unwrap().1));
        let part = |f: &dyn Fn(&sceno_gpu::rays::Report) -> Duration| {
            let mut v: Vec<f64> = stages.iter().map(|r| f(r).as_secs_f64() * 1e3).collect();
            v.sort_by(f64::total_cmp);
            v[REPEATS / 2]
        };
        rows.push(format!(
            "{{\"rays\":\"{kind}\",\"hits\":{},\"correctedInF64\":{},\"indexBuildMs\":{cold:.3},\"indexAskMs\":{warm:.3},\"everyPairFourThreadsMs\":{pairs:.3},\"softwareDeviceMs\":{device:.3},\"deviceTransferMs\":{:.3},\"deviceDispatchMs\":{:.3},\"deviceComputeMs\":{:.3},\"deviceReadbackMs\":{:.3},\"identical\":true}}",
            want.iter().flatten().count(), report.undecided,
            part(&|r| r.device.upload), part(&|r| r.device.dispatch), part(&|r| r.device.compute), part(&|r| r.device.readback),
        ));
    }
    let still = [ray([0.; 3], [0.; 3])];
    let one = [Aabb { min: [-1.; 3], max: [1.; 3] }];
    assert!(nearest_cpu(&still, &one, 1, &cancel).is_err());
    assert!(nearest_device(&engine, &still, &one, long, &cancel).is_err());
    let index_says = Sweep::ray([0.; 3], [0.; 3], 1.).map(|by| {
        build(&one).ask(&stamp(), &[Question::First { by, k: 1, filter: Filter::ALL }], &Limits::MAX, &mut Work::unbounded()).map(|f| f.0.len())
    });
    println!("{{\"rayCount\":{},\"boxes\":2000,\"repeats\":{REPEATS},\"device\":\"{}\",\"class\":\"{}\",\"zeroDirection\":{{\"kernel\":\"refused\",\"index\":\"{}\"}},\"rows\":[{}]}}",
        side * side, engine.info.name, engine.class.name(), format!("{index_says:?}").replace('"', "'"), rows.join(","));
}
