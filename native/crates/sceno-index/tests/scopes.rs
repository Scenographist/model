#![allow(clippy::unwrap_used, clippy::panic, reason = "a test that stops has failed")]
use std::io::Cursor;

use sceno_index::protocol::Server;
use sceno_index::store::blob_id;
use serde_json::{Value, json};

const COMMIT: &str = "0123456789012345678901234567890123456789";
struct Talk(Server);
impl Talk {
    fn new() -> Self {
        Self(Server::default())
    }
    fn raw(&mut self, input: &[u8]) -> Vec<Value> {
        let mut out = vec![];
        self.0.serve(&mut Cursor::new(input), &mut out).unwrap();
        out.split(|b| *b == b'\n').filter(|l| !l.is_empty()).map(|l| serde_json::from_slice(l).unwrap()).collect()
    }
    fn ask(&mut self, request: Value) -> Value {
        self.raw(format!("{request}\n").as_bytes()).remove(0)
    }
    fn put(&mut self, project: &str, epoch: u64, path: &str, text: &str) -> Value {
        let head = json!({ "op": "put", "project": project, "epoch": epoch, "path": path, "blob": blob_id(text.as_bytes()), "bytes": text.len() });
        self.raw(format!("{head}\n{text}").as_bytes()).remove(0)
    }
    fn open(&mut self, claim: &Value, files: &[(&str, &str)]) -> Value {
        for (p, t) in files {
            assert_eq!(
                self.put(claim["project"].as_str().unwrap(), claim["epoch"].as_u64().unwrap(), p, t)["ok"],
                true
            );
        }
        self.ask(json!({ "op": "open", "claim": claim, "files": entries(files) }))
    }
}
fn entries(files: &[(&str, &str)]) -> Value {
    files.iter().map(|(p, t)| json!({ "path": p, "blob": blob_id(t.as_bytes()) })).collect()
}
fn claim(scope: &str, project: &str, principal: &str, epoch: u64) -> Value {
    json!({ "scope": scope, "project": project, "principal": principal, "commit": COMMIT, "epoch": epoch })
}
fn lookup(claim: &Value, name: &str) -> Value {
    json!({ "op": "lookup", "claim": claim, "name": name, "limit": 50 })
}
fn found(v: &Value) -> Vec<String> {
    v["symbols"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| format!("{}#{}", s["path"].as_str().unwrap(), s["name"].as_str().unwrap()))
        .collect()
}

const FILES: [(&str, &str); 4] = [
    (
        "gpu/run.py",
        "from lib.mesh import weld\nfrom lib import secret\nimport numpy\ndef main():\n    weld()\n    secret.key()\n    numpy.zeros()\n",
    ),
    ("gpu/lib/mesh.py", "def weld(): pass\n"),
    ("gpu/lib/secret.py", "def key(): pass\n"),
    ("gpu/lib/__init__.py", ""),
];

#[test]
fn finds_across_files_and_follows_references() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    assert_eq!(t.open(&c, &FILES)["ok"], true);
    let weld = t.ask(lookup(&c, "weld"));
    assert_eq!(found(&weld), ["gpu/lib/mesh.py#weld"]);
    let refs = t.ask(json!({ "op": "references", "claim": c, "id": weld["symbols"][0]["id"], "limit": 10 }));
    assert_eq!(
        refs["references"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| (r["kind"].as_str().unwrap(), r["line"].as_u64().unwrap()))
            .collect::<Vec<_>>(),
        [("import", 1), ("call", 5)]
    );
    let at = t.ask(json!({ "op": "at", "claim": c, "path": "gpu/run.py", "line": 6 }));
    assert_eq!(at["symbol"]["name"], "main");
}

#[test]
fn a_denied_file_looks_like_a_missing_one() {
    let mut t = Talk::new();
    let (all, some, never) =
        (claim("all", "p", "owner", 1), claim("some", "p", "guest", 1), claim("never", "p", "guest", 1));
    t.open(&all, &FILES);
    let allowed: Vec<_> = FILES.iter().filter(|(p, _)| !p.contains("secret")).copied().collect();
    let shown = t.ask(json!({ "op": "open", "claim": some, "files": entries(&allowed) }));
    // The same project, had the file never existed.
    let mut other = Talk::new();
    let clean = other.open(&never, &allowed);
    assert_eq!(shown["languages"], clean["languages"], "the counts say nothing about it");
    for request in [
        json!({ "op": "outgoing", "path": "gpu/run.py", "limit": 50 }),
        json!({ "op": "lookup", "name": "key", "limit": 5 }),
        json!({ "op": "list", "from": 0, "limit": 500 }),
        json!({ "op": "outgoing", "path": "gpu/lib/secret.py", "limit": 5 }),
        json!({ "op": "at", "path": "gpu/lib/secret.py", "line": 1 }),
    ] {
        let (mut a, mut b) = (request.clone(), request);
        a["claim"] = some.clone();
        b["claim"] = never.clone();
        assert_eq!(t.ask(a), other.ask(b));
    }
    let id = t.ask(lookup(&all, "key"))["symbols"][0]["id"].clone();
    let denied = t.ask(json!({ "op": "references", "claim": some, "id": id, "limit": 5 }));
    assert_eq!(denied, t.ask(json!({ "op": "references", "claim": some, "id": "n_none", "limit": 5 })));
}

#[test]
fn only_the_claim_that_opened_a_scope_may_ask_it() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    t.open(&c, &FILES);
    for (key, value) in [
        ("scope", json!("b")),
        ("project", json!("q")),
        ("principal", json!("you")),
        ("commit", json!("f".repeat(40))),
        ("epoch", json!(2)),
        ("epoch", json!(0)),
    ] {
        let mut wrong = c.clone();
        wrong[key] = value;
        assert_eq!(t.ask(lookup(&wrong, "weld")), json!({ "ok": false, "code": "no-such-scope" }), "{key}");
    }
    assert_eq!(t.ask(lookup(&c, "weld"))["ok"], true);
}

#[test]
fn a_new_epoch_removes_everything_of_the_project_only() {
    let mut t = Talk::new();
    let (p, q) = (claim("a", "p", "me", 1), claim("b", "q", "me", 1));
    t.open(&p, &FILES);
    t.open(&q, &FILES);
    assert_eq!(t.ask(json!({ "op": "revoke", "project": "p", "epoch": 2 }))["held"], 4);
    assert_eq!(t.ask(lookup(&p, "weld"))["code"], "no-such-scope");
    assert_eq!(t.ask(lookup(&q, "weld"))["ok"], true);
    assert_eq!(t.ask(json!({ "op": "revoke", "project": "p", "epoch": 2 }))["code"], "stale-epoch");
    assert_eq!(t.put("p", 1, "a.py", "x = 1\n")["code"], "stale-epoch");
    assert_eq!(
        t.ask(json!({ "op": "open", "claim": claim("c", "p", "me", 2), "files": entries(&FILES) }))["code"],
        "blob-not-sent"
    );
}

#[test]
fn a_second_commit_parses_only_what_changed_and_keeps_the_ids() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    assert_eq!(t.open(&c, &FILES)["parsed"], 4);
    let mut next = FILES;
    next[1].1 = "# moved down\ndef weld(): return 1\n";
    let need = t.ask(json!({ "op": "need", "project": "p", "epoch": 1, "files": entries(&next) }));
    assert_eq!(need["need"], json!([1]));
    let mut c2 = claim("b", "p", "me", 1);
    c2["commit"] = json!("a".repeat(40));
    assert_eq!(t.open(&c2, &next)["parsed"], 5);
    let (old, new) = (t.ask(lookup(&c, "weld")), t.ask(lookup(&c2, "weld")));
    assert_eq!(old["symbols"][0]["id"], new["symbols"][0]["id"]);
    assert_ne!(old["symbols"][0]["digest"], new["symbols"][0]["digest"]);
    assert_eq!((old["symbols"][0]["startLine"].as_u64(), new["symbols"][0]["startLine"].as_u64()), (Some(1), Some(2)));
}

#[test]
fn several_of_one_name_are_all_given() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    t.open(
        &c,
        &[
            ("a/x.py", "def f(): pass\nif 1:\n    def f(): pass\nf()\n"),
            ("b/x.py", "def f(): pass\n"),
            ("c.py", "import x\n"),
        ],
    );
    let all = t.ask(lookup(&c, "f"));
    assert_eq!(found(&all), ["a/x.py#f", "a/x.py#f", "b/x.py#f"]);
    let ids: std::collections::HashSet<_> =
        all["symbols"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert_eq!(ids.len(), 3);
    let cut = t.ask(json!({ "op": "lookup", "claim": c, "name": "f", "limit": 2 }));
    assert_eq!((found(&cut).len(), &cut["truncated"]), (2, &json!(true)));
    let out = t.ask(json!({ "op": "outgoing", "claim": c, "path": "a/x.py", "limit": 9 }));
    assert_eq!(out["relations"][0]["status"], "ambiguous");
}

#[test]
fn migrations_run_in_order() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    t.open(&c, &[
        ("db/migrations/1.sql", "CREATE TABLE jobs (id, old, gone, FOREIGN KEY (id) REFERENCES later(id));\nCREATE INDEX i ON jobs(id);\nCREATE TABLE later(id);\n"),
        ("db/migrations/2.sql", "CREATE TABLE jobs_next (id, state);\nDROP TABLE jobs;\nALTER TABLE jobs_next RENAME TO jobs;\nALTER TABLE Jobs ADD COLUMN extra TEXT;\nALTER TABLE jobs RENAME COLUMN state TO status;\nALTER TABLE jobs DROP COLUMN id;\nCREATE TABLE IF NOT EXISTS later(other);\n"),
        ("db/other.sql", "CREATE TABLE jobs (id);\n"),
    ]);
    let all = t.ask(json!({ "op": "list", "claim": c, "from": 0, "limit": 50 }));
    let state = |name: &str| {
        all["symbols"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|s| s["name"] == name)
            .map(|s| (s["dropped"].as_bool(), s["renamedTo"].as_str().map(str::to_owned)))
            .collect::<Vec<_>>()
    };
    assert_eq!(state("jobs"), [(Some(true), None), (None, None)]);
    assert_eq!((state("i"), state("jobs.gone")), (vec![(Some(true), None)], vec![(Some(true), None)]));
    assert_eq!(state("jobs_next"), [(Some(false), Some("jobs".into()))]);
    assert_eq!(state("jobs_next.state"), [(Some(false), Some("jobs.status".into()))]);
    assert_eq!(
        (state("jobs_next.id"), state("Jobs.extra")),
        (vec![(Some(true), None)], vec![(Some(false), Some("jobs.extra".into()))])
    );
    assert_eq!(state("later"), [(Some(false), None), (Some(true), None)]);
    let live = t.ask(json!({ "op": "lookup", "claim": c, "name": "jobs", "path": "db/migrations/2.sql", "limit": 5 }));
    assert_eq!(found(&live), ["db/migrations/2.sql#jobs_next"], "it is found by the name it has now");
}

#[test]
fn a_migration_that_cannot_be_read_leaves_the_others_open() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    t.open(
        &c,
        &[
            ("m/migrations/1.sql", "CREATE TABLE a (id);\nCREATE TABLE b (id);\nDROP TABLE b;\n"),
            ("m/migrations/2.sql", "CREATE TABLE ( ;\n"),
            ("m/migrations/3.sql", "CREATE TABLE d (id);\n"),
            ("n/migrations/1.sql", "CREATE TABLE a (id);\n"),
        ],
    );
    let mut dropped = |name: &str| {
        let v = t.ask(lookup(&c, name));
        v["symbols"].as_array().unwrap().iter().map(|s| s["dropped"].as_bool()).collect::<Vec<_>>()
    };
    assert_eq!([dropped("a"), dropped("b"), dropped("d")], [vec![None, Some(false)], vec![Some(true)], vec![None]]);
}

#[test]
fn a_caller_that_never_closes_takes_room_from_its_own_project() {
    let mut t = Talk::new();
    let (quiet, first) = (claim("quiet", "other", "you", 1), claim("s0", "p", "me", 1));
    t.open(&quiet, &[("a.py", "x = 1\n")]);
    for i in 0..70 {
        assert_eq!(t.open(&claim(&format!("s{i}"), "p", "me", 1), &[("a.py", "x = 1\n")])["ok"], true);
    }
    assert_eq!(found(&t.ask(lookup(&quiet, "x"))).len(), 1);
    assert_eq!(t.ask(lookup(&first, "x"))["code"], "no-such-scope");
    assert_eq!(found(&t.ask(lookup(&claim("s69", "p", "me", 1), "x"))).len(), 1);
}

#[test]
fn python_modules_beside_a_package_member_are_not_on_the_path() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    t.open(
        &c,
        &[
            ("pk/__init__.py", ""),
            ("pk/json.py", "def dumps(): pass\n"),
            ("pk/a.py", "import json\nfrom .json import dumps\nfrom pk.json import dumps\njson.dumps()\n"),
        ],
    );
    let v = t.ask(json!({ "op": "outgoing", "claim": c, "path": "pk/a.py", "limit": 9 }));
    let status: Vec<_> = v["relations"].as_array().unwrap().iter().map(|r| r["status"].as_str().unwrap()).collect();
    assert_eq!(status, ["unknown", "resolved", "resolved", "unknown"]);
}

#[test]
fn rust_paths_start_at_the_inline_module_they_stand_in() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    let geo = "pub fn area() {}\npub mod mesh;\nmod tests {\n use super::area;\n use super::mesh::Mesh;\n use super::super::top;\n fn own() {}\n use self::own;\n mod deep { use super::own; use super::super::area; use super::super::super::super::x; use crate::top; }\n use super::*;\n}\n";
    t.open(
        &c,
        &[("s/lib.rs", "pub mod geo;\npub fn top() {}\n"), ("s/geo.rs", geo), ("s/geo/mesh.rs", "pub struct Mesh;\n")],
    );
    let ids: std::collections::HashMap<String, String> = t
        .ask(json!({ "op": "list", "claim": c, "from": 0, "limit": 50 }))["symbols"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| (s["id"].to_string(), format!("{}#{}", s["path"].as_str().unwrap(), s["name"].as_str().unwrap())))
        .collect();
    let v = t.ask(json!({ "op": "outgoing", "claim": c, "path": "s/geo.rs", "limit": 20 }));
    let to: Vec<_> = v["relations"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["kind"] == "use")
        .map(|r| ids.get(&r["symbol"].to_string()).cloned().unwrap_or_else(|| r["path"].as_str().unwrap_or("-").into()))
        .collect();
    let (area, own, top) = ("s/geo.rs#area", "s/geo.rs#tests::own", "s/lib.rs#top");
    assert_eq!(to, [area, "s/geo/mesh.rs#Mesh", top, own, own, area, "-", top, "s/geo.rs"]);
}

#[test]
fn rust_modules_and_includes_resolve_to_files() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    t.open(
        &c,
        &[
            ("n/src/lib.rs", "mod geo;\nuse crate::geo::mesh::Mesh;\nuse geo::area;\nuse std::fs;\n"),
            ("n/src/geo.rs", "pub mod mesh;\npub fn area() {}\nuse super::geo;\n"),
            ("n/src/geo/mesh.rs", "pub struct Mesh;\nuse super::area;\n"),
            ("n/a/x.cpp", "#include \"../b/y.h\"\n#include <vector>\n#include \"../../../../etc/passwd.h\"\n"),
            ("n/b/y.h", "int y;\n"),
        ],
    );
    let mut targets = |path: &str| {
        t.ask(json!({ "op": "outgoing", "claim": c, "path": path, "limit": 9 }))["relations"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| {
                format!(
                    "{} {} {}",
                    r["status"].as_str().unwrap(),
                    r["path"].as_str().unwrap_or("-"),
                    r["symbol"].is_string()
                )
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(
        targets("n/src/lib.rs"),
        [
            "resolved n/src/geo.rs false",
            "resolved n/src/geo/mesh.rs true",
            "resolved n/src/geo.rs true",
            "unknown - false"
        ]
    );
    assert_eq!(targets("n/src/geo/mesh.rs"), ["resolved n/src/geo.rs true"]);
    assert_eq!(targets("n/a/x.cpp"), ["resolved n/b/y.h false", "unknown - false", "unknown - false"]);
}

#[test]
fn refuses_what_does_not_fit() {
    let mut t = Talk::new();
    let bad = json!({ "op": "put", "project": "p", "epoch": 1, "path": "a.py", "blob": "0".repeat(40), "bytes": 6 });
    // The bytes of a refused blob are read, so the next request is still a request.
    let answers = t.raw(format!("{bad}\nx = 1\n{}\n", json!({ "op": "hello" })).as_bytes());
    assert_eq!((answers[0]["code"].as_str(), answers[1]["ok"].as_bool()), (Some("blob-mismatch"), Some(true)));
    for path in ["../a.py", "/a.py", "a//b.py", "a.ts", "a"] {
        let v = t.ask(
            json!({ "op": "need", "project": "p", "epoch": 1, "files": [{ "path": path, "blob": "0".repeat(40) }] }),
        );
        assert_eq!(v["ok"], false, "{path}");
    }
    for line in ["", "null\n", "{}\n", "{\"op\":\"hello\",\"x\":1}\n", "\u{0}\n", "{\"op\":\"exec\"}\n"] {
        let hello = json!({ "op": "hello" });
        let answers = t.raw(format!("{line}{hello}\n").as_bytes());
        if !line.is_empty() {
            assert_eq!(answers, [json!({ "ok": false, "code": "invalid-request" })], "nothing after it is read");
        }
    }
    let huge =
        json!({ "op": "put", "project": "p", "epoch": 1, "path": "a.py", "blob": "0".repeat(40), "bytes": u32::MAX });
    assert_eq!(t.raw(format!("{huge}\n{{}}\n").as_bytes()), [json!({ "ok": false, "code": "fatal-too-many-bytes" })]);
    let c = claim("a", "p", "me", 1);
    t.open(&c, &FILES);
    assert_eq!(t.ask(json!({ "op": "open", "claim": c, "files": [] }))["code"], "scope-not-free");
    assert_eq!(t.ask(json!({ "op": "lookup", "claim": c, "name": "x", "limit": 0 }))["code"], "invalid-limit");
    let twice = [("a.py", "x = 1\n"), ("a.py", "x = 1\n")];
    assert_eq!(t.open(&claim("d", "p", "me", 1), &twice)["code"], "duplicate-path");
}
