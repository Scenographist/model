#![allow(clippy::unwrap_used, clippy::panic, reason = "a test that stops has failed")]
use sceno_index::Language::{self, *};
use sceno_index::extract::{Extract, State, extract};

fn read(language: Language, text: &str) -> Extract {
    extract(language, text.as_bytes())
}
fn names(e: &Extract) -> Vec<(&str, &str)> {
    e.symbols.iter().map(|s| (s.kind, s.name.as_str())).collect()
}

#[test]
fn python_lists_what_each_scope_binds() {
    let e = read(
        Python,
        "import os\nA, (B, *C) = 1, (2, 3)\nif A:\n    D = 1\nelse:\n    D = 2\nfor i in B: pass\nwith open('x') as f, g() as (h, k): pass\ntry:\n    pass\nexcept E as err:\n    pass\nif (n := 3): pass\nx: int\no.attr = 1\nt[0] = 2\ntype V = int\n@dec\nclass K:\n    field = 1\n    def m(self):\n        local = 1\n        def inner(): pass\n    class In: pass\nasync def go(): pass\n",
    );
    assert_eq!(e.state, State::Complete);
    assert_eq!(
        names(&e),
        [
            ("class", "K"),
            ("function", "go"),
            ("variable", "A"),
            ("variable", "B"),
            ("variable", "C"),
            ("variable", "D"),
            ("variable", "i"),
            ("variable", "f"),
            ("variable", "h"),
            ("variable", "k"),
            ("variable", "n"),
            ("variable", "x"),
            ("variable", "V"),
            ("method", "K.m"),
            ("class", "K.In"),
            ("variable", "K.field"),
            ("function", "K.m.inner")
        ]
    );
    let k = &e.symbols[0];
    assert_eq!((k.start_line, k.name_line, k.end_line), (18, 19, 24), "the decorator belongs to the class");
}

#[test]
fn python_binds_calls_and_leaves_shadowed_ones_alone() {
    let e = read(
        Python,
        "from lib import f as g, h\nimport a.b\nimport q as z\ndef own(): pass\ndef user(h, *own2):\n    g(); h(); own(); a.b.c(); z.y(); unknown()\ndef again():\n    own = 1\n    own()\nx = lambda own: own()\nclass C:\n    def m(self): m()\n    def n(self): C.m(self)\n",
    );
    let calls: Vec<_> = e
        .relations
        .iter()
        .filter(|r| r.kind == "call")
        .map(|r| (r.module.as_deref(), r.name.as_deref().unwrap()))
        .collect();
    assert_eq!(calls, [(Some("lib"), "f"), (None, "own"), (Some("a.b"), "c"), (Some("q"), "y"), (None, "C.m")]);
    assert_eq!(e.unbound_calls, 5, "h is a parameter, own a local and a lambda's own, m and unknown are not bound");
}

#[test]
fn python_calls_in_headers_comprehensions_and_two_readings_of_a_name() {
    let calls = |text: &str| {
        let e = read(Python, text);
        let bound: Vec<_> = e.relations.iter().filter(|r| r.kind == "call").map(|r| r.name.clone().unwrap()).collect();
        (bound, e.unbound_calls)
    };
    let f = "def f(): pass\n";
    for (text, bound, unbound) in [
        ("[f() for f in x]\n", 0, 1),
        ("{f(): 1 for (a, f) in x if f.g()}\n", 0, 2),
        ("[f() for y in x]\nany(f() for _ in f())\n", 3, 1),
        ("k = lambda f=1, *a: f()\nk2 = lambda: f()\n", 1, 1),
        ("def g(a=f(), b: f() = 1) -> f(): pass\n", 3, 0),
        ("@f()\nclass A(f(), metaclass=f()): pass\n", 3, 0),
        ("f()()\n", 1, 1),
    ] {
        assert_eq!(calls(&format!("{f}{text}")), (vec!["f".to_owned(); bound], unbound), "{text}");
    }
    for text in [
        "try:\n    from a import g\nexcept ImportError:\n    from b import g\ng()\n",
        "try:\n    import a as g\nexcept ImportError:\n    import b as g\ng.x()\n",
        "try:\n    from a import g\nexcept ImportError:\n    def g(): pass\ng()\n",
    ] {
        assert_eq!(calls(text), (vec![], 1), "{text}");
    }
}

#[test]
fn comments_and_strings_declare_nothing() {
    for (language, text) in [
        (Python, "# def a(): pass\n'''\ndef b(): pass\n'''\n"),
        (Rust, "// fn a() {}\n/* struct B; */\nconst S: &str = \"fn c() {}\";"),
        (Wgsl, "// fn a() {}\n/* struct B {} */"),
        (Sql, "-- CREATE TABLE a(x);\n/* CREATE TABLE b(x); */\nINSERT INTO t VALUES ('CREATE TABLE c(x);');"),
        (Glsl, "// void a() {}\n"),
        (Cpp, "/* class A {}; */\n"),
        (Toml, "# a = 1\n"),
        (Yaml, "# a: 1\n"),
    ] {
        let found: Vec<_> = read(language, text).symbols.into_iter().map(|s| s.name).collect();
        assert_eq!(found, if language == Rust { vec!["S"] } else { vec![] }, "{language:?}");
    }
}

#[test]
fn rust_lists_items_with_their_containers() {
    let e = read(
        Rust,
        "#[derive(Debug)]\n#[repr(C)]\npub struct P<T>(T);\nimpl<T> P<T> { pub fn new() -> Self { todo!() } const N: u32 = 1; }\nimpl Drop for P<u8> { fn drop(&mut self) {} }\ntrait Q { type O; fn q(&self); }\nmod m { pub(crate) enum E { A } }\nmacro_rules! mac { () => {}; }\nextern \"C\" { fn ext(); }\nstatic X: u8 = 1;\nunion U { a: u8 }\nuse crate::{a::{self, b}, c as d, e::*};\nmod other;\n",
    );
    assert_eq!(e.state, State::Complete);
    assert_eq!(
        names(&e),
        [
            ("struct", "P"),
            ("method", "P::new"),
            ("constant", "P::N"),
            ("method", "P::drop"),
            ("trait", "Q"),
            ("type", "Q::O"),
            ("method", "Q::q"),
            ("module", "m"),
            ("enum", "m::E"),
            ("macro", "mac"),
            ("function", "ext"),
            ("static", "X"),
            ("union", "U"),
            ("module", "other")
        ]
    );
    assert_eq!((e.symbols[0].start_line, e.symbols[0].name_line), (1, 3), "attributes belong to the item");
    let uses: Vec<_> = e.relations.iter().filter(|r| r.kind == "use").map(|r| r.module.as_deref().unwrap()).collect();
    assert_eq!(uses, ["crate::a", "crate::a::b", "crate::c", "crate::e::*"]);
}

#[test]
fn shaders_and_cpp() {
    let w = read(
        Wgsl,
        "struct Light { p: vec3<f32>, }\nalias F = f32;\nconst N: u32 = 4u;\noverride scale: f32 = 1.0;\n@group(0) @binding(0) var<uniform> light: Light;\n@compute @workgroup_size(8)\nfn main() {}\n",
    );
    assert_eq!(w.state, State::Complete);
    assert_eq!(
        names(&w),
        [
            ("struct", "Light"),
            ("type", "F"),
            ("constant", "N"),
            ("constant", "scale"),
            ("variable", "light"),
            ("function", "main")
        ]
    );
    assert_eq!((w.symbols[5].start_line, w.symbols[5].name_line), (6, 7));
    let g = read(
        Glsl,
        "#define PI 3.14\n#define SQ(x) ((x)*(x))\nuniform mat4 mvp;\nlayout(std140) uniform Block { vec4 a; } blk;\nstruct S { vec3 p; };\nconst float K = 1.0, J = 2.0;\n#ifdef A\nfloat att(float d) { return d; }\n#endif\nvoid main() {}\n",
    );
    assert_eq!(
        names(&g),
        [
            ("macro", "PI"),
            ("macro", "SQ"),
            ("variable", "mvp"),
            ("block", "Block"),
            ("struct", "S"),
            ("variable", "K"),
            ("variable", "J"),
            ("function", "att"),
            ("function", "main")
        ]
    );
    let c = read(
        Cpp,
        "#include \"mesh.h\"\nnamespace geo { template <class T> struct Mesh { int n; void add(T t); }; int area(int a) { return a; } }\nint geo::Mesh<int>::add(int t) { return 1; }\nextern \"C\" { int api(void); }\nstatic int g = 1; using V = int; typedef int W; enum class E { A };\nclass Q { public: Q(); };\nQ::Q() {}\nstruct Fwd;\n",
    );
    assert_eq!(
        names(&c),
        [
            ("struct", "geo::Mesh"),
            ("method", "geo::Mesh::add"),
            ("function", "geo::area"),
            ("method", "geo::Mesh::add"),
            ("function", "api"),
            ("variable", "g"),
            ("type", "V"),
            ("type", "W"),
            ("enum", "E"),
            ("class", "Q"),
            ("method", "Q::Q"),
            ("method", "Q::Q")
        ]
    );
    assert_eq!(c.symbols[3].ordinal, 1, "the second of one name is told apart");
}

#[test]
fn configuration_gives_keys_and_no_values() {
    for (language, text, expected) in [
        (Json, "{\"a\": {\"b\": \"hunter2\", \"c\": {\"deep\": 1}}, \"d\": []}", vec!["a", "a.b", "a.c", "d"]),
        (Toml, "name = \"hunter2\"\n[a.b]\nk = 1\n[[c]]\nz = 2\n", vec!["name", "a.b", "a.b.k", "c", "c.z"]),
        (Yaml, "on:\n  push: hunter2\njobs:\n  build:\n    deep: x\n", vec!["on", "on.push", "jobs", "jobs.build"]),
        (
            Yaml,
            "db:\n  : hunter2\n? {k: hunter2}\n: hunter2\n? |\n  hunter2\n: 1\n&a \"b\": {: hunter2, c: 1}\n",
            vec!["db", "b", "b.c"],
        ),
    ] {
        let e = read(language, text);
        assert_eq!(e.symbols.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), expected);
        assert!(!serde_json::to_string(&e).unwrap().contains("hunter2"));
    }
}

#[test]
fn spans_are_exact_with_wide_characters_line_ends_and_a_byte_order_mark() {
    for text in [
        "é = '日本'\r\n\r\ndef lumière(x):\r\n    return '💡'\r\n",
        "\u{feff}é = '日本'\n\ndef lumière(x):\n    return '💡'\n",
    ] {
        let e = read(Python, text);
        assert_eq!(e.state, State::Complete);
        let f = e.symbols.iter().find(|s| s.name == "lumière").unwrap();
        assert!(
            text[f.start_byte..f.end_byte].starts_with("def lumière")
                && text[f.start_byte..f.end_byte].ends_with("'💡'")
        );
        assert_eq!((f.start_line, f.end_line), (3, 4));
        let v = e.symbols.iter().find(|s| s.name == "é").unwrap();
        assert_eq!(&text[v.start_byte..v.end_byte], "é = '日本'");
    }
    let sql = "-- naïve\r\nCREATE TABLE \"Lumière (é)\" (id INTEGER, -- a, b\r\n  name TEXT CHECK (name IN ('a,b', ')')), FOREIGN KEY (id) REFERENCES other(id));\r\n";
    let e = read(Sql, sql);
    assert_eq!(names(&e), [("table", "Lumière (é)"), ("column", "Lumière (é).id"), ("column", "Lumière (é).name")]);
    assert_eq!(&sql[e.symbols[2].start_byte..e.symbols[2].end_byte], "name TEXT CHECK (name IN ('a,b', ')'))");
    assert_eq!(e.symbols[2].start_line, 3);
}

#[test]
fn broken_syntax_is_said_and_nothing_is_guessed_from_it() {
    let e = read(Python, "def good(): pass\ndef broken(:\n    x = 1\n");
    assert_eq!(e.state, State::Partial);
    assert!(!e.error_lines.is_empty());
    assert!(names(&e).contains(&("function", "good")));
    let e = read(Sql, "CREATE TABLE a(x);\nCREATE TABEL b(x);\nCREATE TABLE c(x);\n");
    assert_eq!((e.state, names(&e)), (State::Partial, vec![("table", "a"), ("column", "a.x")]));
    assert_eq!(e.error_lines, [2]);
}

#[test]
fn hostile_input_ends_in_a_state() {
    assert_eq!(extract(Python, &[0xff, 0xfe, 0]).state, State::NotUtf8);
    assert_eq!(extract(Python, &vec![b' '; 1024 * 1024 + 1]).state, State::TooLarge);
    let many = |head: &str, n: usize, tail: &str| (0..n).map(|i| format!("{head}{i}")).collect::<Vec<_>>().join(tail);
    let deep = |open: &str, close: &str, n: usize| format!("{}{}", open.repeat(n), close.repeat(n));
    for (language, text) in [
        (Python, deep("(", ")", 200_000)),
        (Python, deep("[", "", 300_000)),
        (Json, deep("[", "]", 200_000)),
        (Json, "{\"a\":".repeat(100_000)),
        (Cpp, deep("namespace a {", "}", 20_000)),
        (Rust, deep("mod a {", "}", 20_000)),
        (Sql, format!("SELECT {}1{};", "(".repeat(50_000), ")".repeat(50_000))),
        (Yaml, deep("[", "]", 50_000)),
        (Wgsl, "fn ".repeat(100_000)),
        (Glsl, "#if 1\n".repeat(20_000)),
        (Python, (0..3000).map(|n| format!("{}def f():\n", " ".repeat(n % 1000))).collect()),
        (Sql, "\0\0;".into()),
        (Sql, "CREATE TABLE".into()),
        (Sql, "/*".into()),
        (Python, format!("{}a{} = 1\n", "[".repeat(120_000), "]".repeat(120_000))),
        (Python, format!("for {}a{} in x: pass\n", "(".repeat(120_000), ")".repeat(120_000))),
        (Yaml, deep("{", "}", 50_000)),
        (Python, format!("from {} import {}\n", "k".repeat(500_000), many("a", 20_000, ", "))),
        (Python, format!("class {}:\n    {} = 1\n", "K".repeat(20_000), many("a", 20_000, " = "))),
        (Python, format!("class {}:\n{}", "K".repeat(900), many("    def a", 19_000, "(): 0\n"))),
        (Python, format!("{} = 1\n", many("a", 100_000, ", "))),
        (Json, format!("{{\"{}\": {{{}:1}}}}", "k".repeat(500_000), many("\"a", 20_000, "\":1,") + "\"")),
        (Rust, format!("use {}::{{{}}};", "k".repeat(500_000), many("a", 20_000, ", "))),
        (Rust, format!("mod {} {{ {}; }}", "k".repeat(500_000), many("struct a", 20_000, "; "))),
        (Cpp, format!("namespace {} {{ {}; }}", "k".repeat(500_000), many("int a", 20_000, "; "))),
        (Sql, format!("CREATE TABLE {} ({});", "k".repeat(500_000), many("a", 1_900, ", "))),
        (Python, format!("x = {}a\n", "a + ".repeat(250_000))),
        (Python, format!("x = {}'SELECT 1 FROM t'\n", "a + ".repeat(200_000))),
        (Python, format!("x = 'SELECT * FROM t WHERE '{}\n", " + a".repeat(200_000))),
        (Python, format!("f({})\n", many("a", 100_000, ", "))),
        (Python, many("'SELECT 1 FROM t", 20_000, "'\n+") + "'"),
        (Python, format!("{}x = f'SELECT {{a}} FROM {{b}}'\n", many("def f", 15_000, "(): 0\n") + "(): 0\n")),
        (Python, format!("x = f'SELECT {}'\n", "{a}, ".repeat(100_000))),
        (Python, "f'SELECT {a} {a} {a} {a} {a} {a} {a} {a} FROM t'\n+x\n".repeat(15_000)),
        (Python, format!("a = __file__\n{}", many("open(a).parent.x", 30_000, "\n"))),
        (Python, format!("open(x{})\n", ".parent".repeat(120_000))),
        (Python, format!("{}\n{}", many("a", 20_000, " = b\n"), many("global a", 20_000, "\n"))),
        (Python, many("class A(B):\n def f(self): self.g()\n#", 15_000, "\n")),
        (Sql, many("CREATE TABLE t", 9_000, "(a REFERENCES t0(a));\n") + "(a);"),
        (Sql, format!("SELECT * FROM {};", many("t", 60_000, ", "))),
        (Sql, format!("CREATE VIEW v AS SELECT * FROM t{};", " JOIN (SELECT 1 FROM t)".repeat(20_000))),
        (Sql, format!("{}SELECT 1{};", "SELECT * FROM (".repeat(30_000), ")".repeat(30_000))),
        (Sql, String::new()),
    ] {
        let started = std::time::Instant::now();
        let e = extract(language, text.as_bytes());
        assert!(started.elapsed().as_secs() < 20, "{language:?} took {:?}", started.elapsed());
        assert!(e.symbols.len() <= 20_000);
        let kept: usize = e.symbols.iter().map(|s| s.name.len()).sum();
        assert!(kept <= 9 * 1024 * 1024, "{language:?} keeps {kept} bytes of names");
        assert!(e.symbols.iter().all(|s| s.name.len() <= 1_000));
    }
}

#[test]
fn every_cut_of_a_file_gives_spans_inside_it() {
    let sources = [
        (Python, "@d\nclass K:\n    é = 1\n    def m(self, a=(1, 2)): return f'{self.x!r}'\n"),
        (
            Python,
            "R = Path(__file__).parent\nq = f'SELECT é FROM {t} JOIN b' 'x\\n' + z\n(R / 'é.py').read_text()\nclass A(B):\n    def f(self): self.g(); x = A(); x.f()\n",
        ),
        (
            Sql,
            "CREATE VIEW \"é\" AS WITH c AS (SELECT * FROM a) SELECT * FROM c JOIN 'b'; CREATE INDEX i ON a(é COLLATE x); INSERT INTO [t] SELECT 1;",
        ),
        (Rust, "#[a] pub fn f<T: Q>(x: T) -> u8 { mod i { struct S; } 1 }"),
        (
            Sql,
            "CREATE TABLE \"t\" (a TEXT DEFAULT 'x,)', [b c] INT); ALTER TABLE t RENAME TO u; CREATE TRIGGER g AFTER INSERT ON u BEGIN DELETE FROM u; END;",
        ),
        (Wgsl, "@group(0) var<uniform> a: B; fn f(x: vec3<f32>) -> f32 { return x.y; }"),
        (Cpp, "template<class T> struct A { operator bool(); ~A(); int (*f)(int); }; int x[3] = {1};"),
        (Glsl, "layout(l=1) uniform B { vec4 a; } b; void main() { }"),
        (Yaml, "a: {b: 1}\n? c\n: d\n"),
        (Toml, "[a]\n\"b c\" = {d = 1}\n"),
        (Json, "{\"a\\\"b\": {\"c\": 1}}"),
    ];
    for (language, text) in sources {
        for cut in 0..=text.len() {
            let e = extract(language, &text.as_bytes()[..cut]);
            for s in &e.symbols {
                assert!(
                    s.start_byte <= s.end_byte && s.end_byte <= cut && 1 <= s.start_line && s.start_line <= s.end_line,
                    "{language:?} {cut} {s:?}"
                );
                assert!(s.parent.is_none_or(|p| p < e.symbols.len()));
            }
        }
    }
}

/// Kind, module and name of every relation of these kinds.
fn said(e: &Extract, kinds: &[&str]) -> Vec<String> {
    let of = |s: &Option<String>| s.clone().unwrap_or_else(|| "-".into());
    let all = e.relations.iter().filter(|r| kinds.contains(&r.kind));
    all.map(|r| format!("{}:{} {} {}", r.line, r.kind, of(&r.module), of(&r.name))).collect()
}

#[test]
fn sql_says_which_table_and_column_each_part_belongs_to() {
    let e = read(
        Sql,
        "CREATE TABLE a (id INTEGER, \"b id\" REFERENCES B(\"Id\"),\n x, y, FOREIGN KEY (x, y) REFERENCES c(p, q),\n FOREIGN KEY (x) REFERENCES d);\nCREATE INDEX i ON a(id, y COLLATE NOCASE DESC, lower(x));\nALTER TABLE a ADD COLUMN z REFERENCES e(id);\n",
    );
    assert_eq!(e.state, State::Complete);
    assert_eq!(
        said(&e, &["column-of"]),
        ["1:column-of - a", "1:column-of - a", "2:column-of - a", "2:column-of - a", "5:column-of - a"]
    );
    let mut keys: Vec<_> = e
        .relations
        .iter()
        .filter(|r| r.kind == "references")
        .map(|r| (e.symbols[r.within.unwrap()].name.as_str(), r.name.as_deref().unwrap()))
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            ("a", "c"),
            ("a", "d"),
            ("a.b id", "B"),
            ("a.b id", "B.Id"),
            ("a.x", "c.p"),
            ("a.y", "c.q"),
            ("a.z", "e"),
            ("a.z", "e.id")
        ],
        "a key without a list of columns names a table only"
    );
    assert_eq!(said(&e, &["index-on"]), ["4:index-on - a", "4:index-on - a.id", "4:index-on - a.y"]);
}

#[test]
fn views_triggers_and_statements_say_what_they_use() {
    let e = read(
        Sql,
        "CREATE VIEW v AS WITH c AS (SELECT * FROM a), d AS (SELECT * FROM c)\nSELECT * FROM c JOIN d JOIN b ON b.x IN (SELECT x FROM e);\nCREATE TRIGGER t AFTER INSERT ON a WHEN EXISTS (SELECT 1 FROM f) BEGIN\n INSERT INTO log SELECT NEW.x FROM g;\n DELETE FROM h WHERE x IN (SELECT x FROM a);\nEND;\nUPDATE k SET x = (SELECT 'FROM no' FROM l);\nCREATE TABLE n AS SELECT * FROM m;\n",
    );
    assert_eq!(e.state, State::Complete);
    let mut uses = said(&e, &["reads", "writes"]);
    uses.sort_unstable();
    assert_eq!(
        uses,
        [
            "1:reads - a",
            "2:reads - b",
            "2:reads - e",
            "3:reads - f",
            "4:reads - g",
            "4:writes - log",
            "5:reads - a",
            "5:writes - h",
            "7:reads - l",
            "7:writes - k",
            "8:reads - m"
        ],
        "the names of a WITH are no tables"
    );
}

#[test]
fn queries_in_strings_of_python() {
    let uses = |text: &str| said(&read(Python, text), &["reads", "writes", "query"]);
    for (text, wanted) in [
        ("q = 'SELECT a FROM b'\n", vec!["1:reads - b"]),
        ("q = \"\"\"\n  SELECT a\n  FROM b JOIN \\\n c\"\"\"\n", vec!["3:reads - b", "4:reads - c"]),
        ("q = r'DELETE FROM b'\n", vec!["1:writes - b"]),
        ("q = ('SELECT a '\n 'FROM b')\n", vec!["2:reads - b"]),
        ("q = 'SELECT a ' + more + ' FROM b'\n", vec!["1:reads - b"]),
        ("q = f'SELECT a FROM b WHERE x IN ({marks}) AND {rest}'\n", vec!["1:reads - b"]),
        ("q = f'INSERT INTO b VALUES {rows}'\n", vec!["1:writes - b"]),
        ("q = f'UPDATE b SET {pairs}'\n", vec!["1:writes - b"]),
        // The table itself is computed: it is said that a query is there, and not on what.
        ("q = f'SELECT a FROM {t}'\n", vec!["1:query - -"]),
        ("q = f'SELECT a FROM b JOIN pre_{t}'\n", vec!["1:reads - b", "1:query - -"]),
        ("q = f'WITH {parts} SELECT a FROM b'\n", vec!["1:query - -"]),
        ("q = 'SELECT a FROM b WHERE ((('\n", vec!["1:query - -"]),
        // Prose, a comment, and what does not begin as a query.
        ("q = 'Select a file from the list'\n", vec![]),
        ("q = 'Update the scene and set it'\n", vec![]),
        ("'SELECT a FROM b'\n", vec![]),
        ("q = b\nr = 'x SELECT a FROM b'\n", vec![]),
        ("q = 'SELECT 1'\n", vec![]),
    ] {
        assert_eq!(uses(text), wanted, "{text}");
    }
}

#[test]
fn paths_of_python_begin_at_the_file() {
    let paths = |text: &str| -> Vec<String> {
        let e = read(Python, text);
        e.relations.iter().filter(|r| r.kind == "path").map(|r| r.module.clone().unwrap()).collect()
    };
    for (text, wanted) in [
        ("Path(__file__).parent / 'a' / 'b.wgsl'\n", vec!["./a/b.wgsl"]),
        ("Path(__file__).resolve().parents[1] / 'b.sql'\n", vec!["./../b.sql"]),
        ("open(os.path.join(os.path.dirname(__file__), 'x.py'))\n", vec!["./x.py"]),
        ("R = Path(__file__).parent\n(R / 'x.py').read_text()\n", vec!["./x.py"]),
        ("Path(__file__).with_name('y.sql')\n", vec!["./y.sql"]),
        // Bound twice, computed, from elsewhere, or no language that is indexed.
        ("R = Path(__file__).parent\ndef f(R): return R / 'x.py'\n", vec![]),
        ("R = Path(__file__).parent\nR = Path('/')\nR / 'x.py'\n", vec![]),
        ("Path(__file__).parent / name\n", vec![]),
        ("Path.cwd() / 'x.py'\n", vec![]),
        ("Path(__file__).parent / 'x.png'\n", vec![]),
    ] {
        assert_eq!(paths(text), wanted, "{text}");
    }
}
