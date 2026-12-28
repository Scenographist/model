//! The device against two references: the f64 rule, and exact fractions of whole numbers that share no code with it.
use sceno_gpu::rays::{Aabb, Hit, Ray, Report, nearest_cpu, nearest_device};
use sceno_gpu::{Cancel, Engine, Want};
use std::time::Duration;

struct Random(u64);
impl Random {
    fn unit(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 33) as f64 / (1u64 << 31) as f64
    }
    fn whole(&mut self, below: i64) -> i64 {
        (self.unit() * below as f64) as i64
    }
}
fn engine() -> Engine {
    Engine::open(Want::Software).expect("these tests need a software Vulkan device")
}
fn on_device(e: &Engine, rays: &[Ray], boxes: &[Aabb]) -> (Vec<Option<Hit>>, Report) {
    nearest_device(e, rays, boxes, Duration::from_secs(60), &Cancel::default()).unwrap()
}
fn agree(e: &Engine, rays: &[Ray], boxes: &[Aabb], what: &str) -> usize {
    let want = nearest_cpu(rays, boxes, 4, &Cancel::default()).unwrap();
    let (got, report) = on_device(e, rays, boxes);
    for (i, (g, w)) in got.iter().zip(&want).enumerate() {
        assert_eq!(
            g.map(|h| (h.index, h.t.to_bits())),
            w.map(|h| (h.index, h.t.to_bits())),
            "{what}, ray {i}: {:?}",
            rays[i]
        );
    }
    report.undecided
}

/// A room of boxes, moved and scaled.
fn room(random: &mut Random, rays: usize, boxes: usize, scale: f64, shift: f64) -> (Vec<Ray>, Vec<Aabb>) {
    let point = |r: &mut Random| [r.unit() * 40.0, r.unit() * 6.0, r.unit() * 40.0].map(|v| v * scale + shift);
    let boxes = (0..boxes)
        .map(|i| {
            let c = point(random);
            let mut half = [random.unit(), random.unit(), random.unit()].map(|v| (v + 0.05) * scale);
            if i % 7 == 0 {
                half[i % 3] = 0.0;
            } // a cloth or a panel
            Aabb { min: [0, 1, 2].map(|k| c[k] - half[k]), max: [0, 1, 2].map(|k| c[k] + half[k]) }
        })
        .collect();
    let rays = (0..rays)
        .map(|i| {
            let mut direction = [random.unit() - 0.5, random.unit() - 0.5, random.unit() - 0.5];
            if i % 9 == 0 {
                direction[i % 3] = 0.0;
            }
            Ray {
                origin: point(random),
                direction,
                t_max: if i % 3 == 0 { random.unit() * 40.0 * scale } else { f64::INFINITY },
            }
        })
        .collect();
    (rays, boxes)
}

#[test]
fn every_answer_equals_the_f64_reference_and_few_need_it() {
    let (e, mut random) = (engine(), Random(1));
    for (scale, shift, most) in
        [(1.0, 0.0, 0.02), (1000.0, 0.0, 0.02), (0.001, 0.0, 0.02), (1.0, 100_000.0, 1.0), (1e9, -1e10, 1.0)]
    {
        let (rays, boxes) = room(&mut random, 4099, 501, scale, shift);
        let undecided = agree(&e, &rays, &boxes, &format!("scale {scale}, shift {shift}"));
        println!("scale {scale:e}, shift {shift:e}: {undecided} of {} left to f64", rays.len());
        assert!(undecided as f64 <= most * rays.len() as f64, "{undecided} undecided at scale {scale}, shift {shift}");
    }
}

/// The smallest t as a fraction, with positive denominator.
fn exact(o: [i64; 3], d: [i64; 3], boxes: &[([i64; 3], [i64; 3])]) -> Option<(u32, i128, i128)> {
    let less = |a: (i128, i128), b: (i128, i128)| a.0 * b.1 < b.0 * a.1;
    let mut best: Option<(u32, (i128, i128))> = None;
    'boxes: for (i, (low, high)) in boxes.iter().enumerate() {
        let (mut enter, mut exit) = ((0, 1), None);
        for k in 0..3 {
            if d[k] == 0 {
                if o[k] < low[k] || o[k] > high[k] {
                    continue 'boxes;
                }
                continue;
            }
            let part = |to: i64| {
                let n = i128::from(to - o[k]);
                if d[k] < 0 { (-n, i128::from(-d[k])) } else { (n, i128::from(d[k])) }
            };
            let (near, far) = if d[k] > 0 { (part(low[k]), part(high[k])) } else { (part(high[k]), part(low[k])) };
            if less(enter, near) {
                enter = near;
            }
            if exit.is_none_or(|e| less(far, e)) {
                exit = Some(far);
            }
        }
        if exit.is_some_and(|e| less(e, enter)) {
            continue;
        }
        if best.is_none_or(|(_, b)| less(enter, b)) {
            best = Some((i as u32, enter));
        }
    }
    best.map(|(i, (n, d))| (i, n, d))
}

#[test]
fn on_a_grid_of_whole_numbers_every_answer_is_exact() {
    // Edges, corners, flat boxes, equal distances and rays inside faces, all of them common here.
    let (e, mut random) = (engine(), Random(2));
    let boxes: Vec<([i64; 3], [i64; 3])> = (0..200)
        .map(|_| {
            let low = [0; 3].map(|_| random.whole(16));
            (low, low.map(|v| v + random.whole(4)))
        })
        .collect();
    let rays: Vec<([i64; 3], [i64; 3])> = (0..6000)
        .map(|_| {
            let o = [0; 3].map(|_| random.whole(24) - 4);
            let d = [0; 3].map(|_| random.whole(7) - 3);
            (o, if d == [0; 3] { [1, 0, 0] } else { d })
        })
        .collect();
    let float = |v: [i64; 3]| v.map(|x| x as f64);
    let as_boxes: Vec<Aabb> = boxes.iter().map(|b| Aabb { min: float(b.0), max: float(b.1) }).collect();
    let as_rays: Vec<Ray> =
        rays.iter().map(|r| Ray { origin: float(r.0), direction: float(r.1), t_max: f64::INFINITY }).collect();
    let (got, report) = on_device(&e, &as_rays, &as_boxes);
    let mut hits = 0;
    for (i, (g, r)) in got.iter().zip(&rays).enumerate() {
        let want = exact(r.0, r.1, &boxes);
        assert_eq!(g.map(|h| (h.index, h.t)), want.map(|(i, n, d)| (i, n as f64 / d as f64)), "ray {i}: {r:?}");
        hits += usize::from(want.is_some());
    }
    assert!(hits > 2000 && hits < 6000, "{hits}");
    // Rays that end exactly on their hit, and one step before and after it.
    let ends: Vec<Ray> = as_rays
        .iter()
        .zip(&got)
        .filter_map(|(r, h)| h.map(|h| (r, h.t)))
        .enumerate()
        .map(|(i, (r, t))| Ray { t_max: [t, t.next_down().max(0.0), t.next_up()][i % 3], ..*r })
        .collect();
    agree(&e, &ends, &as_boxes, "ends on the hit");
    for (r, h) in ends.iter().zip(on_device(&e, &ends, &as_boxes).0).step_by(3) {
        assert_eq!(h.map(|h| h.t), Some(r.t_max), "{r:?}");
    }
    assert!(report.undecided > 100, "such cases must not be decided in f32: {}", report.undecided);
    agree(&e, &as_rays, &as_boxes, "grid");
}

#[test]
fn a_miss_and_a_hit_closer_than_f32_can_tell_are_both_right() {
    let e = engine();
    let b = [
        Aabb { min: [2.0, 0.0, 0.0], max: [3.0, 1.0, 1.0] },
        Aabb { min: [2.0 - 1e-12, 0.0, 0.0], max: [3.0, 1.0, 1.0] },
    ];
    let ray = |y: f64| Ray { origin: [0.0, y, 0.5], direction: [1.0, 0.0, 0.0], t_max: f64::INFINITY };
    let (got, report) = on_device(&e, &[ray(1.0), ray(1.0 + 1e-12), ray(0.5)], &b);
    assert_eq!(got.iter().map(|h| h.map(|h| h.index)).collect::<Vec<_>>(), [Some(1), None, Some(1)]);
    assert_eq!(report.undecided, 3);
}

#[test]
fn odd_sizes_empty_batches_and_extreme_directions() {
    let (e, mut random) = (engine(), Random(3));
    for (r, b) in [(1, 1), (63, 2), (64, 3), (65, 1), (129, 17)] {
        let (rays, boxes) = room(&mut random, r, b, 1.0, 0.0);
        agree(&e, &rays, &boxes, &format!("{r} rays, {b} boxes"));
    }
    let (rays, boxes) = room(&mut random, 40, 30, 1.0, 0.0);
    assert!(on_device(&e, &[], &boxes).0.is_empty());
    assert_eq!(on_device(&e, &rays, &[]).0, vec![None; 40]);
    let extreme: Vec<Ray> = rays
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let k = [1e-300, 1e-30, 1e-11, 1e11][i % 4];
            Ray {
                direction: [r.direction[0] * k, r.direction[1], r.direction[2] * k],
                t_max: [0.0, 1e-50, 1e300][i % 3],
                ..*r
            }
        })
        .collect();
    agree(&e, &extreme, &boxes, "extreme");
}

#[test]
fn a_cancelled_and_a_lost_run_give_no_answers() {
    let (e, mut random) = (engine(), Random(4));
    let (rays, boxes) = room(&mut random, 20_000, 2000, 1.0, 0.0);
    let cancel = Cancel::default();
    cancel.cancel();
    let code = |e: &Engine, time, cancel: &Cancel| nearest_device(e, &rays, &boxes, time, cancel).unwrap_err().code();
    assert_eq!(code(&e, Duration::from_secs(60), &cancel), "CANCELLED");
    // Every ray here is left to the host, and that work counts too.
    let far = |v: [f64; 3]| v.map(|x| x + 1e9);
    let (r, b): (Vec<_>, Vec<_>) = (
        rays.iter().map(|r| Ray { origin: far(r.origin), ..*r }).collect(),
        boxes.iter().map(|b| Aabb { min: far(b.min), max: far(b.max) }).collect(),
    );
    on_device(&e, &r, &b); // The first run also compiles the shader.
    let whole = on_device(&e, &r, &b).1;
    assert!(whole.undecided > 10_000, "{}", whole.undecided);
    // The limit falls into the host's part. Another run may be faster or slower, so it is tried until the host is the one
    // that stops. An answer after the limit is wrong at any speed. A device that ran out of time is not used again.
    let stopped_by_host = (0..20).any(|_| {
        let limit = whole.device.total + (whole.total - whole.device.total) / 3;
        match nearest_device(&engine(), &r, &b, limit, &Cancel::default()) {
            Ok((_, report)) => {
                assert!(report.total <= limit + Duration::from_millis(1), "{:?} for {limit:?}", report.total);
                false
            }
            Err(e) => {
                assert_eq!(e.code(), "TIMED_OUT");
                e.to_string().contains("the host did not finish")
            }
        }
    });
    assert!(stopped_by_host, "the host's part never ran out of time");
    // Rays that the device decides count from call to result as well, with the packing before and the checks after.
    // A limit between what the device needs and what the whole call needs must never give a late answer.
    let many = room(&mut random, 2_000_000, 1, 1.0, 0.0);
    on_device(&e, &many.0, &many.1);
    let whole = on_device(&e, &many.0, &many.1).1;
    for k in 1..=9 {
        let limit = whole.total * (10 + k) / 20;
        match nearest_device(&engine(), &many.0, &many.1, limit, &Cancel::default()) {
            Ok((_, report)) => {
                assert!(report.total <= limit + Duration::from_millis(1), "{:?} for {limit:?}", report.total)
            }
            Err(e) => assert_eq!(e.code(), "TIMED_OUT"),
        }
    }
    assert_eq!(nearest_cpu(&rays, &boxes[..1], usize::MAX, &Cancel::default()).unwrap().len(), 20_000);
    e.destroy();
    assert_eq!(code(&e, Duration::from_secs(60), &Cancel::default()), "DEVICE_LOST");
}

/// Rays as they come in a room: in the plane of a face, one step of f64 beside it, and hardly turned out of it.
#[test]
fn rays_along_a_face_and_boxes_that_nearly_coincide() {
    let (e, mut random) = (engine(), Random(5));
    let (_, mut boxes) = room(&mut random, 0, 300, 1.0, 0.0);
    for i in (1..boxes.len()).step_by(2) {
        boxes[i] = boxes[i - 1];
        boxes[i].min[i % 3] -= 1e-10 * random.unit();
    }
    let rays: Vec<Ray> = (0..3000)
        .map(|i| {
            let (b, k) = (boxes[random.whole(300) as usize], i % 3);
            let face = if i % 2 == 0 { b.min[k] } else { b.max[k] };
            let mut origin = [0, 1, 2].map(|a| b.min[a] - 1.0 - random.unit());
            origin[k] = [face, face.next_up(), face.next_down()][i % 9 / 3];
            let mut direction = [0, 1, 2].map(|a| (b.min[a] + b.max[a]) / 2.0 - origin[a]);
            direction[k] = [0.0, 1e-16, -1e-16, 1e-9][i % 4];
            Ray { origin, direction, t_max: f64::INFINITY }
        })
        .collect();
    let undecided = agree(&e, &rays, &boxes, "along a face");
    assert!(undecided > 300, "such rays must not be decided in f32: {undecided}");
}

/// A wall between two places hides one from the other, unless the ray ends before the wall. Worked out by hand.
#[test]
fn a_wall_hides_what_is_behind_it() {
    let e = engine();
    let wall = Aabb { min: [2.0, 0.0, 0.0], max: [2.5, 3.0, 4.0] };
    let lamp = Aabb { min: [6.0, 1.0, 1.0], max: [7.0, 2.0, 2.0] };
    let to = |from: [f64; 3], place: [f64; 3], t_max| Ray {
        origin: from,
        direction: [0, 1, 2].map(|k| place[k] - from[k]),
        t_max,
    };
    let (eye, light) = ([0.0, 1.5, 1.5], [6.0, 1.5, 1.5]);
    let rays = [
        to(eye, light, 1.0),              // the wall, after a third of the way
        to(eye, light, 0.25),             // ends before it
        to([0.0, 4.0, 1.5], light, 1.0),  // over the top: at the wall it is still 3.17 m and 2.96 m high, so it is hit
        to([0.0, 9.0, 1.5], light, 1.0),  // well over it: 6.5 m and 5.875 m high there
        to([2.25, 1.5, 1.5], light, 1.0), // from inside the wall
        to([3.0, 1.5, 1.5], light, 1.0),  // from behind it
    ];
    let (got, _) = on_device(&e, &rays, &[lamp, wall]);
    let want = [Some((1, 2.0 / 6.0)), None, Some((1, 0.4)), Some((0, 1.0)), Some((1, 0.0)), Some((0, 1.0))];
    assert_eq!(got.iter().map(|h| h.map(|h| h.index)).collect::<Vec<_>>(), want.map(|w| w.map(|w| w.0)));
    for (g, w) in got.iter().zip(want) {
        assert!(g.zip(w).is_none_or(|(g, w)| (g.t - w.1).abs() < 1e-15), "{g:?} {w:?}");
    }
    agree(&e, &rays, &[lamp, wall], "wall");
}

/// The largest call there is. It needs a second submission, because one can't hold that many workgroups.
#[test]
fn the_largest_batch_and_the_many_submissions_of_a_long_one() {
    let (e, mut random) = (engine(), Random(6));
    let largest: usize = 4_194_304;
    assert!(largest.div_ceil(64) > e.limits.max_compute_workgroups_per_dimension as usize, "one submission would do");
    let (rays, boxes) = room(&mut random, largest, 1, 1.0, 0.0);
    agree(&e, &rays, &boxes, "largest");
    // 80 million pairs, of which one submission takes 67 million at most.
    let (rays, boxes) = room(&mut random, 40_001, 2000, 1.0, 0.0);
    agree(&e, &rays, &boxes, "two submissions");
}

/// Both are stopped while the device works. Whatever was finished by then is not given out.
#[test]
fn stopped_or_lost_in_the_middle_of_a_run() {
    let mut random = Random(7);
    let (rays, boxes) = room(&mut random, 120_000, 2000, 1.0, 0.0);
    let e = engine();
    let (_, whole) = on_device(&e, &rays, &boxes);
    let half = whole.total / 2;
    let run = |e: &Engine, c: &Cancel| nearest_device(e, &rays, &boxes, Duration::from_secs(60), c);
    let cancel = Cancel::default();
    std::thread::scope(|s| {
        s.spawn(|| {
            std::thread::sleep(half);
            cancel.cancel();
        });
        assert_eq!(run(&e, &cancel).unwrap_err().code(), "CANCELLED");
    });
    // A cancelled device can be used again, and gives whole answers.
    agree(&e, &rays[..500], &boxes, "after a cancelled run");
    std::thread::scope(|s| {
        s.spawn(|| {
            std::thread::sleep(half);
            e.destroy();
        });
        assert_eq!(run(&e, &Cancel::default()).unwrap_err().code(), "DEVICE_LOST");
    });
    assert_eq!(run(&e, &Cancel::default()).unwrap_err().code(), "DEVICE_LOST");
}
