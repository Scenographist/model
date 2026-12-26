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

#[test]
fn only_what_stands_between_the_point_and_the_lamp_makes_a_shadow() {
    let lamp = [Light { at: [0.0, 3.0, 0.0], intensity: 90.0 }];
    let plate = |y: f64| [[[-1.0, y, -1.0], [1.0, y, -1.0], [0.0, y, 2.0]]];
    let lux = |y: f64| illuminance(&[[0.0; 3]], &[[0.0, 1.0, 0.0]], &lamp, &plate(y), 1, &GO).unwrap()[0];
    // Below the point, on it, between, on the lamp, above the lamp.
    assert_eq!([-1.0, 0.0, 1.5, 3.0, 4.0].map(lux), [10.0, 10.0, 0.0, 10.0, 10.0]);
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
        let (end, _) = swing(&s, r[4], 1e-10, 1 << 20).unwrap();
        near(end[0], r[5], 0.0, 1e-9, "angle");
        near(end[1], r[6], 0.0, 1e-9, "rate");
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
