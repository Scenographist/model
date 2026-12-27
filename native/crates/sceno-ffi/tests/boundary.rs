#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_ffi::frame::*;
use sceno_ffi::{ops, serve};
use sceno_types::{Code, Limits};
use std::io::Write;
use std::process::{Command, Stdio};

const L: Limits = Limits::MAX;
fn bytes(f: &Frame) -> Vec<u8> {
    let mut b = Vec::new();
    f.write(&mut b).unwrap();
    b
}
fn read(b: &[u8]) -> sceno_types::Result<Option<Frame>> {
    Frame::read(&mut &b[..], &L)
}
fn u32s(tag: u32, xs: &[u32]) -> Section {
    Section { tag, kind: Kind::U32, bytes: xs.iter().flat_map(|x| x.to_le_bytes()).collect() }
}
/// The mesh of the digest that `tests/native/interface.test.ts` takes from `meshDigest`.
fn request() -> Frame {
    let points = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.1, -0.0];
    Frame { what: ops::MESH_DIGEST, id: 7, steps: 0, sections: vec![Section::f64s(1, &points), u32s(2, &[0, 1, 2])] }
}
const DIGEST: &str = include_str!("../../../../contracts/native-compute/fixtures/triangle.sha256");
fn refused(f: &Frame) -> (String, String) {
    assert_eq!(f.what, REFUSED);
    (f.section(1).unwrap().as_text().unwrap().into(), f.section(2).unwrap().as_text().unwrap().into())
}

#[test]
fn a_frame_has_the_documented_bytes() {
    let b = bytes(&Frame { what: 2, id: 0x0102, steps: 3, sections: vec![Section::text(9, "abc")] });
    let mut want = b"SCENONAT".to_vec();
    want.extend([1, 0, 0, 0, 2, 0, 0, 0]);
    want.extend([2, 1, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]);
    // Both checks were computed apart, with Python's hashlib.
    want.extend([0x5b, 0x7c, 0xe6, 0x42]);
    want.extend([9, 0, 0, 0, 1, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0]);
    want.extend([0x90, 0x90, 0xe0, 0x8e, 0x1a, 0x7a, 0x04, 0xb7]);
    want.extend(b"abc");
    assert_eq!(b, want);
}

#[test]
fn a_mesh_goes_through_unchanged() {
    let f = request();
    assert_eq!(read(&bytes(&f)).unwrap().unwrap(), f);
    let a = ops::answer(&f, &L);
    assert_eq!((a.what, a.id, a.steps), (DONE, 7, 4));
    assert_eq!(a.section(1).unwrap().as_text().unwrap(), DIGEST.trim());
}

#[test]
fn every_cut_and_every_changed_byte_is_noticed() {
    let good = bytes(&request());
    assert_eq!(read(&[]).unwrap(), None);
    for n in 1..good.len() {
        assert_eq!(read(&good[..n]).unwrap_err().code, Code::MalformedInput, "cut at {n}");
    }
    for i in 0..good.len() {
        for bit in [1, 0x80] {
            let mut b = good.clone();
            b[i] ^= bit;
            assert!(read(&b).is_err(), "byte {i}");
        }
    }
}

#[test]
fn promised_sizes_are_refused_before_they_are_read() {
    let mut b = bytes(&request());
    b[48..56].copy_from_slice(&u64::MAX.to_le_bytes());
    assert_eq!(read(&b).unwrap_err().code, Code::LimitExceeded);
    let mut b = bytes(&request());
    b[32..36].copy_from_slice(&33u32.to_le_bytes());
    let check = sceno_types::Digest::of(&b[..36]).0;
    b[36..40].copy_from_slice(&check[..4]);
    assert_eq!(read(&b).unwrap_err().code, Code::LimitExceeded);
    // Two sections that are each allowed and together too large.
    let small = Limits { bytes: 80, ..L };
    assert_eq!(Frame::read(&mut &bytes(&request())[..], &small).unwrap_err().code, Code::LimitExceeded);
    let mut b = bytes(&request());
    b[8] = 2;
    assert_eq!(read(&b).unwrap_err().code, Code::UnsupportedVersion);
}

#[test]
fn a_promise_gets_no_memory_before_its_bytes_arrive() {
    /// Remembers the largest piece that it was asked for at once.
    struct Slow<'a>(&'a [u8], usize);
    impl std::io::Read for Slow<'_> {
        fn read(&mut self, to: &mut [u8]) -> std::io::Result<usize> {
            self.1 = self.1.max(to.len());
            std::io::Read::read(&mut self.0, to)
        }
    }
    let f = Frame { what: 1, id: 1, steps: 0, sections: vec![Section::f64s(1, &vec![0.5; 700_000])] };
    let good = bytes(&f);
    for (sent, most) in [(64, 1 << 20), (64 + (1 << 20), 1 << 20), (70 + (1 << 20), 1 << 20), (64 + (2 << 20), 2 << 20)]
    {
        let mut from = Slow(&good[..sent], 0);
        assert_eq!(Frame::read(&mut from, &L).unwrap_err().code, Code::MalformedInput);
        assert!(from.1 <= most, "{sent} bytes got {}", from.1);
    }
    assert_eq!(read(&good).unwrap().unwrap(), f);
}

#[test]
fn wrong_requests_are_answered_with_a_code() {
    let ask = |f: Frame| refused(&ops::answer(&f, &L)).0;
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
fn random_input_never_stops_the_program() {
    let good = bytes(&request());
    let mut s = 217u64;
    let mut next = || {
        s ^= s << 13;
        s ^= s >> 7;
        s ^= s << 17;
        s
    };
    for _ in 0..20_000 {
        let mut b = good.clone();
        for _ in 0..1 + next() % 6 {
            let i = next() as usize % b.len();
            match next() % 4 {
                0 => b[i] = next() as u8,
                1 => b.truncate(i.max(1)),
                2 => b.insert(i, next() as u8),
                _ => b[i] = [0, 1, 0x7f, 0xff][next() as usize % 4],
            }
        }
        let mut out = Vec::new();
        let whole = serve(&mut &b[..], &mut out, &Limits { bytes: 1 << 20, ..L }).unwrap();
        let mut rest = &out[..];
        let mut answers = 0;
        while let Some(f) = Frame::read(&mut rest, &L).unwrap() {
            answers += 1;
            assert!(f.what == DONE || f.what == REFUSED);
        }
        assert!(whole || answers > 0, "a frame that cannot be read gets an answer");
    }
}

#[test]
fn the_program_answers_in_order_and_says_when_it_stops() {
    let run = |input: &[u8]| {
        let mut p = Command::new(env!("CARGO_BIN_EXE_sceno-native"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        p.stdin.take().unwrap().write_all(input).unwrap();
        let o = p.wait_with_output().unwrap();
        let (mut rest, mut frames) = (&o.stdout[..], vec![]);
        while let Some(f) = Frame::read(&mut rest, &L).unwrap() {
            frames.push(f);
        }
        (o.status.code(), frames)
    };
    let describe = Frame { what: ops::DESCRIBE, id: 1, steps: 0, sections: vec![] };
    let (code, f) = run(&[bytes(&describe), bytes(&request()), bytes(&Frame { what: 99, ..request() })].concat());
    assert_eq!((code, f.iter().map(|f| (f.what, f.id)).collect::<Vec<_>>()), (Some(0), vec![(0, 1), (0, 7), (1, 7)]));
    let listed: Vec<_> = f[0].section(2).unwrap().as_text().unwrap().lines().map(str::to_owned).collect();
    assert_eq!(listed.len(), ops::OPERATIONS.len());
    assert_eq!(f[0].section(3).unwrap().as_u64s().unwrap(), [1, 1]);
    let (code, f) = run(b"GET / HTTP/1.1\r\n\r\n and then something longer than a header");
    assert_eq!((code, refused(&f[0]).0.as_str()), (Some(2), "MALFORMED_INPUT"));
    assert_eq!(run(b"").0, Some(0));
}
