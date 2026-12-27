#![allow(
    clippy::unwrap_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    reason = "a test may stop at once"
)]
use std::time::Instant;

use sceno_retrieval::gate::{evidence, lead};
use sceno_retrieval::lexical::{Lexical, Tuning};
use sceno_retrieval::names::Names;
use sceno_retrieval::protocol::Server;
use sceno_retrieval::vector::{Vectors, dot};
use sceno_retrieval::words::{comments, proper_names, stems};
use sceno_retrieval::{Document, Glossary, Refused};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

fn doc(id: &str, path: &str, name: &str, note: &str, text: &str) -> Document {
    let s = str::to_owned;
    Document {
        id: s(id),
        path: s(path),
        name: s(name),
        kind: s("function"),
        note: s(note),
        header: String::new(),
        text: s(text),
    }
}
/// Numbers that look random and are the same on every run.
struct Dice(u64);
impl Dice {
    fn next(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 40) as f32 / 16_777_216.0 - 0.5
    }
    fn unit(&mut self, dimension: usize) -> Vec<f32> {
        let v: Vec<f32> = (0..dimension).map(|_| self.next()).collect();
        let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
        v.iter().map(|x| x / n).collect()
    }
}

#[test]
fn the_nearest_vectors_are_those_of_a_full_sort() {
    let (mut dice, dimension, n) = (Dice(7), 37, 3000);
    let rows: Vec<Vec<f32>> = (0..n).map(|_| dice.unit(dimension)).collect();
    // Document numbers run against the order of the vectors.
    let of: Vec<u32> = (0..n as u32).rev().collect();
    let held = Vectors::new(dimension, rows.concat(), of.clone(), n).unwrap();
    for _ in 0..50 {
        let q = dice.unit(dimension);
        let mut want: Vec<(f64, u32)> = rows
            .iter()
            .zip(&of)
            .map(|(v, d)| (v.iter().zip(&q).map(|(a, b)| f64::from(*a) * f64::from(*b)).sum(), *d))
            .collect();
        want.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
        let got = held.search(&q, 10, -1.0, || true).unwrap();
        assert_eq!(got.iter().map(|s| s.row).collect::<Vec<_>>(), want[..10].iter().map(|w| w.1).collect::<Vec<_>>());
        assert!(got.iter().zip(&want).all(|(g, w)| (g.score - w.0).abs() < 1e-6));
    }
}

#[test]
fn equal_vectors_come_in_the_order_of_their_documents() {
    let mut dice = Dice(3);
    let (v, other) = (dice.unit(16), dice.unit(16));
    let values = [other.clone(), v.clone(), v.clone(), v.clone(), v.clone()].concat();
    for of in [[4, 3, 2, 1, 0], [4, 0, 2, 1, 3]] {
        let got = Vectors::new(16, values.clone(), of.to_vec(), 5).unwrap().search(&v, 3, -1.0, || true).unwrap();
        assert_eq!(got.iter().map(|s| s.row).collect::<Vec<_>>(), [0, 1, 2]);
    }
}

#[test]
fn vectors_that_are_not_what_they_say() {
    let mut dice = Dice(5);
    let v = dice.unit(8);
    let with = |x: f32| [vec![x], v[1..].to_vec()].concat();
    let made = |d: usize, values: Vec<f32>, rows: Vec<u32>| Vectors::new(d, values, rows, 2).map(|_| ());
    assert_eq!(made(8, with(f32::NAN), vec![0]), Err(Refused("vector-not-normal")));
    assert_eq!(made(8, with(f32::INFINITY), vec![0]), Err(Refused("vector-not-normal")));
    assert_eq!(made(8, vec![0.0; 8], vec![0]), Err(Refused("vector-not-normal")));
    for (d, values, rows) in [
        (8, v.clone(), vec![2]),
        (7, v.clone(), vec![0]),
        (0, vec![], vec![]),
        (8, [v.clone(), v.clone()].concat(), vec![1, 1]),
    ] {
        assert_eq!(made(d, values, rows), Err(Refused("vector-shape")));
    }
    let held = Vectors::new(8, v.clone(), vec![0], 1).unwrap();
    assert_eq!(held.search(&v[..7], 1, -1.0, || true), Err(Refused("vector-shape")));
    assert_eq!(held.search(&with(f32::NAN), 1, -1.0, || true), Err(Refused("vector-not-normal")));
    assert_eq!(held.search(&v, 1, -1.0, || false), Err(Refused("cancelled")));
    assert!(held.search(&v.iter().map(|x| -x).collect::<Vec<_>>(), 1, 0.5, || true).unwrap().is_empty());
}

#[test]
fn dot_adds_every_place_once() {
    for n in 0..40 {
        let a: Vec<f32> = (0..n).map(|i| i as f32).collect();
        assert_eq!(dot(&a, &vec![1.0; n]), a.iter().sum::<f32>());
    }
}

fn corpus() -> Vec<Document> {
    vec![
        doc(
            "a",
            "shared/graph.ts",
            "SceneGraph",
            "Holds the objects of a scene.",
            "class SceneGraph {\n  commit(batch) {\n    // Rejects a batch that is older than the scene.\n  }\n}",
        ),
        doc("b", "shared/graph.ts", "commitBatch", "", "function commitBatch(g) { g.commit(1); }"),
        doc(
            "c",
            "worker/export.py",
            "write_package",
            "Writes the export package.",
            "def write_package(path):\n    pass",
        ),
        doc("d", "worker/other.py", "write_package", "", "def write_package(path):\n    pass"),
    ]
}

#[test]
fn a_member_of_a_class_that_is_listed_whole_gives_the_class() {
    let documents = corpus();
    let names = Names::build(&documents);
    let find = |q: &str| (names.find(&documents, q).rows, names.find(&documents, q).unknown);
    assert_eq!(find("What does SceneGraph.commit reject?"), (vec![0], 0));
    assert_eq!(find("What does SceneGraph.rollback do?"), (vec![], 1));
    assert_eq!(find("shared/graph.ts#commitBatch and `write_package`"), (vec![1, 2, 3], 0));
    assert_eq!(find("worker/other.py#write_package"), (vec![3], 0));
    assert_eq!(find("Who calls hologramLamp?"), (vec![], 1));
    assert_eq!(find("the export package of a scene. Really."), (vec![], 0));
}

#[test]
fn evidence_says_what_is_missing() {
    let documents = corpus();
    let glossary =
        Glossary { ideas: vec![vec!["package".into(), "bundle".into()]], everyday: vec!["yesterday".into()] };
    let lexical = Lexical::build(&documents, &glossary);
    let about = |q: &str| {
        let (hits, support) = lexical.search(q, 5, Tuning::NATIVE);
        evidence(&lexical, q, &hits.iter().map(|s| s.row).collect::<Vec<_>>(), support, lead(&hits))
    };
    let whole = about("export package");
    assert!(whole.held > 0.99 && whole.gap == 0.0 && whole.unknown == 0 && whole.asked == 2);
    let synonym = about("export bundle");
    assert!(synonym.held < whole.held && synonym.literal < synonym.held && synonym.unknown == 0);
    let strange = about("yesterday export hologram PayPal");
    // hologram, pay and pal, and PayPal once more as a whole name.
    assert_eq!((strange.asked, strange.unknown), (4, 4));
    assert!(strange.gap > 0.0 && strange.held < whole.held);
    let none = about("");
    assert_eq!((none.asked, none.held), (0, 0.0));
    assert!(!none.support.is_nan());
}

#[test]
fn words_are_taken_apart_as_on_the_other_side() {
    assert_eq!(
        stems("moveLamps GLBFile policies ＷＩＤＥ über_größe the"),
        ["mov", "lamp", "glb", "fil", "policy", "wid", "über", "größe"]
    );
    assert_eq!(proper_names("PayPal and WebGPU, not SAML or Lamp; PayPal"), ["paypal", "webgpu"]);
}

#[test]
fn a_hash_comment_keeps_what_stands_before_a_star_or_an_address() {
    let text = "def f(a):\n    # The width of a * b, see https://example.test/x\n    return a  // 2";
    assert_eq!(comments(text), " The width of a * b, see https://example.test/x  2");
    assert_eq!(comments("  // one * two\n  * three"), " one * two  three");
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}
/// Announces the digest of the bytes, unless a test gave another one.
fn talk(lines: &[(Value, Vec<u8>)]) -> Vec<Value> {
    let mut input = vec![];
    for (v, bytes) in lines {
        let mut v = v.clone();
        for key in ["vector", "vectors"] {
            if v[key].is_object() && v[key]["sha256"].is_null() {
                v[key]["sha256"] = json!(sha256(bytes));
            }
        }
        input.extend(serde_json::to_vec(&v).unwrap());
        input.push(b'\n');
        input.extend(bytes);
    }
    let mut out = vec![];
    Server::default().serve(&mut input.as_slice(), &mut out).unwrap();
    String::from_utf8(out).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect()
}
fn claim(principal: &str, epoch: u64) -> Value {
    json!({"scope": principal, "project": "p", "principal": principal, "commit": "c", "epoch": epoch})
}
fn open(principal: &str, epoch: u64, ids: &[&str]) -> Value {
    let documents: Vec<Value> = corpus().iter().filter(|d| ids.contains(&d.id.as_str())).map(|d| json!({"id": d.id, "path": d.path, "name": d.name, "kind": d.kind, "note": d.note, "header": d.header, "text": d.text})).collect();
    json!({"op": "open", "claim": claim(principal, epoch), "glossary": {"ideas": [], "everyday": []}, "documents": documents, "vectors": null})
}
fn ask(principal: &str, epoch: u64, text: &str) -> Value {
    json!({"op": "search", "claim": claim(principal, epoch), "text": text, "limit": 5, "judged": 5, "vector": null, "least": null})
}

#[test]
fn a_scope_answers_only_to_its_own_claim() {
    let mut stranger = ask("me", 1, "export");
    stranger["claim"]["principal"] = json!("you");
    let got = talk(&[
        (open("me", 1, &["a", "b", "c"]), vec![]),
        (ask("me", 1, "export package"), vec![]),
        (stranger, vec![]),
        (ask("nobody", 1, "export"), vec![]),
        (open("me", 1, &["a"]), vec![]),
        (json!({"op": "revoke", "project": "p", "epoch": 2}), vec![]),
        (ask("me", 1, "export package"), vec![]),
        (open("me", 1, &["a"]), vec![]),
    ]);
    assert_eq!(got[1]["hits"][0]["id"], "c");
    let codes: Vec<&Value> = got.iter().map(|g| &g["code"]).collect();
    assert_eq!(
        codes[2..],
        [
            &json!("no-such-scope"),
            &json!("no-such-scope"),
            &json!("scope-exists"),
            &Value::Null,
            &json!("no-such-scope"),
            &json!("stale-epoch")
        ]
    );
}

#[test]
fn a_document_that_was_not_sent_changes_nothing() {
    let q = "write the export package of hologramLamp";
    let small = talk(&[(open("me", 1, &["a", "b"]), vec![]), (ask("me", 1, q), vec![])]);
    // Another principal has more. Neither sees the other.
    let both = talk(&[
        (open("you", 1, &["a", "b", "c", "d"]), vec![]),
        (open("me", 1, &["b", "a"]), vec![]),
        (ask("me", 1, q), vec![]),
    ]);
    assert_eq!(small[1], both[2]);
}

#[test]
fn vectors_belong_to_one_encoder() {
    let mut dice = Dice(9);
    let (v, w) = (dice.unit(4), dice.unit(4));
    let raw = |v: &[f32]| v.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>();
    let with = |documents: &[&str]| {
        let mut o = open("me", 1, &["a", "b", "c"]);
        o["vectors"] = json!({"encoder": "e1", "dimension": 4, "documents": documents});
        o
    };
    let near = |encoder: &str| {
        let mut q = ask("me", 1, "zzz");
        q["vector"] = json!({"encoder": encoder, "dimension": 4});
        q
    };
    let both = [raw(&v), raw(&w)].concat();
    let got = talk(&[
        (with(&["b", "a"]), both.clone()),
        (near("e1"), raw(&w)),
        (near("e2"), raw(&w)),
        (near("e1"), raw(&[f32::NAN; 4])),
        (ask("me", 1, "export"), vec![]),
    ]);
    assert_eq!((&got[0]["vectors"], &got[1]["hits"][0]["id"]), (&json!(2), &json!("a")));
    // The nearest vector is no evidence: nothing of the question is held.
    assert_eq!(got[1]["evidence"]["held"], json!(0.0));
    assert_eq!(
        (&got[2]["code"], &got[3]["code"], &got[4]["ok"]),
        (&json!("vector-of-another-encoder"), &json!("vector-not-normal"), &json!(true))
    );
    // A changed byte would be another order and no error. The channel goes on.
    let mut changed = both.clone();
    changed[0] ^= 1;
    let mut opened = with(&["b", "a"]);
    opened["vectors"]["sha256"] = json!(sha256(&both));
    let mut asked = near("e1");
    asked["vector"]["sha256"] = json!(sha256(&raw(&v)));
    let got = talk(&[(opened, changed), (with(&["b", "a"]), both.clone()), (asked, raw(&w)), (near("e1"), raw(&w))]);
    assert_eq!((&got[0]["code"], &got[2]["code"]), (&json!("vector-digest"), &json!("vector-digest")));
    assert_eq!((&got[1]["ok"], &got[3]["ok"]), (&json!(true), &json!(true)));
    let denied = talk(&[(with(&["b", "d"]), both.clone()), (ask("me", 1, "export"), vec![])]);
    assert_eq!(
        (&denied[0]["code"], &denied[1]["code"]),
        (&json!("vector-of-unknown-document"), &json!("no-such-scope"))
    );
    let short = talk(&[(with(&["b", "a"]), raw(&v))]);
    assert_eq!(short[0]["code"], "truncated");
}

#[test]
fn lines_that_are_no_request_end_the_channel() {
    let mut extra = ask("me", 1, "a");
    extra["note"] = json!(1);
    for line in [json!({"op": "shell"}), json!([]), extra, json!({"op": "open"})] {
        assert_eq!(
            talk(&[(line, vec![]), (json!({"op": "hello"}), vec![])]),
            [json!({"ok": false, "code": "malformed-request"})]
        );
    }
    let mut far = ask("me", 1, "a");
    far["limit"] = json!(0);
    assert_eq!(talk(&[(open("me", 1, &["a"]), vec![]), (far, vec![])])[1]["code"], "invalid-question");
}

/// Prints the time of exact search: `cargo test --release -p sceno-retrieval -- --ignored --nocapture exact_search`
#[test]
#[ignore = "a measurement, not a check"]
fn exact_search_time() {
    let mut dice = Dice(11);
    for (n, dimension) in [(9_000, 384), (9_000, 1024), (50_000, 384), (100_000, 384), (100_000, 1024)] {
        let values: Vec<f32> = (0..n).flat_map(|_| dice.unit(dimension)).collect();
        let t = Instant::now();
        let held = Vectors::new(dimension, values, (0..n as u32).collect(), n).unwrap();
        let build = t.elapsed();
        let mut times: Vec<f64> = (0..100)
            .map(|_| {
                let q = dice.unit(dimension);
                let t = Instant::now();
                assert_eq!(held.search(&q, 50, -1.0, || true).unwrap().len(), 50);
                t.elapsed().as_secs_f64() * 1000.0
            })
            .collect();
        times.sort_by(f64::total_cmp);
        println!(
            "{n} x {dimension}: checked in {build:.0?}, p50 {:.1} ms, p95 {:.1} ms, {} MB",
            times[50],
            times[95],
            n * dimension * 4 / 1_000_000
        );
    }
}
