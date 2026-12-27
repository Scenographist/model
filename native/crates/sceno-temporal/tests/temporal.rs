//! Against the product's clock, exact fractions, SciPy, and signals whose answer is known because it was put in.
#![allow(clippy::unwrap_used, reason = "a test may stop")]

use std::sync::atomic::AtomicBool;

use sceno_temporal::Refusal;
use sceno_temporal::clock::{
    ClockMap, MAX_TICK, Rate, Rounding, TICKS_PER_SECOND, from_tick, to_show, to_tick, to_ticks,
};
use sceno_temporal::cues::{Cue, Score};
use sceno_temporal::signal::{drift, gain, level, offset};
use serde_json::Value;

static GO: AtomicBool = AtomicBool::new(false);

fn read(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}
fn reference() -> Value {
    read(include_str!("reference.json"))
}
fn floats(v: &Value) -> Vec<f32> {
    serde_json::from_value(v.clone()).unwrap()
}
fn near(got: f64, want: f64, allowed: f64) {
    assert!((got - want).abs() <= allowed, "{got} for {want}");
}

#[test]
fn conversions_equal_the_product() {
    let (mut answered, mut refused) = (0, 0);
    for row in read(include_str!("product-ticks.json"))["rows"].as_array().unwrap() {
        let n = |i: usize| row[i].as_u64().unwrap();
        let rate = Rate::new(n(1).try_into().unwrap(), n(2).try_into().unwrap()).unwrap();
        let rounding = match row[3].as_str().unwrap() {
            "floor" => Rounding::Floor,
            "ceil" => Rounding::Ceil,
            _ => Rounding::Nearest,
        };
        let got = if row[0] == "to" { to_tick(n(4), rate, rounding) } else { from_tick(n(4), rate, rounding) };
        assert_eq!(got.clone().ok(), row[5].as_u64(), "{row}");
        if row[0] == "to" {
            assert_eq!(to_ticks(&[n(4)], rate, rounding).ok(), got.clone().ok().map(|t| vec![t]), "{row}");
        }
        if got.is_ok() { answered += 1 } else { refused += 1 }
    }
    assert!(answered > 250 && refused > 20, "{answered} answered, {refused} refused");
}

#[test]
fn conversions_equal_exact_fractions() {
    for row in reference()["ticks"].as_array().unwrap() {
        let [num, den, index, want] = serde_json::from_value(row.clone()).unwrap();
        let rate = Rate::new(u32::try_from(num).unwrap(), u32::try_from(den).unwrap()).unwrap();
        assert_eq!(to_tick(index, rate, Rounding::Nearest).ok(), (want <= MAX_TICK).then_some(want));
    }
}

#[test]
fn a_day_of_frames_does_not_drift_and_adding_rounded_frames_would() {
    let ntsc = Rate::new(30000, 1001).unwrap();
    assert!(ntsc.is_exact());
    // Frame 30,000·k starts exactly at 1001·k seconds.
    for k in [1, 86, 100_000 / 1001] {
        assert_eq!(to_tick(30_000 * k, ntsc, Rounding::Exact), Ok(1001 * k * TICKS_PER_SECOND));
    }
    let odd = Rate::new(11, 3).unwrap();
    assert!(!odd.is_exact());
    assert_eq!(to_tick(11 * 28_800, odd, Rounding::Exact), Ok(86_400 * TICKS_PER_SECOND));
    assert_eq!(to_tick(1, odd, Rounding::Exact), Err(Refusal::Inexact));
    assert_eq!(to_tick(1, Rate::new(999_983, 1000).unwrap(), Rounding::Exact), Err(Refusal::Inexact));
    assert_eq!(from_tick(1, ntsc, Rounding::Exact), Err(Refusal::Inexact));
    let added = to_tick(1, odd, Rounding::Nearest).unwrap() * 11 * 28_800;
    assert_ne!(added, 86_400 * TICKS_PER_SECOND);
}

#[test]
fn an_unsupported_rate_and_an_overflow_are_refused() {
    for (num, den) in [(0, 1), (1, 0), (1_000_001, 1)] {
        assert_eq!(Rate::new(num, den), Err(Refusal::OutOfRange("rate")));
    }
    let second = Rate::new(1, 1).unwrap();
    for how in [Rounding::Floor, Rounding::Ceil, Rounding::Nearest] {
        assert!(to_tick(u64::MAX, second, how).is_err() && from_tick(u64::MAX, second, how).is_err());
        assert!(to_ticks(&[0, u64::MAX], second, how).is_err());
    }
}

#[test]
fn a_source_clock_is_read_within_its_calibration_only() {
    let m = ClockMap { source_at: 1000, show_at: 500, num: 3, den: 2, valid: (990, 2000) };
    assert_eq!([1000, 1002, 1001, 999, 990].map(|r| to_show(r, &m).unwrap()), [500, 503, 502, 498, 485]);
    assert!(to_show(989, &m).is_err() && to_show(2001, &m).is_err());
    assert!(to_show(1000, &ClockMap { den: 0, ..m }).is_err());
    let far = ClockMap { source_at: 0, show_at: 0, num: u64::MAX, den: 1, valid: (0, u64::MAX) };
    assert_eq!(to_show(u64::MAX, &far), Err(Refusal::OutOfRange("tick")));
    assert!(
        to_show(0, &ClockMap { source_at: 10, show_at: 1, num: 1, den: 1, valid: (0, 20) }).is_err(),
        "before the show"
    );
}

fn cue(id: &str, target: &str, at: u64, length: u64, order: i64) -> Cue {
    Cue { id: id.into(), target: target.into(), at, length, order }
}

#[test]
fn cues_of_one_tick_keep_one_order_and_overlaps_are_found() {
    let cues = vec![
        cue("b", "lamp", 10, 5, 0),
        cue("a", "lamp", 10, 0, 0),
        cue("z", "sound", 10, 9, -1),
        cue("c", "lamp", 15, 5, 0),
        cue("d", "lamp", 14, 1, 0),
        cue("e", "lamp", 0, 100, 0),
    ];
    let mut turned = cues.clone();
    turned.reverse();
    let (one, two) = (Score::new(cues).unwrap(), Score::new(turned).unwrap());
    assert_eq!(one.cues(), two.cues());
    let name = |i: usize| one.cues()[i].id.as_str();
    assert_eq!((0..6).map(name).collect::<String>(), "ezabdc");
    let pairs: Vec<String> =
        one.overlaps(6).unwrap().into_iter().map(|(a, b)| format!("{}{}", name(a), name(b))).collect();
    // b ends on the tick on which c starts, so they do not overlap. a has no length, but starts with b.
    assert_eq!(pairs, ["ea", "eb", "ed", "ec", "ab", "bd"]);
    assert_eq!(one.overlaps(5), Err(Refusal::OutOfRange("overlaps")));
    assert_eq!(
        Score::new(vec![cue("a", "x", 0, 0, 0), cue("a", "y", 5, 0, 0)]).err(),
        Some(Refusal::OutOfOrder("cue listed twice"))
    );
    for (at, length) in [(u64::MAX, 1), (MAX_TICK, 1), (0, u64::MAX)] {
        assert_eq!(Score::new(vec![cue("a", "x", at, length, 0)]).err(), Some(Refusal::OutOfRange("cue")));
    }
}

#[test]
fn overlaps_equal_a_comparison_of_every_pair() {
    let mut state = 241_u64;
    let mut next = |n: u64| {
        state = state * 48_271 % 2_147_483_647;
        state % n
    };
    let cues: Vec<Cue> = (0..400)
        .map(|i| cue(&format!("{i}"), ["a", "b", "c"][next(3) as usize], next(3000), next(80), next(3) as i64))
        .collect();
    let score = Score::new(cues).unwrap();
    let c = score.cues();
    let mut want = Vec::new();
    for i in 0..c.len() {
        for j in i + 1..c.len() {
            let share = (c[i].at..=c[i].at + c[i].length.saturating_sub(1)).contains(&c[j].at);
            if c[i].target == c[j].target && share {
                want.push((i, j));
            }
        }
    }
    assert!(want.len() > 500, "{}", want.len());
    assert_eq!(score.overlaps(want.len()).unwrap(), want);
    let together = Score::new((0..100_000).map(|i| cue(&format!("{i}"), "lamp", 5, 0, 0)).collect()).unwrap();
    assert!(together.overlaps(1_000_000).is_err(), "five thousand million pairs");
}

#[test]
fn ten_hours_replay_the_same_however_they_are_cut() {
    let end = 36_000 * TICKS_PER_SECOND;
    let cues: Vec<Cue> =
        (0..20_000).map(|i| cue(&format!("{i:05}"), "lamp", (i * i * 7_919_113) % end, 0, 0)).collect();
    let score = Score::new(cues).unwrap();
    for step in [TICKS_PER_SECOND / 60, 11_760_001, 3 * TICKS_PER_SECOND] {
        let (mut from, mut fired) = (0, Vec::with_capacity(20_000));
        while from < end {
            fired.extend_from_slice(score.due(from, from + step));
            from += step;
        }
        assert_eq!(fired, score.cues());
    }
    assert!(score.due(10, 10).is_empty() && score.due(end, 0).is_empty());
}

#[test]
fn offsets_and_levels_equal_scipy_and_what_was_put_in() {
    let r = reference();
    for (o, want) in r["offsets"].as_array().unwrap().iter().zip(r["levels"].as_array().unwrap()) {
        let (a, b) = (floats(&o["a"]), floats(&o["b"]));
        for threads in [1, 3] {
            let got = offset(&a, &b, 200, threads, &GO).unwrap();
            assert_eq!(got.samples, o["made"].as_i64().unwrap());
            assert_eq!(got.samples, o["samples"].as_i64().unwrap());
            near(got.likeness, o["likeness"].as_f64().unwrap(), 1e-9);
        }
        let got = level(&b).unwrap();
        near(got.peak.unwrap(), want[0].as_f64().unwrap(), 1e-9);
        near(got.rms.unwrap(), want[1].as_f64().unwrap(), 1e-9);
    }
}

#[test]
fn clicks_silence_and_ties() {
    let click = |at: usize, v: f32| {
        let mut x = vec![0.0_f32; 1000];
        x[at] = v;
        x
    };
    assert_eq!(offset(&click(300, 1.0), &click(417, 0.25), 200, 2, &GO).unwrap().samples, 117);
    assert_eq!(
        offset(&click(300, 1.0), &click(100, 0.25), 200, 2, &GO).unwrap().samples,
        -200,
        "the edge of the search"
    );
    // Two equal clicks fit equally well at −50 and 50. The lowest wins, with any number of threads.
    let mut two = click(450, 1.0);
    two[550] = 1.0;
    for threads in [1, 2, 3, 4, 5, usize::MAX] {
        assert_eq!(offset(&click(500, 1.0), &two, 200, threads, &GO).unwrap().samples, -50);
    }
    assert_eq!(
        offset(&click(1, 1.0), &vec![0.0; 1000], 10, 1, &GO),
        Err(Refusal::NothingToMeasure("silent or constant"))
    );
    assert_eq!(offset(&click(1, 1.0), &click(1, 1.0), 501, 1, &GO), Err(Refusal::OutOfRange("reach")));
    for level in [0.1, 0.3, 0.7, 123.4, 1e-6] {
        let got = offset(&vec![level; 997], &two[..997], 100, 1, &GO);
        assert_eq!(got, Err(Refusal::NothingToMeasure("silent or constant")), "a constant of {level} has no place");
    }
    // A pattern that repeats six times fits equally well six times. Rounding must not choose.
    let mut state = 9_u64;
    for period in [5, 6, 7, 11] {
        let one: Vec<f32> = (0..period)
            .map(|_| {
                state = state * 48_271 % 2_147_483_647;
                state as f32 / 2_147_483_647.0 - 0.3
            })
            .collect();
        let long: Vec<f32> = one.iter().copied().cycle().take(600).collect();
        for threads in [1, 4] {
            let got = offset(&long, &long, 60, threads, &GO).unwrap();
            assert_eq!(got.samples, -(60 / period as i64) * period as i64, "period {period}");
        }
    }
    // Small noise on a large constant.
    let tiny = |later: usize| -> Vec<f32> {
        (0..4000_u64).map(|i| 1.0 + ((i + 500 - later as u64) * 7919 % 101) as f32 * 1.2e-7).collect()
    };
    assert_eq!(offset(&tiny(0), &tiny(37), 45, 2, &GO).unwrap().samples, 37);
    assert_eq!(offset(&vec![0.0; (1 << 26) + 1], &[0.0], 0, 1, &GO), Err(Refusal::OutOfRange("samples")));
    assert_eq!(offset(&vec![0.0; (1 << 24) + 1], &[0.0], 0, 1, &GO), Err(Refusal::OutOfRange("reach")));
    let (noise, stop): (Vec<f32>, _) =
        ((0..4_000_000_u64).map(|i| (i * 7919 % 10_007) as f32).collect(), AtomicBool::new(false));
    std::thread::scope(|scope| {
        let work = scope.spawn(|| offset(&noise, &noise, 1000, 1, &stop));
        std::thread::sleep(std::time::Duration::from_millis(100));
        let asked = std::time::Instant::now();
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        assert_eq!(work.join().unwrap(), Err(Refusal::Cancelled));
        assert!(asked.elapsed().as_millis() < 1000, "{:?}", asked.elapsed());
    });
    assert_eq!(offset(&[], &[], 0, 1, &GO), Err(Refusal::OutOfRange("reach")));
    assert_eq!(offset(&click(1, 1.0), &click(1, 1.0), 10, 1, &AtomicBool::new(true)), Err(Refusal::Cancelled));
}

#[test]
fn gain_at_its_edges() {
    let (half, over) = gain(&[1.0, -1.0, 0.0], -6.020_599_913_279_624).unwrap();
    assert_eq!((half, over), (vec![0.5, -0.5, 0.0], 0));
    assert_eq!(gain(&[0.5, 0.6, -0.6], 6.0).unwrap().1, 2, "0.5 at +6 dB is 0.9976");
    assert_eq!(gain(&[0.3], 0.0).unwrap().0, [0.3]);
    assert!(gain(&[1.0], f64::INFINITY).is_err() && gain(&[1.0], 201.0).is_err() && gain(&[1e30], 200.0).is_err());
    assert!(gain(&[f32::NAN], 0.0).is_err() && level(&[f32::INFINITY]).is_err() && level(&[]).is_err());
    assert_eq!(level(&[0.0, -0.0]).unwrap().rms, None);
    near(level(&[1.0, -1.0]).unwrap().rms.unwrap(), 0.0, 1e-15);
}

#[test]
fn drift_equals_the_reference_and_refuses_bad_readings() {
    for d in reference()["drifts"].as_array().unwrap() {
        let readings: Vec<(u64, u64)> = serde_json::from_value(d["readings"].clone()).unwrap();
        let (got, want): (_, [f64; 3]) = (drift(&readings).unwrap(), serde_json::from_value(d["fit"].clone()).unwrap());
        near(got.ppm, want[0], 1e-7);
        near(got.start, want[1], 1e-5);
        near(got.worst, want[2], 1e-5);
        near(got.ppm, d["made"].as_f64().unwrap(), 5.0);
    }
    // Days into a show, where the readings themselves use most digits of an f64.
    let late: Vec<(u64, u64)> =
        (0..100_u64).map(|i| ((1 << 52) + i * 1_000_000, (1 << 52) + 7 + i * 1_000_020)).collect();
    near(drift(&late).unwrap().ppm, 20.0, 1e-9);
    assert!(matches!(drift(&[(0, 0), (1, 1)]), Err(Refusal::NothingToMeasure(_))));
    for bad in [[(0, 0), (2, 2), (1, 3)], [(0, 0), (1, 2), (2, 2)]] {
        assert_eq!(drift(&bad), Err(Refusal::OutOfOrder("readings")));
    }
    assert_eq!(drift(&[(0, 0), (1, 1), (2, 1 << 53)]), Err(Refusal::OutOfRange("readings")));
}
