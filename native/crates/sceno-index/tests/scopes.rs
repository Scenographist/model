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
    for path in ["../a.py", "/a.py", "a//b.py", "a.txt", "a"] {
        let v = t.ask(
            json!({ "op": "need", "project": "p", "epoch": 1, "files": [{ "path": path, "blob": "0".repeat(40) }] }),
        );
        assert_eq!(v["ok"], false, "{path}");
    }
    assert_eq!(
        t.put("p", 1, "a.ts", "x")["code"],
        "unsupported-language",
        "a script is only taken with what was found in it"
    );
    for line in ["", "null\n", "{}\n", "{\"op\":\"hello\",\"x\":1}\n", "\u{0}\n", "{\"op\":\"exec\"}\n"] {
        let hello = json!({ "op": "hello" });
        let answers = t.raw(format!("{line}{hello}\n").as_bytes());
        if !line.is_empty() {
            assert_eq!(answers, [json!({ "ok": false, "code": "invalid-request" })], "nothing after it is read");
        }
    }
    let whole = json!({ "op": "hello" }).to_string();
    assert_eq!(
        t.raw(whole.as_bytes()),
        [json!({ "ok": false, "code": "invalid-request" })],
        "a line without its end may be a part of one"
    );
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

/// `line kind name -> status target` of what one file says.
fn said(t: &mut Talk, c: &Value, path: &str, kinds: &[&str]) -> Vec<String> {
    let all = t.ask(json!({ "op": "list", "claim": c, "from": 0, "limit": 5000 }));
    let names: std::collections::HashMap<String, String> = all["symbols"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["id"].to_string(),
                format!("{}#{}:{}", s["path"].as_str().unwrap(), s["name"].as_str().unwrap(), s["nameLine"]),
            )
        })
        .collect();
    let v = t.ask(json!({ "op": "outgoing", "claim": c, "path": path, "limit": 5000 }));
    v["relations"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| kinds.contains(&r["kind"].as_str().unwrap()))
        .map(|r| {
            let to = names.get(&r["symbol"].to_string()).cloned();
            let to = to.or_else(|| r["path"].as_str().map(str::to_owned));
            format!(
                "{} {} {}",
                r["line"],
                r["name"].as_str().or(r["module"].as_str()).unwrap_or("-"),
                to.unwrap_or_else(|| r["status"].as_str().unwrap().to_owned())
            )
        })
        .collect()
}
const CALL: [&str; 1] = ["call"];

#[test]
fn a_foreign_key_means_the_table_that_has_the_name_in_the_end() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    t.open(&c, &[
        ("m/migrations/1.sql", "CREATE TABLE child (p REFERENCES parent(id), q REFERENCES gone(id), r REFERENCES parent(absent));\nCREATE TABLE parent (id);\nCREATE TABLE gone (id);\nCREATE VIEW v AS SELECT * FROM parent;\nCREATE TABLE IF NOT EXISTS parent (other REFERENCES gone(id));\nCREATE INDEX i ON parent(id);\n"),
        ("m/migrations/2.sql", "CREATE TABLE next (id2);\nDROP TABLE parent;\nALTER TABLE next RENAME TO parent;\nALTER TABLE parent RENAME COLUMN id2 TO id;\nDROP TABLE gone;\n"),
        ("n/migrations/1.sql", "CREATE TABLE gone (id);\n"),
    ]);
    let first = "m/migrations/1.sql";
    assert_eq!(
        said(&mut t, &c, first, &["references", "reads"]),
        [
            "1 parent m/migrations/2.sql#next:1",
            "1 parent.id m/migrations/2.sql#next.id2:1",
            "1 gone unknown",
            "1 gone.id unknown",
            "1 parent m/migrations/2.sql#next:1",
            "1 parent.absent unknown",
            "4 parent m/migrations/2.sql#next:1",
            "5 gone unknown",
            "5 gone.id unknown",
        ],
        "the table of another folder is another database, and a statement that did nothing says nothing"
    );
    assert_eq!(
        said(&mut t, &c, first, &["index-on"]),
        ["6 parent m/migrations/1.sql#parent:2", "6 parent.id m/migrations/1.sql#parent.id:2"],
        "an index hangs on the table it was made for"
    );
    let next = t.ask(lookup(&c, "next"))["symbols"][0].clone();
    assert_eq!(
        (&next["renamedTo"], &next["renamedAt"]),
        (&json!("parent"), &json!({ "path": "m/migrations/2.sql", "line": 3 }))
    );
    let column = t.ask(lookup(&c, "next.id2"))["symbols"][0].clone();
    assert_eq!((&column["renamedTo"], &column["renamedAt"]["line"]), (&json!("parent.id"), &json!(4)));
}

#[test]
fn a_query_resolves_only_when_one_table_can_be_meant() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    let sql = [
        (
            "m/migrations/1.sql",
            "CREATE TABLE one (id);\nCREATE TABLE two (id);\nCREATE TABLE old (id);\nDROP TABLE old;\nCREATE TABLE was (id);\nALTER TABLE was RENAME TO now;\nCREATE TABLE own (id);\n",
        ),
        ("n/migrations/1.sql", "CREATE TABLE two (id);\n"),
        ("broken/migrations/1.sql", "CREATE TABLE half (id);\nCREATE TABEL x;\n"),
    ];
    let py = (
        "q.py",
        "a = 'SELECT 1 FROM One'\nb = 'SELECT 1 FROM two'\nc = 'SELECT 1 FROM old'\nd = 'SELECT 1 FROM was'\ne = 'SELECT 1 FROM now'\nf = 'SELECT 1 FROM half'\ng = 'CREATE TABLE own (x)'\nh = 'SELECT 1 FROM own'\n",
    );
    let all: Vec<_> = sql.into_iter().chain([py]).collect();
    t.open(&c, &all);
    assert_eq!(
        said(&mut t, &c, "q.py", &["reads"]),
        [
            "1 One m/migrations/1.sql#one:1",
            "2 two ambiguous",
            "3 old unknown",
            "4 was unknown",
            "5 now m/migrations/1.sql#was:5",
            "6 half ambiguous",
            "8 own ambiguous"
        ]
    );
    // Without the right to read the schema nothing tells that it is there.
    let (guest, never) = (claim("g", "p", "guest", 1), claim("h", "p", "guest", 1));
    t.ask(json!({ "op": "open", "claim": guest, "files": entries(&[py]) }));
    let none = said(&mut t, &guest, "q.py", &["reads"]);
    assert!(none.iter().all(|s| s.ends_with(" unknown") || s == "8 own ambiguous"), "{none:?}");
    let mut other = Talk::new();
    other.open(&never, &[py]);
    assert_eq!(none, said(&mut other, &never, "q.py", &["reads"]));
}

#[test]
fn methods_of_self_resolve_where_no_other_class_can_answer() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    t.open(&c, &[
        ("base.py", "class Base:\n    def up(self): self.up2()\n    def up2(self): pass\n    def low(self): pass\n"),
        ("a.py", "from base import Base\nclass A(Base):\n    def f(self):\n        self.g()\n        self.up()\n        self.low()\n        self.none()\n        self.kept()\n    def g(self): pass\n    def kept(self): pass\n    @classmethod\n    def k(cls): cls.g()\n    @staticmethod\n    def s(self): self.g()\n    @odd\n    def o(self): self.g()\n    def r(self):\n        self = other()\n        self.g()\n    def i(self):\n        def inner(): self.g()\n        return lambda self: self.g()\nclass B(A):\n    def low(self): pass\nx.kept = 1\n"),
        ("two.py", "from base import Base\nfrom somewhere import Q\nclass M(Base, Q):\n    def f(self): self.up(); self.own()\n    def own(self): pass\nclass O(Q):\n    def f(self): self.up()\n"),
    ]);
    assert_eq!(
        said(&mut t, &c, "a.py", &CALL),
        ["4 A.g a.py#A.g:9", "5 A.up base.py#Base.up:2", "6 A.low ambiguous", "12 A.g a.py#A.g:9", "21 A.g a.py#A.g:9"]
    );
    assert_eq!(said(&mut t, &c, "base.py", &CALL), ["2 Base.up2 base.py#Base.up2:3"]);
    assert_eq!(
        said(&mut t, &c, "two.py", &CALL),
        ["4 M.own two.py#M.own:5"],
        "a second base that nobody can read may come first"
    );
}

#[test]
fn objects_made_in_the_same_scope_have_the_methods_of_their_class() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    t.open(&c, &[
        ("k.py", "class K:\n    def m(self): pass\nclass N:\n    def __new__(cls): return 1\n    def m(self): pass\nclass T(metaclass=X):\n    def m(self): pass\n@wraps\nclass D:\n    def m(self): pass\ndef make(): return K()\nclass P:\n    @property\n    def p(self): pass\nif x:\n    class P: pass\n"),
        ("use.py", "import k\nfrom k import K, N, T, D, make, P\ndef a():\n    x = K()\n    x.m()\ndef b():\n    x = k.K()\n    x.m()\ndef c(p):\n    x = K()\n    if p: x = N()\n    x.m()\ndef d(x):\n    x = K()\n    x.m()\ndef e():\n    x = N(); x.m()\n    y = T(); y.m()\n    z = D(); z.m()\n    w = make(); w.m()\n    v = P(); v.p()\n    u = K(); u.nothing()\ndef f():\n    r = K()\n    del r\n    r.m()\n"),
    ]);
    let methods: Vec<_> =
        said(&mut t, &c, "use.py", &CALL).into_iter().filter(|s| s.contains(".m ") || s.contains(".p ")).collect();
    assert_eq!(methods, ["5 K.m k.py#K.m:2", "8 K.m k.py#K.m:2"]);
}

#[test]
fn a_name_that_changes_hands_is_followed_or_left_open() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    t.open(&c, &[
        ("pk/__init__.py", "from .deep import f\nfrom .deep import g as h\nfrom . import deep\nfrom .loop import z\n"),
        ("pk/deep.py", "def f(): pass\ndef g(): pass\ndef two(): pass\ntwo = 1\ndef glob(): pass\ndef change():\n    global glob\n    glob = 1\nglob()\n"),
        ("pk/loop.py", "from . import z\n"),
        ("u.py", "from pk import f, h, z, deep\nfrom pk.deep import two\nf()\nh()\nz()\ndeep.g()\ntwo()\n"),
    ]);
    assert_eq!(
        said(&mut t, &c, "u.py", &CALL),
        ["3 f pk/deep.py#f:1", "4 h pk/deep.py#g:2", "5 z unknown", "6 deep.g pk/deep.py#g:2", "7 two ambiguous"]
    );
    assert!(said(&mut t, &c, "pk/deep.py", &CALL).is_empty(), "a function may have put another value there");
}

#[test]
fn tests_are_the_test_files_that_name_a_declaration() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    let files = [
        ("lib.py", "def f(): pass\ndef g(): f()\n"),
        ("test_lib.py", "import lib\nfrom lib import f\ndef test_f(): f()\n"),
        ("lib_test.py", "from lib import g\n"),
        ("tests/helper.py", "from lib import f\n"),
    ];
    t.open(&c, &files);
    let id = |t: &mut Talk, c: &Value, name: &str| t.ask(lookup(c, name))["symbols"][0]["id"].clone();
    let f = id(&mut t, &c, "f");
    let ask = |t: &mut Talk, c: &Value, id: &Value, limit: usize| {
        t.ask(json!({ "op": "tests", "claim": c, "id": id, "limit": limit }))
    };
    let short = |v: &Value| -> Vec<String> {
        v.as_array()
            .unwrap()
            .iter()
            .map(|r| format!("{}:{} {}", r["path"].as_str().unwrap(), r["line"], r["kind"].as_str().unwrap()))
            .collect()
    };
    let all = ask(&mut t, &c, &f, 9);
    assert_eq!(short(&all["names"]), ["test_lib.py:2 import", "test_lib.py:3 call"], "a helper is no test by its name");
    assert_eq!((short(&all["modules"]), &all["truncated"]), (vec!["test_lib.py:1 import".to_owned()], &json!(false)));
    let one = ask(&mut t, &c, &f, 1);
    assert_eq!((short(&one["names"]).len(), &one["truncated"]), (1, &json!(true)));
    assert_eq!(ask(&mut t, &c, &json!("n_none"), 9)["code"], "unknown-symbol");
    assert_eq!(ask(&mut t, &c, &f, 0)["code"], "invalid-limit");
    let guest = claim("g", "p", "guest", 1);
    t.ask(json!({ "op": "open", "claim": guest, "files": entries(&files[..1]) }));
    let none = ask(&mut t, &guest, &f, 9);
    assert_eq!((&none["names"], &none["modules"]), (&json!([]), &json!([])));
}

/// Sends a script with what another parser found in it.
fn put_found(t: &mut Talk, path: &str, text: &str, found: Value) -> Value {
    let head = json!({ "op": "put-found", "project": "p", "epoch": 1, "path": path, "blob": blob_id(text.as_bytes()), "bytes": text.len(), "found": found, "partial": false });
    t.raw(format!("{head}\n{text}{}\n", json!({ "op": "hello" })).as_bytes()).remove(0)
}

#[test]
fn a_script_brings_its_strings_and_paths() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    let sql = "CREATE TABLE jobs (id);\n";
    let text = "q(`é SELECT`, `SELECT ${x}\n FROM jobs`); spawn('run.py');\n";
    let (a, b, hole) = (text.find("SELECT ${").unwrap(), text.find("`); spawn").unwrap(), text.find("${x}").unwrap());
    let at = text.find("'run.py'").unwrap();
    let path = |to: &str, from: &str| json!({ "as": "path", "at": at, "path": to, "from": from, "starts": true });
    let found = json!([
        { "as": "text", "parts": [[a, hole], null, [hole + 4, b]] },
        path("./run.py", "folder"), path("run.py", "anywhere"), path("s/other.py", "anywhere"),
        path("./no.py", "folder"), path("../../run.py", "folder"),
    ]);
    assert_eq!(put_found(&mut t, "s/a.ts", text, found)["ok"], true);
    let all = [("m/migrations/1.sql", sql), ("s/run.py", ""), ("run.py", ""), ("s/other.py", ""), ("s/a.ts", text)];
    for (p, s) in &all[..4] {
        t.put("p", 1, p, s);
    }
    assert_eq!(t.ask(json!({ "op": "open", "claim": c, "files": entries(&all) }))["ok"], true);
    assert_eq!(
        said(&mut t, &c, "s/a.ts", &["reads", "starts", "path"]),
        [
            "2 jobs m/migrations/1.sql#jobs:1",
            "2 ./run.py s/run.py",
            "2 run.py ambiguous",
            "2 s/other.py s/other.py",
            "2 ./no.py unknown",
            "2 ../../run.py unknown"
        ]
    );
}

#[test]
fn places_that_do_not_fit_the_script_are_refused() {
    let text = "'SELECT é FROM t'";
    let part = |a: usize, b: usize| json!([{ "as": "text", "parts": [[a, b]] }]);
    for (found, ok) in [
        (part(1, text.len() - 1), true),
        (part(1, text.len() + 1), false),
        (part(5, 2), false),
        (json!([{ "as": "text", "parts": [[5, 7], [1, 3]] }]), false),
        (json!([{ "as": "path", "at": 999, "path": "./a.py", "from": "folder", "starts": false }]), false),
        (json!([{ "as": "path", "at": 1, "path": "a".repeat(5000), "from": "folder", "starts": false }]), false),
    ] {
        // One that is held already is not read again.
        let mut t = Talk::new();
        assert_eq!(put_found(&mut t, "a.ts", text, found.clone())["ok"], ok, "{found}");
    }
    assert_eq!(put_found(&mut Talk::new(), "a.py", "x", json!([]))["ok"], false, "Python is read here");
}

#[test]
fn a_run_with_too_many_drops_ends_without_an_answer() {
    let (mut t, c) = (Talk::new(), claim("a", "p", "me", 1));
    let many = |f: &dyn Fn(usize) -> String| (0..4000).map(f).collect::<String>();
    let files: Vec<(String, String)> = (0..6)
        .map(|n| {
            let text = many(&|i| {
                format!("CREATE TABLE t{n}_{i} (a REFERENCES k(id));\nALTER TABLE t{n}_{i} RENAME TO u{n}_{i};\n")
            });
            (format!("m/migrations/{n}.sql"), text)
        })
        .collect();
    let files: Vec<(&str, &str)> = files.iter().map(|(p, t)| (p.as_str(), t.as_str())).collect();
    let started = std::time::Instant::now();
    t.open(&c, &files);
    assert!(started.elapsed().as_secs() < 60, "{:?}", started.elapsed());
    assert_eq!(t.ask(lookup(&c, "t0_1"))["symbols"][0]["dropped"], json!(null));
}
