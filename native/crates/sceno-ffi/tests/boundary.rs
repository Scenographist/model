#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_ffi::frame::*;
use sceno_ffi::{ops, worker};
use sceno_protocol::{
    Budget, Capability, Control, Dtype, FrameReader, FrameWriter, KEY_BYTES, MAX_PAYLOAD_BYTES, Request, Response,
    SchemaRef, Status, Tensor, describe,
};
use sceno_types::Limits;
use std::io::Write;
use std::process::{Command, Stdio};

const L: Limits = Limits::MAX;
const DIGEST: &str = include_str!("../../../../contracts/native-compute/fixtures/triangle.sha256");
const KEY: [u8; KEY_BYTES] = [7; KEY_BYTES];
const POINTS: [f64; 9] = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.1, -0.0];

/// What came with things that are held: see `tests/buffers.rs`.
const HELD: [(&str, u64); 8] = [
    ("buffers.held", 1),
    ("buffers.hold", 1),
    ("buffers.release", 1),
    ("buffers.withdraw", 1),
    ("boxes.ask", 2),
    ("mesh.solid", 2),
    ("mesh.topology", 2),
    ("scene.ask", 2),
];

fn u32s(tag: u32, xs: &[u32]) -> Section {
    Section { tag, kind: Kind::U32, bytes: xs.iter().flat_map(|x| x.to_le_bytes()).collect() }
}
/// The mesh of the digest that `tests/native/interface.test.ts` takes from `meshDigest`.
fn request() -> Frame {
    let sections = vec![Section::f64s(1, &POINTS), u32s(2, &[0, 1, 2])];
    Frame { what: ops::MESH_DIGEST, id: 7, steps: 0, sections }
}
fn mesh() -> Vec<Tensor> {
    vec![Tensor::from_f64("data_1", &[9], &POINTS), Tensor::from_u32("data_2", &[3], &[0, 1, 2])]
}
fn ask(n: usize, name: &str, input: &str, tensors: &[Tensor]) -> Control {
    let any = |id: &str| SchemaRef { schema_id: id.to_owned(), schema_sha256: "0".repeat(64) };
    Control::Request(Box::new(Request {
        request_id: format!("00000000-0000-4000-8000-{n:012}"),
        cancellation_id: format!("00000000-0000-4000-9000-{n:012}"),
        account_id: "account".to_owned(),
        project_id: None,
        scene: None,
        capability: Capability { name: name.to_owned(), version: 1 },
        profile: ("none".to_owned(), "1".to_owned(), "0".repeat(64)),
        budget: Budget { max_wall_ms: 60_000, max_memory_bytes: 1 << 30, max_output_bytes: 1 << 26 },
        input: any("in"),
        input_text: input.to_owned(),
        output: any("out"),
        buffers: describe(tensors).unwrap(),
    }))
}
/// One request to the real program, over its real input and output.
fn program(name: &str, input: &str, tensors: &[Tensor]) -> (Response, Vec<Tensor>) {
    let mut p =
        Command::new(env!("CARGO_BIN_EXE_sceno-native")).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let mut to = p.stdin.take().unwrap();
    to.write_all(&KEY).unwrap();
    let mut from = FrameReader::new(p.stdout.take().unwrap(), KEY, MAX_PAYLOAD_BYTES);
    let Control::Ready(ready) = from.read().unwrap().unwrap().control else { panic!("no ready") };
    let mut names: Vec<_> = ops::OPERATIONS.iter().map(|o| (o.1.to_owned(), 1)).collect();
    names.extend(HELD.map(|(name, version)| (name.to_owned(), version)));
    names.sort();
    assert_eq!(ready.capabilities.iter().map(|c| (c.name.clone(), c.version)).collect::<Vec<_>>(), names);
    let mut writer = FrameWriter::new(to, KEY);
    writer.write(&ask(1, name, input, tensors), tensors).unwrap();
    let answer = from.read().unwrap().unwrap();
    drop(writer);
    assert_eq!(p.wait().unwrap().code(), Some(0));
    let Control::Response(r) = answer.control else { panic!("no response") };
    (*r, answer.tensors)
}

#[test]
fn a_mesh_goes_through_unchanged() {
    let a = ops::answer(&request(), &L);
    assert_eq!((a.what, a.id, a.steps), (DONE, 7, 4));
    assert_eq!(a.section(1).unwrap().as_text().unwrap(), DIGEST.trim());
    let (r, tensors) = program("mesh.digest", "{\"steps\":0}", &mesh());
    assert_eq!(r.output.unwrap().text, "{\"steps\":4}");
    assert_eq!(
        tensors,
        [Tensor {
            name: "text_1".to_owned(),
            dtype: Dtype::U8,
            shape: vec![64],
            data: DIGEST.trim().as_bytes().to_vec()
        }]
    );
}

#[test]
fn a_refusal_keeps_its_code() {
    let code = |name: &str, input: &str, t: &[Tensor]| {
        let (r, tensors) = program(name, input, t);
        assert!(tensors.is_empty() && r.output.is_none());
        (r.status, r.error.unwrap().0)
    };
    let refused = |c: &str| (Status::Refused, c.to_owned());
    let named = |i: usize, name: &str| {
        let mut m = mesh();
        m[i].name = name.to_owned();
        code("mesh.digest", "{\"steps\":0}", &m)
    };
    for name in ["positions", "data_x", "data_01", "text_1", "data_4294967297"] {
        assert_eq!(named(0, name), refused("MALFORMED_INPUT"), "{name}");
    }
    let mut table = mesh();
    table[0].shape = vec![3, 3];
    assert_eq!(code("mesh.digest", "{\"steps\":0}", &table), refused("MALFORMED_INPUT"));
    for input in ["{\"steps\":-1}", "{\"steps\":0.5}", "{\"steps\":0,\"x\":0}", "[]", "{\"steps\":\"1\"}"] {
        assert_eq!(code("mesh.digest", input, &mesh()), refused("MALFORMED_INPUT"), "{input}");
    }
    assert_eq!(code("mesh.digest", "{\"steps\":3}", &mesh()), (Status::Failed, "WORK_BUDGET".to_owned()));
    let many: Vec<_> = (0..=MAX_SECTIONS).map(|i| Tensor::from_u32(&format!("data_{i}"), &[0], &[])).collect();
    assert_eq!(code("mesh.digest", "{\"steps\":0}", &many), refused("LIMIT_EXCEEDED"));
    assert_eq!(code("mesh.unknown", "{\"steps\":0}", &mesh()).0, Status::Refused);
}

#[test]
fn a_mesh_that_is_not_one_is_refused() {
    let ask = |f: Frame| {
        let a = ops::answer(&f, &L);
        assert_eq!(a.what, REFUSED);
        a.section(1).unwrap().as_text().unwrap().to_owned()
    };
    let with = |i: usize, s: Section| {
        let mut f = request();
        f.sections[i] = s;
        ask(f)
    };
    assert_eq!(with(0, Section::f64s(1, &[f64::NAN, 0.0, 0.0])), "NON_FINITE");
    assert_eq!(with(0, Section::f64s(1, &[2e4, 0.0, 0.0])), "OUT_OF_BOUNDS");
    assert_eq!(with(0, Section::f64s(1, &[0.0; 8])), "MALFORMED_INPUT");
    assert_eq!(with(0, Section::text(1, "abc")), "MALFORMED_INPUT");
    assert_eq!(with(1, u32s(2, &[0, 1, 3])), "MALFORMED_INPUT");
    assert_eq!(with(1, u32s(2, &[0, 1])), "MALFORMED_INPUT");
    assert_eq!(with(1, u32s(3, &[0, 1, 2])), "MALFORMED_INPUT");
    assert_eq!(ask(Frame { what: 99, ..request() }), "UNSUPPORTED");
    assert_eq!(ask(Frame { steps: 3, ..request() }), "WORK_BUDGET");
}

#[test]
fn random_sections_never_stop_an_operation() {
    let mut s = 217u64;
    let mut next = || {
        s ^= s << 13;
        s ^= s >> 7;
        s ^= s << 17;
        s
    };
    let kinds = [Kind::Text, Kind::F64, Kind::F32, Kind::U32, Kind::U64, Kind::Bytes];
    for i in 0..20_000usize {
        let sections = (0..next() % 5)
            .map(|tag| {
                let kind = kinds[next() as usize % 6];
                let n = next() as usize % 40 * kind.size();
                Section { tag: tag as u32 + 1, kind, bytes: (0..n).map(|_| next() as u8).collect() }
            })
            .collect();
        let f = Frame { what: 1 + (i % 10) as u32, id: 1, steps: 100_000, sections };
        let a = ops::answer(&f, &L);
        assert!(a.what == DONE || a.what == REFUSED);
    }
}

#[test]
fn a_cancel_stops_a_kernel_that_runs() {
    let cancel = sceno_types::Cancel::default();
    cancel.cancel();
    let a = ops::answer_until(&request(), &L, cancel);
    assert_eq!(a.section(1).unwrap().as_text().unwrap(), "CANCELLED");
    assert_eq!(worker().handlers.len(), ops::OPERATIONS.len() + HELD.len());
}
