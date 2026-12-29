//! The cases are shared with Python: `ml/tests/dimensions/schema/test_number.py`.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]

use sceno_types::quantity::{Ratio, Step, Unit, convert, per_pixel, seconds, ticks};
use sceno_types::{Code, Error};
use serde_json::Value;

fn cases() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/experience/dimensions/schema/cases.v1.json");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}
fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    let out = v[key].as_array().unwrap();
    assert!(!out.is_empty(), "{key}");
    out
}
fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or_else(|| panic!("{key} of {v}"))
}
fn ratio(v: &Value, key: &str) -> Ratio {
    Ratio::parse(text(v, key)).unwrap()
}
fn code(e: Error) -> &'static str {
    e.code.as_str()
}

fn converted(c: &Value) -> Result<Ratio, &'static str> {
    let value = Ratio::parse(text(c, "value")).map_err(code)?;
    let unit = |key| Unit::named(text(c, key)).ok_or("UNSUPPORTED");
    convert(value, unit("unit")?, unit("to")?).map_err(code)
}

#[test]
fn units_give_the_hand_worked_answers() {
    let all = cases();
    for c in list(&all, "convert") {
        assert_eq!(converted(c).map(|r| r.to_string()).as_deref(), Ok(text(c, "gives")), "{c}");
    }
    for c in list(&all, "refused") {
        assert_eq!(converted(c), Err(text(c, "native")), "{c}");
    }
}

#[test]
fn clocks_give_the_hand_worked_answers() {
    let all = cases();
    for c in list(&all, "clocks") {
        let rate = ratio(c, "perSecond");
        assert_eq!(seconds(ratio(c, "ticks"), rate).unwrap(), ratio(c, "seconds"), "{c}");
        assert_eq!(ticks(ratio(c, "seconds"), rate).unwrap(), ratio(c, "ticks"), "{c}");
    }
    for c in list(&all, "clocksRefused") {
        assert_eq!(ticks(ratio(c, "seconds"), ratio(c, "perSecond")).map_err(code), Err(text(c, "native")), "{c}");
    }
    assert_eq!(
        seconds(Ratio::parse("1/2").unwrap(), Ratio::parse("48000").unwrap()).map_err(code),
        Err("MALFORMED_INPUT")
    );
}

fn check_step<const N: usize, const M: usize>(c: &Value) {
    let names = |key| list(c, key).iter().map(|v| v.as_str().unwrap()).collect::<Vec<_>>();
    let (own, parent) = (names("own"), names("parent"));
    let step = &c["step"];
    let axes = std::array::from_fn(|i| {
        let to = text(&step["axes"], own[i]);
        (parent.iter().position(|p| *p == &to[1..]).unwrap(), to.starts_with('-'))
    });
    let step =
        Step::<N, M>::new(ratio(step, "scale"), axes, std::array::from_fn(|i| ratio(&step["origin"], parent[i])))
            .unwrap();
    assert_eq!(step.mirrors(), c["mirrored"].as_bool(), "{c}");
    for p in list(c, "points") {
        let (a, b) = (
            std::array::from_fn(|i| ratio(&p["own"], own[i])),
            std::array::from_fn(|i| ratio(&p["parent"], parent[i])),
        );
        assert_eq!(step.up(a).unwrap(), b, "{p}");
        assert_eq!(step.down(b).unwrap(), a, "{p}");
    }
    for p in c["offThePlane"].as_array().into_iter().flatten() {
        assert_eq!(step.down(std::array::from_fn(|i| ratio(p, parent[i]))).map_err(code), Err("OUT_OF_BOUNDS"));
    }
}

#[test]
fn frames_give_the_hand_worked_answers_both_ways() {
    for c in list(&cases(), "steps") {
        match (list(c, "own").len(), list(c, "parent").len()) {
            (2, 2) => check_step::<2, 2>(c),
            (2, 3) => check_step::<2, 3>(c),
            (3, 3) => check_step::<3, 3>(c),
            other => panic!("{other:?}"),
        }
    }
}

#[test]
fn a_pixel_covers_the_paper_that_its_resolution_says() {
    assert_eq!(per_pixel(Ratio::parse("300").unwrap()).unwrap().to_string(), "127/1500000");
    assert_eq!(per_pixel(Ratio::ZERO).unwrap_err().code, Code::MalformedInput);
}

#[test]
fn the_largest_numbers_are_refused_and_never_wrap() {
    let most = Ratio::new(Ratio::LIMIT, 1).unwrap();
    let least = Ratio::new(1, Ratio::LIMIT).unwrap();
    let odd = Ratio::new(Ratio::LIMIT - 1, Ratio::LIMIT).unwrap();
    for a in [most, most.negated(), least, odd] {
        for b in [most, most.negated(), least, odd] {
            // Overflow panics in a test build, so each of these has to come back.
            let _ = (a.times(b), a.divided_by(b), a.plus(b), a.minus(b), seconds(a, b), ticks(a, b));
        }
        for name in ["m", "ft", "mm", "m2", "mm2", "deg", "rad", "min", "ms", "tick"] {
            for to in ["m", "ft", "mm", "m2", "mm2", "deg", "rad", "min", "ms", "tick"] {
                let _ = convert(a, Unit::named(name).unwrap(), Unit::named(to).unwrap());
            }
        }
    }
    assert_eq!(most.times(most).map_err(code), Err("OUT_OF_BOUNDS"));
    assert_eq!(most.divided_by(Ratio::ZERO).map_err(code), Err("MALFORMED_INPUT"));
    assert_eq!(most.times(least).unwrap().to_string(), "1");
}

#[test]
fn a_step_needs_a_scale_and_one_axis_for_each() {
    let one = Ratio::new(1, 1).unwrap();
    for step in [
        Step::<2, 2>::new(Ratio::ZERO, [(0, false), (1, false)], [Ratio::ZERO; 2]),
        Step::<2, 2>::new(one, [(0, false), (0, true)], [Ratio::ZERO; 2]),
        Step::<2, 2>::new(one, [(0, false), (2, false)], [Ratio::ZERO; 2]),
    ] {
        assert_eq!(step.map_err(code), Err("MALFORMED_INPUT"));
    }
}
