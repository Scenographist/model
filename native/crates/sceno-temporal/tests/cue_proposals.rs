//! Proposed cue times (#342). The expected order and wall times were worked out in exact fractions of a second by
//! `scripts/check-cue-proposals.py`, which shares nothing with this crate.
#![allow(clippy::unwrap_used, reason = "a test may stop")]

use sceno_temporal::Refusal;
use sceno_temporal::clock::{
    Rate, Rounding, TICKS_PER_SECOND, V1_PER_V2, V2_TICKS_PER_SECOND, to_tick, v1_to_v2, v2_to_v1,
};
use sceno_temporal::cues::{Command, Cue, Score, play};
use serde_json::Value;

fn expected() -> Value {
    serde_json::from_str(include_str!("../../../../contracts/evaluation/cue-proposals/expected.v1.json")).unwrap()
}

/// What fires, with every cue `late` ticks later than proposed.
fn fired(row: &Value, late: u64) -> Vec<(u64, String)> {
    let n = |v: &Value| v.as_u64().unwrap();
    // This clock has no end of a show. A cue there or later never fires in the product.
    let cues = row["cues"].as_array().unwrap().iter().filter(|c| n(&c[1]) < n(&row["duration"]));
    let cues = cues.map(|c| Cue {
        id: c[0].as_str().unwrap().into(),
        target: "stage".into(),
        at: n(&c[1]) + late,
        length: 0,
        order: c[2].as_i64().unwrap(),
    });
    let score = Score::new(cues.collect()).unwrap();
    let commands = row["commands"].as_array().unwrap().iter();
    let commands: Vec<_> = commands
        .map(|c| {
            let what = match c[1].as_str().unwrap() {
                "play" => Command::Play,
                "pause" => Command::Pause,
                _ => Command::Seek(n(&c[2])),
            };
            (n(&c[0]), what)
        })
        .collect();
    let out = play(&score, &commands, n(&row["until"]), 1000).unwrap();
    out.iter().map(|f| (f.wall, score.cues()[f.cue].id.clone())).collect()
}

#[test]
fn proposed_cues_fire_when_the_fractions_say() {
    let all = expected();
    let rows = all["replays"].as_array().unwrap();
    assert!(rows.len() >= 10);
    for row in rows {
        let want: Vec<(u64, String)> = serde_json::from_value(row["fired"].clone()).unwrap();
        assert_eq!(fired(row, 0), want, "{} on {}", row["case"], row["clock"]);
        assert_ne!(fired(row, 1), want, "one tick has to be seen");
    }
}

#[test]
fn frames_start_on_the_tick_that_the_fractions_give() {
    let all = expected();
    let rows = all["frames"].as_array().unwrap();
    assert!(rows.iter().any(|r| r[4].is_null()));
    for row in rows {
        let n = |i: usize| row[i].as_u64().unwrap();
        let rate = Rate::new(n(2).try_into().unwrap(), n(3).try_into().unwrap()).unwrap();
        let fine = to_tick(n(1), rate, Rounding::Exact).unwrap();
        if n(0) == TICKS_PER_SECOND {
            assert_eq!(fine, n(4));
        } else {
            assert_eq!(n(0), V2_TICKS_PER_SECOND);
            let want = row[4].as_u64().ok_or(Refusal::Inexact);
            assert_eq!(v1_to_v2(fine, Rounding::Exact), want);
            // Taking ticks of one clock for ticks of the other is an error of 14,700 times.
            assert!(want.is_err() || v2_to_v1(n(4)).unwrap() == n(4) * V1_PER_V2 && fine != n(4));
        }
    }
}
