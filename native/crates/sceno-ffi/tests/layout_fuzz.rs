//! Damaged questions about layouts get an answer or a refusal, and never stop the program.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_ffi::frame::{DONE, Frame, REFUSED, Section};
use sceno_ffi::ops::{LAYOUT_CONFIRM, LAYOUT_SOLVE, PLAN_FACTS, answer};
use sceno_types::Limits;
use serde_json::{Value, json};

fn question() -> Value {
    let rect = |a: f64, b: f64, c: f64, d: f64| json!([[a, b], [c, b], [c, d], [a, d]]);
    let solid = |id: &str, o: Value| json!({ "id": id, "role": "object", "outline": o, "base": 0, "top": 1, "opaque": true, "locked": false, "measured": true });
    let foot = json!({ "diameterM": 0.9, "marginM": 0.1, "heightM": 1.8 });
    json!({
        "scene": { "schema": "sceno.model.route-scene/v1", "id": "s", "revision": 1, "units": "m", "scaleSource": "measured",
            "rooms": [{ "id": "L", "outline": rect(0.0, 0.0, 4.0, 4.0) }, { "id": "R", "outline": rect(4.0, 0.0, 8.0, 4.0) }],
            "solids": [solid("a", rect(1.0, 1.0, 2.0, 2.0)), solid("b", json!([[5.0, 1.0], [6.0, 1.0], [6.0, 1.5], [5.5, 1.5], [5.5, 2.0], [5.0, 2.0]]))],
            "portals": [{ "id": "door", "rooms": ["L", "R"], "jambs": [[4, 1.4], [4, 2.9]], "provenance": "measured" }],
            "routes": [{ "id": "r", "name": "r", "points": [[0.6, 3.0], [3.0, 3.0]] }],
            "cues": [{ "id": "q", "startTick": 5, "ticks": 10, "tracks": ["t"] }, { "id": "w", "startTick": 9, "ticks": 10, "tracks": ["t"] }] },
        "revision": 1,
        "freedoms": [{ "object": "a", "zone": rect(0.0, 0.0, 4.0, 4.0), "maxMoveM": 3 }, { "cue": "q", "earliestTick": 0, "latestTick": 60 }],
        "limits": [{ "id": "1", "kind": "passage", "from": [0.6, 3.0], "to": [7.0, 3.0], "footprint": foot }, { "id": "2", "kind": "route", "routeId": "r", "footprint": foot },
            { "id": "3", "kind": "visible", "eye": [0.5, 1.6, 3.5], "target": { "id": "b", "points": [[5.0, 1.0, 2.0]] } }, { "id": "4", "kind": "separation", "objects": ["a", "b"], "minM": 0.5 },
            { "id": "5", "kind": "zone", "object": "a", "zone": rect(0.0, 0.0, 4.0, 4.0) }, { "id": "6", "kind": "window", "cue": "q", "fromTick": 0, "toTick": 90 },
            { "id": "7", "kind": "after", "first": "w", "then": "q", "gapTicks": 1 }, { "id": "8", "kind": "no-clash", "cues": ["q", "w"] }],
        "goals": [{ "id": "g1", "kind": "movement", "weight": 1, "scale": 1 }, { "id": "g2", "kind": "path-length", "from": [0.6, 3.0], "to": [7.0, 3.0], "footprint": foot, "weight": 1, "scale": 1 },
            { "id": "g3", "kind": "visible-share", "eyes": [[0.5, 1.6, 3.5]], "target": { "id": "a", "points": [[1.0, 1.0, 1.0]] }, "weight": 1, "scale": 1 }, { "id": "g4", "kind": "retiming", "weight": 1, "scale": 1 },
            { "id": "g5", "kind": "viewing-distance", "object": "a", "eye": [0.0, 0.0], "preferredM": 2, "weight": 1, "scale": 1 }, { "id": "g6", "kind": "placement", "object": "a", "at": [3.0, 1.0], "weight": 1, "scale": 1 }],
        "outputs": {}, "seed": 1, "budget": 8, "grid": 4, "keep": 3,
    })
}
fn go(what: u32, texts: &[String]) -> Frame {
    let sections = texts.iter().zip(1..).map(|(t, i)| Section::text(i, t)).collect();
    answer(&Frame { what, id: 1, steps: 3_000_000, sections }, &Limits::MAX)
}
/// Every value in the tree, by a path to it.
fn paths(v: &Value, at: &str, out: &mut Vec<String>) {
    out.push(at.to_owned());
    match v {
        Value::Array(l) => l.iter().enumerate().for_each(|(i, v)| paths(v, &format!("{at}/{i}"), out)),
        Value::Object(m) => m.iter().for_each(|(k, v)| paths(v, &format!("{at}/{k}"), out)),
        _ => {}
    }
}

#[test]
fn damaged_questions_never_stop_the_program() {
    let whole = question();
    let good = go(LAYOUT_SOLVE, &[whole.to_string()]);
    assert_eq!(good.what, DONE, "{:?}", good.sections);
    let answered: Value = serde_json::from_slice(&good.sections[0].bytes).unwrap();
    assert_eq!(answered["status"], "alternatives");
    let order = json!({ "problem": answered["problem"], "order": [{ "id": answered["alternatives"][0]["id"], "moves": answered["alternatives"][0]["moves"] }] });
    assert_eq!(go(LAYOUT_CONFIRM, &[whole.to_string(), order.to_string()]).what, DONE);

    let plan = json!({ "scene": whole["scene"], "revision": 1, "body": whole["limits"][0]["footprint"] });
    assert_eq!(go(PLAN_FACTS, &[plan.to_string()]).what, DONE);

    let odd = [
        json!(null),
        json!(true),
        json!(-1),
        json!(0),
        json!(1),
        json!(0.5),
        json!(1e-300),
        json!(1e300),
        json!(-1e9),
        json!(9_999.0),
        json!(u64::MAX),
        json!(i64::MAX),
        json!(""),
        json!("a"),
        json!("q"),
        json!("R"),
        json!([]),
        json!({}),
        json!([[0, 0], [0, 0], [0, 0]]),
        json!([[0, 0], [1, 1], [1, 0], [0, 1]]),
        json!([[0, 0], [1e4, 0], [0, 1e-12]]),
        json!([4, 2]),
        json!([1, 1, 1]),
        json!(["a", "a"]),
    ];
    let (mut refused, mut done) = (0, 0);
    for (what, tree) in [(LAYOUT_SOLVE, &whole), (LAYOUT_CONFIRM, &order), (PLAN_FACTS, &plan)] {
        let mut all = vec![];
        paths(tree, "", &mut all);
        for (i, p) in all.iter().enumerate() {
            // Each value takes a third of the odd ones, so that the test stays short.
            for v in odd.iter().skip(i % 3).step_by(3) {
                let mut t = tree.clone();
                *t.pointer_mut(p).unwrap() = v.clone();
                let texts =
                    if what == LAYOUT_CONFIRM { vec![whole.to_string(), t.to_string()] } else { vec![t.to_string()] };
                let a = go(what, &texts);
                assert!(a.what == DONE || a.what == REFUSED);
                *(if a.what == DONE { &mut done } else { &mut refused }) += 1;
            }
        }
    }
    assert!(refused > 500 && done > 100, "{refused} refused, {done} answered");
    let text = whole.to_string();
    for cut in (0..text.len()).step_by(37) {
        assert_eq!(go(LAYOUT_SOLVE, &[text[..cut].to_owned()]).what, REFUSED);
    }
}
