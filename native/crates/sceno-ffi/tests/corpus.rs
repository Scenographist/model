//! The questions of `layout-corpus.v1.json`, whose answers were worked out on paper. `tests/native/corpus.test.ts`
//! puts the same ones to the TypeScript reference.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]
use sceno_ffi::frame::{DONE, Frame, Section};
use sceno_ffi::ops::{LAYOUT_CONFIRM, LAYOUT_SOLVE, answer};
use sceno_types::Limits;
use serde_json::{Value, json};
use std::collections::BTreeMap;

const CORPUS: &str = include_str!("../../../../contracts/native-compute/fixtures/layout-corpus.v1.json");

/// The answer, or the code of the refusal.
fn go(what: u32, texts: &[&Value]) -> Result<Value, String> {
    let sections = texts.iter().zip(1..).map(|(t, i)| Section::text(i, &t.to_string())).collect();
    let a = answer(&Frame { what, id: 1, steps: 0, sections }, &Limits::MAX);
    let text = String::from_utf8(a.sections[0].bytes.to_vec()).unwrap();
    if a.what == DONE { Ok(serde_json::from_str(&text).unwrap()) } else { Err(text) }
}
const NO_LAYOUT: &str = "is no layout of this question";
/// What the refusal of an order says besides its code.
fn reason(problem: &Value, order: &Value) -> String {
    let sections = vec![Section::text(1, &problem.to_string()), Section::text(2, &order.to_string())];
    let a = answer(&Frame { what: LAYOUT_CONFIRM, id: 1, steps: 0, sections }, &Limits::MAX);
    String::from_utf8(a.sections[1].bytes.to_vec()).unwrap()
}
fn list<'a>(v: &'a Value, key: &str) -> &'a Vec<Value> {
    v[key].as_array().unwrap_or_else(|| panic!("{key} in {v}"))
}
/// All that the answer promises, as paper has it: the loss and the moves of each layout, in no order.
fn layouts(a: &Value) -> Vec<String> {
    let one = |m: &Value| json!([m["object"], m["by"][0].as_f64(), m["by"][1].as_f64()]);
    let mut out: Vec<String> = list(a, "alternatives")
        .iter()
        .map(|x| {
            let mut moves: Vec<String> = list(x, "moves").iter().map(|m| one(m).to_string()).collect();
            moves.sort();
            moves.join(" ")
        })
        .collect();
    out.sort();
    out
}

#[test]
fn each_claim_has_the_answer_that_paper_gives() {
    let corpus: Value = serde_json::from_str(CORPUS).unwrap();
    let mut seen = BTreeMap::new();
    for case in list(&corpus, "claims") {
        let (id, want) = (&case["id"], &case["expect"]);
        let got = go(LAYOUT_SOLVE, &[&case["problem"]]);
        if want["refused"] == true {
            assert_eq!(got, Err("MALFORMED_INPUT".to_owned()), "{id}");
            continue;
        }
        let got = got.unwrap();
        if let Some(status) = want.get("status") {
            assert_eq!(&got["status"], status, "{id}");
            continue;
        }
        for (limit, want) in want.as_object().unwrap() {
            let f = list(&got["unchanged"], "failures").iter().find(|f| f["limit"] == limit.as_str());
            let answer = f.map_or("yes", |f| f["answer"].as_str().unwrap());
            if let Some(w) = want.as_array() {
                assert_eq!(answer, "unknown", "{id} {limit}");
                let about = w[2].as_str().unwrap().trim_start_matches("boundary:");
                let named = list(f.unwrap(), "unknowns").iter().any(|u| u["code"] == w[1] && u["subject"] == about);
                assert!(named, "{id} {limit}: {f:?}");
            } else {
                assert_eq!(answer, want.as_str().unwrap(), "{id} {limit}: {f:?}");
            }
            *seen.entry(answer.to_owned()).or_insert(0) += 1;
        }
        // A proof never rests on what is unknown.
        let sure = list(&got["unchanged"], "failures").iter().filter(|f| f["answer"] == "no").count();
        assert_eq!(got["status"] == "infeasible", sure > 0, "{id}");
        assert_eq!(list(&got, "conflicts").len(), sure, "{id}");
    }
    assert_eq!(seen, BTreeMap::from([("no".into(), 17), ("unknown".into(), 13), ("yes".into(), 18)]));
}

#[test]
fn what_is_permitted_and_best_is_what_paper_gives_in_any_order() {
    let corpus: Value = serde_json::from_str(CORPUS).unwrap();
    for case in list(&corpus, "layouts") {
        let (id, want, p) = (&case["id"], &case["expect"], &case["problem"]);
        let mut turned = p.clone();
        for at in ["/limits", "/goals", "/freedoms", "/scene/solids"] {
            turned.pointer_mut(at).unwrap().as_array_mut().unwrap().reverse();
        }
        for l in turned["limits"].as_array_mut().unwrap() {
            if let Some(o) = l.get_mut("objects") {
                o.as_array_mut().unwrap().reverse();
            }
        }
        let mut ids = vec![];
        for q in [p, &turned] {
            let got = go(LAYOUT_SOLVE, &[q]).unwrap();
            assert_eq!(got["status"], want["status"], "{id}");
            assert_eq!(got["open"], *want.get("open").unwrap_or(&Value::Null), "{id}");
            let grid = &got["effort"]["baseline"];
            assert_eq!(grid["feasible"], want["feasible"], "{id}");
            if want["status"] == "alternatives" {
                assert_eq!(grid["complete"], true, "{id}");
                assert_eq!(grid["bestLoss"].as_f64(), want["best"].as_f64(), "{id}");
                let as_moves = |l: &Value| {
                    let one = |m: &Value| json!([m[0], m[1].as_f64(), m[2].as_f64()]).to_string();
                    let mut m: Vec<String> = l.as_array().unwrap().iter().map(one).collect();
                    m.sort();
                    m.join(" ")
                };
                let mut paper: Vec<String> = list(want, "moves").iter().map(as_moves).collect();
                paper.sort();
                assert_eq!(layouts(&got), paper, "{id}");
            } else {
                assert!(list(&got, "alternatives").is_empty(), "{id}");
                let conflicts: Vec<Value> = list(&got, "conflicts")
                    .iter()
                    .map(|c| {
                        let mut ids: Vec<&str> = list(c, "ids").iter().map(|i| i.as_str().unwrap()).collect();
                        ids.sort_unstable();
                        json!([c["limit"], ids])
                    })
                    .collect();
                assert_eq!(Value::from(conflicts), want["conflicts"], "{id}");
            }
            ids.push(list(&got, "alternatives").iter().map(|a| a["id"].clone()).collect::<Vec<_>>());
        }
        // Equally good layouts too come in the order of their ids.
        assert_eq!(ids[0], ids[1], "{id}");
    }
}

/// An id that was permitted for one question says nothing about another one, also if somebody corrects the digest.
#[test]
fn an_id_from_another_question_is_checked_again() {
    let corpus: Value = serde_json::from_str(CORPUS).unwrap();
    let case = |id: &str| list(&corpus, "layouts").iter().find(|c| c["id"] == id).unwrap()["problem"].clone();
    let first = case("target");
    let solved = go(LAYOUT_SOLVE, &[&first]).unwrap();
    let a = &solved["alternatives"][0];
    let order = |problem: &Value| json!({ "problem": problem, "order": [{ "id": a["id"], "moves": a["moves"] }] });
    assert_eq!(go(LAYOUT_CONFIRM, &[&first, &order(&solved["problem"])]).unwrap()["order"][0]["id"], a["id"]);

    let change = |at: &str, v: Value| {
        let mut p = first.clone();
        *p.pointer_mut(at).unwrap() = v;
        p
    };
    let mut later = change("/revision", json!(2));
    *later.pointer_mut("/scene/revision").unwrap() = json!(2);
    let mut drawn = first.clone();
    drawn["scene"]["solids"][0]["measured"] = json!(false);
    // The box moves to 1 m from the column. In each of these, that is no longer permitted.
    let refused = [
        ("more distance", "box-column (TOO_CLOSE)", change("/limits/0/minM", json!(1.001))),
        ("less reach", "freedom:box (TOO_FAR)", change("/freedoms/0/maxMoveM", json!(5))),
        (
            "smaller zone",
            "freedom:box (LEAVES_ZONE)",
            change("/freedoms/0/zone", json!([[0, 0], [5, 0], [5, 7], [0, 7]])),
        ),
        ("locked", "lock:box (MAY_NOT_MOVE)", change("/scene/solids/1/locked", json!(true))),
        ("no freedom", NO_LAYOUT, change("/freedoms", json!([]))),
        (
            "larger column",
            "box-column (TOO_CLOSE)",
            change("/scene/solids/0/outline", json!([[3, 3], [4.5, 3], [4.5, 4], [3, 4]])),
        ),
        ("size not measured", "no-overlap (UNKNOWN), box-column (UNKNOWN)", drawn),
    ];
    let digest = |p: &Value| go(LAYOUT_SOLVE, &[p]).unwrap()["problem"].clone();
    for (what, why, p) in refused {
        assert_eq!(go(LAYOUT_CONFIRM, &[&p, &order(&solved["problem"])]), Err("STALE".into()), "{what}");
        assert_eq!(go(LAYOUT_CONFIRM, &[&p, &order(&digest(&p))]), Err("NOT_FOUND".into()), "{what}");
        let id = a["id"].as_str().unwrap();
        let text = if why == NO_LAYOUT { format!("{id:?} {why}") } else { format!("{id} is not permitted: {why}") };
        assert_eq!(reason(&p, &order(&digest(&p))), text, "{what}");
    }
    for p in [case("target-moved"), later.clone()] {
        assert_eq!(go(LAYOUT_CONFIRM, &[&p, &order(&solved["problem"])]), Err("STALE".into()));
    }
    // The scene went on and the asker did not notice.
    later["revision"] = json!(1);
    assert_eq!(go(LAYOUT_SOLVE, &[&later]).unwrap()["status"], "stale");
    let now = go(LAYOUT_CONFIRM, &[&later, &order(&digest(&later))]);
    assert_eq!(now, Err("STALE".into()));
}
