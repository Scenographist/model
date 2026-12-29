//! Damaged columns of a scene get an answer or a refusal, and never stop the program.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_ffi::frame::{DONE, Frame, Kind, REFUSED, Section};
use sceno_ffi::ops::{SCENE_ASK, SCENE_CHANGES, SCENE_SIGHT, answer};
use sceno_types::Limits;

fn u32s(tag: u32, xs: &[u32]) -> Section {
    Section { tag, kind: Kind::U32, bytes: xs.iter().flat_map(|x| x.to_le_bytes()).collect() }
}
fn scene() -> Vec<Section> {
    let digest = "ab".repeat(32);
    let texts = ["p", "s", &digest, "a", "b", "box", "cue"];
    let mut end = 0;
    let ends: Vec<u32> = texts
        .iter()
        .map(|t| {
            end += t.len() as u32;
            end
        })
        .collect();
    let none = u32::MAX;
    let place = |x: f64| [x, 0.0, 0.0, 10.0, 20.0, 30.0, 1.0, 1.0, 1.0, 1.0, 2.0, 3.0];
    let questions: Vec<u32> = (1..=15).flat_map(|k| [k, if k == 14 { 6 } else { 4 }, 3]).collect();
    vec![
        Section::text(10, &texts.concat()),
        u32s(11, &ends),
        u32s(12, &[0, 1, 2, 2, 0, 1, 2, 2]),
        Section::u64s(13, &[3, 3, 0, 0]),
        u32s(14, &[3, 5, none, none, 31, 4, 5, 3, none, 31]),
        Section::f64s(15, &[place(0.0), place(5.0)].concat()),
        u32s(16, &[3, none]),
        Section::f64s(17, &[30.0, 5.0, 0.0, 0.0]),
        u32s(18, &[4]),
        Section::f64s(19, &[36.0, 24.0, 50.0]),
        u32s(20, &[6, 1, 0, 1]),
        Section::u64s(21, &[48_000]),
        u32s(22, &[4]),
        u32s(23, &questions),
        // One rule about both boxes and one about the first.
        u32s(24, &[6, 0, 3, 4, 5, 1, 3, none]),
        Section::f64s(25, &[4.0, 1.0]),
    ]
}
fn go(sections: Vec<Section>) -> Frame {
    answer(&Frame { what: SCENE_ASK, id: 1, steps: 100_000, sections }, &Limits::MAX)
}
#[test]
fn the_whole_scene_is_answered() {
    let a = go(scene());
    assert_eq!(a.what, DONE);
    let rows = &a.section(4).unwrap().bytes;
    assert_eq!(rows.len(), 15 * 20);
    let refused = rows.chunks(20).filter(|r| r[0] == 0).count();
    assert_eq!(refused, 0, "every question has a fact");
}
#[test]
fn damaged_columns_never_stop_the_program() {
    damage(scene, SCENE_ASK, 60_000);
}
/// Two revisions of the scene above: without the questions, and with the later sections 100 higher.
fn two() -> Vec<Section> {
    let one = |later: bool| {
        scene().into_iter().filter(|s| s.tag != 23).map(move |mut s| {
            if later && s.tag == 13 {
                s = Section::u64s(13, &[4, 4, 0, 0]);
            }
            s.tag += if later { 100 } else { 0 };
            s
        })
    };
    one(false).chain(one(true)).collect()
}
#[test]
fn damaged_revisions_never_stop_the_program() {
    let a = answer(&Frame { what: SCENE_CHANGES, id: 1, steps: 100_000, sections: two() }, &Limits::MAX);
    let text = a.section(1).unwrap().as_text().unwrap();
    assert!(a.what == DONE && text.contains(r#""changes":[]"#), "{text}");
    damage(two, SCENE_CHANGES, 60_000);
}
/// The scene above without its questions, and one line through both boxes.
fn lines() -> Vec<Section> {
    let asked = r#"{"statements":[{"about":"object","id":"a","optics":"clear","basis":"authored","record":"r"},
        {"about":"object","id":"b","optics":"opaque","basis":"measured","record":"r"}],
        "lines":[{"from":[-4,0,0],"to":[9,0,0],"ends":[]},{"from":[-4,0,0],"to":[9,0,0],"ends":["b"]}]}"#;
    let mut all: Vec<_> = scene().into_iter().filter(|s| s.tag != 23).collect();
    all.push(Section::text(26, asked));
    all
}
#[test]
fn damaged_lines_never_stop_the_program() {
    let a = answer(&Frame { what: SCENE_SIGHT, id: 1, steps: 100_000, sections: lines() }, &Limits::MAX);
    let text = a.section(1).unwrap().as_text().unwrap();
    assert!(a.what == DONE && text.contains(r#""verdict":"occluded""#), "{text}");
    assert!(text.contains(r#""verdict":"visible""#), "{text}");
    damage(lines, SCENE_SIGHT, 60_000);
}
fn damage(scene: fn() -> Vec<Section>, what: u32, times: usize) {
    let mut x = 224u64;
    let mut next = |n: usize| {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        (x % n as u64) as usize
    };
    let (mut done, mut refused) = (0, 0);
    for _ in 0..times {
        let mut s = scene();
        for _ in 0..=next(3) {
            let k = next(s.len());
            let n = s[k].bytes.len();
            if n < 8 {
                continue;
            }
            match next(5) {
                0 => s[k].bytes[next(n)] ^= 1 << next(8),
                1 => {
                    let size = s[k].kind.size();
                    let at = next(n / size) * size;
                    s[k].bytes[at..at + size].fill([0, 1, 255][next(3)]);
                }
                2 => s[k].bytes.truncate(next(n / 8) * 8),
                3 => {
                    let more = s[k].bytes.clone();
                    s[k].bytes.extend(more);
                }
                _ => {
                    // A whole number to another small one: another text, object or kind.
                    let size = s[k].kind.size();
                    let at = next(n / size) * size;
                    s[k].bytes[at] = next(12) as u8;
                }
            }
        }
        match answer(&Frame { what, id: 1, steps: 100_000, sections: s }, &Limits::MAX).what {
            DONE => done += 1,
            REFUSED => refused += 1,
            n => panic!("{n}"),
        }
    }
    assert!(done > 5_000 && refused > 5_000, "{done} answered, {refused} refused");
}

/// 2,000 objects of one kind whose name has a million bytes would need 2 GB.
#[test]
fn many_uses_of_one_long_text_are_refused() {
    let mut s = scene();
    let long = "k".repeat(1_000_000);
    let digest = "ab".repeat(32);
    let ids: Vec<String> = (0..2000).map(|i| format!("o{i}")).collect();
    let mut texts = vec!["p", "s", &digest, "a", "b", &long, "cue"];
    texts.extend(ids.iter().map(String::as_str));
    let mut end = 0;
    let ends: Vec<u32> = texts
        .iter()
        .map(|t| {
            end += t.len() as u32;
            end
        })
        .collect();
    let none = u32::MAX;
    let links: Vec<u32> = [3, 5, none, none, 31, 4, 5, 3, none, 31]
        .into_iter()
        .chain((0..2000).flat_map(|i| [7 + i, 5, none, none, 0]))
        .collect();
    s[0] = Section::text(10, &texts.concat());
    s[1] = u32s(11, &ends);
    s[4] = u32s(14, &links);
    s[5] = Section::f64s(15, &vec![1.0; 12 * 2002]);
    let a = go(s);
    assert_eq!((a.what, a.section(1).unwrap().as_text().unwrap()), (REFUSED, "LIMIT_EXCEEDED"));
}
