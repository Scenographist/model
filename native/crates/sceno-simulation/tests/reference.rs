//! Against `reference.json`, which the Python reference wrote, and against closed forms.

#![allow(clippy::unwrap_used, reason = "a test may stop")]

use std::sync::atomic::AtomicBool;

use sceno_simulation::light::{Light, illuminance};
use sceno_simulation::motion::{GRAVITY, MovingBox, Swing, boxes_touch, position, swing, swing_in};
use sceno_simulation::sound::air_absorption;
use sceno_simulation::{Refusal, V3};
use serde_json::Value;

static GO: AtomicBool = AtomicBool::new(false);

fn reference() -> Value {
    serde_json::from_str(include_str!("reference.json")).unwrap()
}
fn list(v: &Value) -> Vec<f64> {
    v.as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect()
}
fn v3(v: &Value) -> V3 {
    list(v).try_into().unwrap()
}
fn near(got: f64, want: f64, relative: f64, absolute: f64, what: &str) {
    assert!((got - want).abs() <= relative * want.abs() + absolute, "{what}: {got} for {want}");
}

#[test]
fn light_equals_the_reference() {
    let r = &reference()["light"];
    let many = |k: &str| r[k].as_array().unwrap().iter().map(v3).collect::<Vec<_>>();
    let (points, normals) = (many("points"), many("normals"));
    let lights: Vec<Light> =
        many("lights").into_iter().zip(list(&r["candela"])).map(|(at, intensity)| Light { at, intensity }).collect();
    let solid: Vec<[V3; 3]> =
        r["triangles"].as_array().unwrap().iter().map(|t| [v3(&t[0]), v3(&t[1]), v3(&t[2])]).collect();
    let want: Vec<f64> = r["lux"].as_array().unwrap().iter().flat_map(list).collect();
    let mut dark = 0;
    for threads in [1, 3] {
        let got = illuminance(&points, &normals, &lights, &solid, threads, &GO).unwrap();
        assert_eq!(got.len(), want.len());
        for (g, w) in got.iter().zip(&want) {
            assert_eq!(*g == 0.0, *w == 0.0, "lit in one and dark in the other");
            near(*g, *w, 1e-12, 0.0, "lux");
        }
        let open = illuminance(&points, &normals, &lights, &[], threads, &GO).unwrap();
        dark = open.iter().zip(&got).filter(|(o, g)| **o > 0.0 && **g == 0.0).count();
    }
    assert!(dark > 50, "only {dark} shadows were tested");
}

/// `seam.json` holds rays whose answer was worked out in fractions, by `make_seam.py`.
#[test]
fn a_wall_of_two_triangles_has_no_seam_in_any_order_of_its_corners() {
    let seam: Value = serde_json::from_str(include_str!("seam.json")).unwrap();
    let orders = [[0, 1, 2], [1, 2, 0], [2, 0, 1], [1, 0, 2], [0, 2, 1], [2, 1, 0]];
    let mut asked = 0;
    for wall in seam["walls"].as_array().unwrap() {
        let c: Vec<V3> = wall["corners"].as_array().unwrap().iter().map(v3).collect();
        for (one, two) in orders.iter().flat_map(|a| orders.map(|b| (a, b))) {
            let solid = [one.map(|k| [c[0], c[1], c[2]][k]), two.map(|k| [c[0], c[2], c[3]][k])];
            for ray in wall["rays"].as_array().unwrap() {
                let (from, to) = (v3(&ray["from"]), v3(&ray["to"]));
                let facing = [0, 1, 2].map(|k| to[k] - from[k]);
                let lux =
                    illuminance(&[from], &[facing], &[Light { at: to, intensity: 1.0 }], &solid, 1, &GO).unwrap()[0];
                assert_eq!(lux == 0.0, ray["blocked"].as_bool().unwrap(), "{one:?} {two:?} {ray}");
                asked += 1;
            }
        }
    }
    assert_eq!(asked, 7_488);
}

#[test]
fn only_what_stands_between_the_point_and_the_lamp_makes_a_shadow() {
    let lamp = [Light { at: [0.0, 3.0, 0.0], intensity: 90.0 }];
    let plate = |y: f64| [[[-1.0, y, -1.0], [1.0, y, -1.0], [0.0, y, 2.0]]];
    let lux = |y: f64| illuminance(&[[0.0; 3]], &[[0.0, 1.0, 0.0]], &lamp, &plate(y), 1, &GO).unwrap()[0];
    // Below the point, on it, between, on the lamp, above the lamp.
    assert_eq!([-1.0, 0.0, 1.5, 3.0, 4.0].map(lux), [10.0, 10.0, 0.0, 10.0, 10.0]);
}

#[test]
fn no_light_passes_between_the_two_triangles_of_a_wall() {
    let (y, low, high) = (2.099_999_999_999_999_6, [0.12, 1.279_999_999_999_999_8], [1.12, 2.28]);
    let [a, b, c, d] = [[low[0], y, low[1]], [high[0], y, low[1]], [high[0], y, high[1]], [low[0], y, high[1]]];
    // Rays aimed at the diagonal, well inside the edges, from lamps all around.
    let (mut rays, mut leaks) = (0, 0);
    for lamp in 0..200 {
        let at = [-2.0 + 0.031 * f64::from(lamp), 3.0 + 0.017 * f64::from(lamp % 7), 0.5 + 0.011 * f64::from(lamp)];
        let k = y / (at[1] - y);
        let points: Vec<V3> = (1..200)
            .map(|i| {
                let s = f64::from(i) / 200.0;
                let q = [low[0] + s * (high[0] - low[0]), low[1] + s * (high[1] - low[1])];
                [q[0] - (at[0] - q[0]) * k, 0.0, q[1] - (at[2] - q[1]) * k]
            })
            .collect();
        let lux = illuminance(
            &points,
            &vec![[0.0, 1.0, 0.0]; 199],
            &[Light { at, intensity: 100.0 }],
            &[[a, b, c], [a, c, d]],
            1,
            &GO,
        )
        .unwrap();
        rays += lux.len();
        leaks += lux.iter().filter(|x| **x > 0.0).count();
    }
    assert_eq!((rays, leaks), (39_800, 0));

    // Straight up through a shared edge, where the areas are exactly zero, with every order of the corners.
    let (o, p, q, r) = ([0.0, 1.0, 0.0], [1.0, 1.0, 1.0], [1.0, 1.0, 0.0], [0.0, 1.0, 1.0]);
    let lamp = [Light { at: [0.5, 2.0, 0.5], intensity: 1.0 }];
    for turn in 0..3 {
        for flip in [false, true] {
            let order = |mut t: [V3; 3]| {
                t.rotate_left(turn);
                if flip {
                    t.swap(0, 1);
                }
                t
            };
            for wall in [vec![order([o, p, q]), order([o, r, p])], vec![order([o, p, q])], vec![order([o, r, p])]] {
                assert_eq!(
                    illuminance(&[[0.5, 0.0, 0.5]], &[[0.0, 1.0, 0.0]], &lamp, &wall, 1, &GO),
                    Ok(vec![0.0]),
                    "{turn} {flip}"
                );
            }
        }
    }
}

#[test]
fn light_stops_soon_when_it_is_cancelled_and_takes_any_number_of_threads() {
    let lamps = vec![Light { at: [0.0, 3.0, 0.0], intensity: 1.0 }; 200];
    let aside = vec![[[9.0, 1.0, 9.0], [9.5, 1.0, 9.0], [9.0, 1.0, 9.5]]; 1 << 19];
    let stop = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let work = scope.spawn(|| illuminance(&[[0.0; 3]; 32], &[[0.0, 1.0, 0.0]; 32], &lamps, &aside, 1, &stop));
        std::thread::sleep(std::time::Duration::from_millis(150));
        let asked = std::time::Instant::now();
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        assert_eq!(work.join().unwrap(), Err(Refusal::Cancelled));
        assert!(asked.elapsed().as_millis() < 500, "{:?}", asked.elapsed());
    });
    let many =
        illuminance(&vec![[0.0; 3]; 200_000], &vec![[0.0, 1.0, 0.0]; 200_000], &lamps[..1], &[], usize::MAX, &GO)
            .unwrap();
    assert!(many.iter().all(|x| (x - 1.0 / 9.0).abs() < 1e-15));
}

#[test]
fn light_refuses() {
    let up = [[0.0, 1.0, 0.0]];
    let run = |p: V3, n: &[V3], at: V3, i: f64| illuminance(&[p], n, &[Light { at, intensity: i }], &[], 1, &GO);
    assert_eq!(run([0.0; 3], &up, [0.0, 3.0, 0.0], 90.0), Ok(vec![10.0]));
    assert_eq!(run([0.0; 3], &up, [0.0; 3], 90.0), Err(Refusal::Singular("light on a point")));
    assert_eq!(run([0.0; 3], &[[0.0; 3]], [0.0, 3.0, 0.0], 90.0), Err(Refusal::Singular("normal")));
    assert_eq!(run([f64::NAN, 0.0, 0.0], &up, [0.0, 3.0, 0.0], 90.0), Err(Refusal::NotFinite("points")));
    assert_eq!(run([0.0; 3], &up, [0.0, 3.0, 0.0], -1.0), Err(Refusal::OutOfRange("intensity")));
    assert_eq!(run([0.0; 3], &[], [0.0, 3.0, 0.0], 90.0), Err(Refusal::WrongShape("one normal per point")));
    assert_eq!(run([0.0; 3], &up, [0.0, 1e10, 0.0], 90.0), Err(Refusal::OutOfRange("position")));
    assert_eq!(illuminance(&[], &[], &[], &[], 4, &GO), Ok(vec![]));
    let one = [Light { at: [0.0, 3.0, 0.0], intensity: 90.0 }];
    assert_eq!(illuminance(&[[0.0; 3]], &up, &one, &[], 1, &AtomicBool::new(true)), Err(Refusal::Cancelled));
}

#[test]
fn air_equals_the_reference() {
    let r = &reference()["air"];
    let frequencies = list(&r["frequencies"]);
    for row in r["rows"].as_array().unwrap().iter().map(list) {
        for (f, want) in frequencies.iter().zip(&row[2..]) {
            near(air_absorption(*f, row[0], row[1], 101.325).unwrap(), *want, 1e-12, 0.0, "air");
        }
    }
    for (f, c, h, p) in
        [(49.0, 20.0, 50.0, 101.325), (1e3, 51.0, 50.0, 101.325), (1e3, 20.0, 101.0, 101.325), (1e3, 20.0, 50.0, 0.0)]
    {
        assert!(air_absorption(f, c, h, p).is_err());
    }
}

#[test]
fn moves_equal_the_reference() {
    for m in reference()["moves"].as_array().unwrap() {
        let n = |k: &str| m[k].as_f64().unwrap();
        for (t, want) in list(&m["times"]).into_iter().zip(list(&m["metres"])) {
            near(position(n("distance"), n("speed"), n("acceleration"), t).unwrap(), want, 1e-12, 1e-12, "position");
        }
    }
    assert!(position(1.0, 0.0, 1.0, 0.0).is_err() && position(-1.0, 1.0, 1.0, 0.0).is_err());
}

#[test]
fn a_swing_equals_the_reference_and_converges_at_fourth_order() {
    for r in reference()["swings"].as_array().unwrap().iter().map(list) {
        let s = Swing { angle: r[0], rate: r[1], length: r[2], damping: r[3] };
        let (end, _) = swing(&s, r[4], 1e-10, 1 << 22).unwrap();
        near(end[0], r[5], 0.0, 1e-9, "angle");
        near(end[1], r[6], 0.0, 1e-9, "rate");
        if r[4] > 100.0 {
            // Two answers at 1024 and 2048 steps agree here, and both are wrong: the swing has died in both.
            let (a, b) = (swing_in(&s, r[4], 1024).unwrap(), swing_in(&s, r[4], 2048).unwrap());
            assert!((a[0] - b[0]).abs() < 1e-9 && (a[0] - r[5]).abs() > 0.05);
            assert_eq!(swing(&s, r[4], 1e-9, 2048), Err(Refusal::NotConverged));
            continue;
        }
        let error = |n| (swing_in(&s, r[4], n).unwrap()[0] - r[5]).abs();
        let order = (error(1000) / error(2000)).log2();
        assert!((order - 4.0).abs() < 0.2, "order {order}");
    }
}

#[test]
fn a_small_swing_has_the_period_of_a_spring_and_keeps_its_energy() {
    let s = Swing { angle: 1e-4, rate: 0.0, length: 6.0, damping: 0.0 };
    let period = std::f64::consts::TAU * (6.0 / GRAVITY).sqrt();
    let (end, _) = swing(&s, period, 1e-14, 1 << 20).unwrap();
    near(end[0], 1e-4, 1e-9, 0.0, "one period");
    let s = Swing { angle: 2.0, ..s };
    let energy = |y: [f64; 2]| y[1] * y[1] / 2.0 - GRAVITY / 6.0 * y[0].cos();
    near(energy(swing_in(&s, 600.0, 1 << 17).unwrap()), energy([2.0, 0.0]), 1e-9, 0.0, "energy after ten minutes");
}

#[test]
fn a_swing_that_does_not_converge_gives_no_answer() {
    let s = Swing { angle: 3.0, rate: 0.0, length: 1.0, damping: 0.0 };
    assert_eq!(swing(&s, 100.0, 1e-9, 64), Err(Refusal::NotConverged));
    let stiff = Swing { damping: 1e5, ..s };
    assert_eq!(swing(&stiff, 100.0, 1e-9, 1024), Err(Refusal::NotConverged), "overflows at every step");
    assert_eq!(swing(&Swing { length: 0.0, ..s }, 1.0, 1e-9, 64), Err(Refusal::OutOfRange("swing")));
    assert_eq!(swing(&s, 1.0, 0.0, 64), Err(Refusal::OutOfRange("tolerance")));
}

#[test]
fn boxes_touch_when_the_reference_says() {
    let (mut met, mut missed) = (0, 0);
    for t in reference()["touches"].as_array().unwrap() {
        let c = list(&t["case"]);
        let part = |i: usize| -> V3 { c[i..i + 3].try_into().unwrap() };
        let (a, b) = (
            MovingBox { low: part(0), high: part(3), velocity: part(6) },
            MovingBox { low: part(9), high: part(12), velocity: part(15) },
        );
        let got = boxes_touch(&a, &b, 10.0).unwrap();
        assert_eq!(got, t["time"].as_f64());
        if let Some(t) = got {
            met += 1;
            // Independent of the formula: at that time they share a point, a moment before they did not.
            let share = |t: f64, slack: f64| {
                (0..3).all(|k| {
                    a.low[k] + a.velocity[k] * t <= b.high[k] + b.velocity[k] * t + slack
                        && b.low[k] + b.velocity[k] * t <= a.high[k] + a.velocity[k] * t + slack
                })
            };
            assert!(share(t, 1e-9) && (t == 0.0 || !share(t - 1e-6, 0.0)));
        } else {
            missed += 1;
        }
    }
    assert!(met > 30 && missed > 30, "{met} met, {missed} missed");
}
