//! What the reports of cue proposals (#342) say about order, both clocks and firing, played by this crate.
//! Python wrote the vectors with exact fractions, and the product's own code agrees with them.
#![allow(clippy::unwrap_used, reason = "a test may stop")]

use std::collections::BTreeMap;

use sceno_temporal::clock::{Rate, Rounding, V1_PER_V2, from_tick, v1_to_v2, v2_to_v1};
use sceno_temporal::cues::{Command, Cue, Score, play};
use serde_json::Value;

fn vectors() -> Value {
    let text = include_str!("../../../../contracts/evaluation/cue-proposals/vectors.v1.json");
    serde_json::from_str(text).unwrap()
}
/// Ticks of the first clock.
fn up(tick: u64, version: u64) -> u64 {
    if version == 2 { v2_to_v1(tick).unwrap() } else { tick }
}
/// The cues of a score with some times replaced. `timed` leaves out those that wait for a visitor or a person.
fn cues(score: &Value, version: u64, retime: &BTreeMap<String, u64>, timed: bool) -> Score {
    let listed = score["cues"].as_array().unwrap().iter().filter(|c| !timed || c["trigger"]["type"] == "time");
    let read = listed.map(|c| {
        let id = c["id"].as_str().unwrap().to_owned();
        let trigger = &c["trigger"];
        let at = retime.get(&id).copied().or(trigger["at"].as_u64()).or(trigger["after"].as_u64()).unwrap();
        let end = c["changes"][0]["points"].as_array().unwrap().last().unwrap()["at"].as_u64().unwrap();
        let target = c["changes"][0]["trackId"].as_str().unwrap().to_owned();
        Cue { id, target, at: up(at, version), length: up(end, version), order: c["order"].as_i64().unwrap() }
    });
    Score::new(read.collect()).unwrap()
}

#[test]
fn reports_and_crate_agree_on_order_and_firing() {
    let v = vectors();
    let (mut played, mut rows) = (0, 0);
    for row in v["rows"].as_array().unwrap() {
        let version = row["version"].as_u64().unwrap();
        let retime: BTreeMap<String, u64> =
            serde_json::from_value::<Vec<(String, u64)>>(row["retime"].clone()).unwrap().into_iter().collect();
        let score = &v["scores"][version.to_string()];
        let order: Vec<String> = cues(score, version, &retime, false).cues().iter().map(|c| c.id.clone()).collect();
        assert_eq!(order, serde_json::from_value::<Vec<String>>(row["order"].clone()).unwrap(), "{}", row["case"]);
        rows += 1;
        let Ok(want) = serde_json::from_value::<Vec<(u64, String)>>(row["fired"].clone()) else { continue };
        let second = up(if version == 2 { 48_000 } else { 705_600_000 }, version);
        let commands: Vec<(u64, Command)> = serde_json::from_value::<Vec<(u64, String, u64)>>(v["commands"].clone())
            .unwrap()
            .into_iter()
            .map(|(at, what, to)| {
                let command = match what.as_str() {
                    "play" => Command::Play,
                    "pause" => Command::Pause,
                    _ => Command::Seek(to * second),
                };
                (at * second, command)
            })
            .collect();
        let timed = cues(score, version, &retime, true);
        let fired = play(&timed, &commands, v["until"].as_u64().unwrap() * second, 1_000).unwrap();
        let got: Vec<(u64, String)> = fired.iter().map(|f| (f.wall, timed.cues()[f.cue].id.clone())).collect();
        let want: Vec<(u64, String)> = want.into_iter().map(|(at, id)| (up(at, version), id)).collect();
        assert_eq!(got, want, "{} on clock {version}", row["case"]);
        played += 1;
    }
    assert!(rows >= 25 && played >= 20, "{rows} rows, {played} played");
}

#[test]
fn both_clocks_give_one_time_and_one_frame() {
    let v = vectors();
    let mut shared = BTreeMap::new();
    for row in v["rows"].as_array().unwrap() {
        let version = row["version"].as_u64().unwrap();
        for entry in row["timecodes"].as_array().unwrap() {
            let tick = up(entry[0].as_u64().unwrap(), version);
            let frame = from_tick(tick, Rate::new(25, 1).unwrap(), Rounding::Floor).unwrap();
            let (seconds, rest) = (frame / 25, frame % 25);
            let code = format!("{:02}:{:02}:{:02}:{rest:02}", seconds / 3600, seconds / 60 % 60, seconds % 60);
            assert_eq!(entry[1], code.as_str());
            let exact = from_tick(tick, Rate::new(25, 1).unwrap(), Rounding::Exact).is_ok();
            assert_eq!(entry[2].as_bool().unwrap(), exact, "{tick}");
        }
        for (cue, tick) in serde_json::from_value::<Vec<(String, u64)>>(row["retime"].clone()).unwrap() {
            shared.entry((row["case"].to_string(), cue)).or_insert_with(Vec::new).push((version, tick));
        }
    }
    let both: Vec<_> = shared.values().filter(|times| times.len() == 2).collect();
    assert!(both.len() >= 12, "{}", both.len());
    for times in both {
        assert_eq!(v1_to_v2(times[0].1, Rounding::Exact).unwrap(), times[1].1);
        assert_eq!(times[1].1 * V1_PER_V2, times[0].1);
    }
}
