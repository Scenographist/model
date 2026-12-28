//! Expected values are written out by hand or follow from the definitions of the formats.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_types::*;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: u64) -> usize {
        (self.next() % n) as usize
    }
}
const L: Limits = Limits::MAX;
fn code<T: std::fmt::Debug>(r: Result<T>) -> Code {
    r.unwrap_err().code
}
fn le64(xs: &[f64]) -> Vec<u8> {
    xs.iter().flat_map(|x| x.to_le_bytes()).collect()
}

#[test]
fn positions_come_back_from_each_type_order_and_step() {
    let want = vec![[1.5, -2.0, 0.25], [0.0, 1024.0, -0.5]];
    let flat: Vec<f64> = want.iter().flatten().copied().collect();
    for kind in [ScalarType::F32, ScalarType::F64] {
        for endian in [Endian::Little, Endian::Big] {
            // Offsets of 0 to 8 bytes also give every wrong alignment.
            for (offset, gap) in (0..9).flat_map(|o| [0, 1, 7].map(|g| (o, g))) {
                let mut bytes = vec![0xffu8; offset];
                for p in flat.chunks(3) {
                    for x in p {
                        let mut b = match kind {
                            ScalarType::F32 => (*x as f32).to_le_bytes().to_vec(),
                            ScalarType::F64 => x.to_le_bytes().to_vec(),
                        };
                        if endian == Endian::Big {
                            b.reverse();
                        }
                        bytes.extend(b);
                    }
                    bytes.extend(vec![0xff; gap]);
                }
                let layout = Layout { offset, stride: Some(3 * kind.size() + gap), count: 2, endian };
                let got = read_positions(&bytes, kind, layout, &L).unwrap();
                assert_eq!((got.points, got.source), (want.clone(), kind));
            }
        }
    }
}

#[test]
fn the_last_item_may_end_with_the_buffer_and_not_after_it() {
    // Step 32: item two is at 32..56. The gap behind it need not exist.
    let layout = Layout { offset: 0, stride: Some(32), count: 2, endian: Endian::Little };
    assert!(read_positions(&[0; 56], ScalarType::F64, layout, &L).is_ok());
    assert_eq!(code(read_positions(&[0; 55], ScalarType::F64, layout, &L)), Code::MalformedInput);
}

#[test]
fn wrong_layouts_are_refused_before_memory_is_asked_for() {
    let p = |bytes: &[u8], l: Layout| read_positions(bytes, ScalarType::F64, l, &L);
    let base = Layout::packed(1);
    assert_eq!(code(p(&[0; 24], Layout { stride: Some(23), ..base })), Code::MalformedInput);
    assert_eq!(code(p(&[0; 24], Layout { offset: usize::MAX, ..base })), Code::MalformedInput);
    assert_eq!(code(p(&[0; 24], Layout { stride: Some(usize::MAX), count: 3, ..base })), Code::MalformedInput);
    assert_eq!(code(p(&[0; 24], Layout { count: usize::MAX, ..base })), Code::LimitExceeded);
    // Within the limit, and still more than the bytes hold.
    assert_eq!(code(p(&[0; 24], Layout { count: 8_000_000, ..base })), Code::MalformedInput);
    assert!(p(&[], Layout::packed(0)).unwrap().points.is_empty());
    assert_eq!(code(p(&[], Layout { offset: 1, ..Layout::packed(0) })), Code::MalformedInput);
    let small = Limits { vertices: 1, bytes: 40, ..L };
    assert_eq!(code(read_positions(&[0; 48], ScalarType::F64, base, &small)), Code::LimitExceeded);
    assert_eq!(code(read_positions(&[0; 24], ScalarType::F32, Layout::packed(2), &small)), Code::LimitExceeded);
}

#[test]
fn values_that_are_no_places_are_refused() {
    for (x, want) in [
        (f64::NAN, Code::NonFinite),
        (f64::INFINITY, Code::NonFinite),
        (f64::NEG_INFINITY, Code::NonFinite),
        (10_000.000_001, Code::OutOfBounds),
        (-1e300, Code::OutOfBounds),
    ] {
        for k in 0..3 {
            let mut p = [0.0; 3];
            p[k] = x;
            assert_eq!(code(read_positions(&le64(&p), ScalarType::F64, Layout::packed(1), &L)), want, "{x} at {k}");
            assert_eq!(code(check_point(&p, 0)), want);
        }
    }
    assert!(read_positions(&le64(&[10_000.0, -10_000.0, 5e-324]), ScalarType::F64, Layout::packed(1), &L).is_ok());
}

#[test]
fn indices_come_back_and_must_name_a_vertex() {
    let want = vec![[0, 1, 2], [2, 1, 3]];
    let flat = [0u32, 1, 2, 2, 1, 3];
    let u8s: Vec<u8> = flat.iter().map(|x| *x as u8).collect();
    let u16s: Vec<u8> = flat.iter().flat_map(|x| (*x as u16).to_le_bytes()).collect();
    let u32s: Vec<u8> = flat.iter().flat_map(|x| x.to_le_bytes()).collect();
    for (kind, bytes) in [(IndexType::U8, &u8s), (IndexType::U16, &u16s), (IndexType::U32, &u32s)] {
        let got = read_indices(bytes, kind, Layout::packed(6), 4, &L).unwrap();
        assert_eq!((&got.triangles, got.source), (&want, kind));
        assert_eq!(code(read_indices(bytes, kind, Layout::packed(6), 3, &L)), Code::MalformedInput);
        assert_eq!(code(read_indices(bytes, kind, Layout::packed(5), 4, &L)), Code::MalformedInput);
        assert_eq!(code(read_indices(bytes, kind, Layout::packed(9), 4, &L)), Code::MalformedInput);
    }
    let big = Layout { endian: Endian::Big, ..Layout::packed(3) };
    assert_eq!(read_indices(&[0, 0, 0, 1, 1, 0], IndexType::U16, big, 257, &L).unwrap().triangles, [[0, 1, 256]]);
}

/// Random bytes and descriptions: an error or a result inside the limits, never a stop.
#[test]
fn random_descriptions_never_stop_the_program() {
    let mut r = Rng(217);
    let (mut good, mut bad) = (0, 0);
    let odd = [0, 1, 2, 3, 11, 12, 24, 25, 1 << 31, 1 << 32, 1 << 61, 1 << 63, usize::MAX - 1, usize::MAX];
    for _ in 0..60_000 {
        let bytes: Vec<u8> =
            (0..r.below(200)).map(|_| r.next() as u8 & if r.below(2) == 0 { 0x3f } else { 3 }).collect();
        let mut number = |small: u64| if r.below(8) == 0 { odd[r.below(odd.len() as u64)] } else { r.below(small) };
        let (offset, stride, count) = (number(20), number(40), number(12));
        let endian = if r.below(2) == 0 { Endian::Little } else { Endian::Big };
        let layout = Layout { offset, stride: (r.below(2) == 0).then_some(stride), count, endian };
        let p = read_positions(&bytes, [ScalarType::F32, ScalarType::F64][r.below(2)], layout, &L);
        let i = read_indices(&bytes, [IndexType::U8, IndexType::U16, IndexType::U32][r.below(3)], layout, 64, &L);
        for ok in [p.is_ok(), i.is_ok()] {
            if ok { good += 1 } else { bad += 1 }
        }
        if let Ok(p) = p {
            assert_eq!(p.points.len(), count);
            assert!(p.points.iter().flatten().all(|x| x.abs() <= MAX_COORDINATE_M));
        }
        if let Ok(i) = i {
            assert!(i.triangles.iter().flatten().all(|x| *x < 64));
        }
    }
    assert!(good > 5_000 && bad > 5_000, "{good} good and {bad} bad: the mix tests only one side");
}

#[test]
fn units_and_axes_convert_exactly() {
    let c = FrameChange::between(Frame::SCENE, Frame::Z_UP_MM);
    assert_eq!((c.scale(), c.mirrors()), ((1000, 1), false));
    assert_eq!(c.point([1.0, 2.0, 3.0]), [1000.0, -3000.0, 2000.0]);
    let back = FrameChange::between(Frame::Z_UP_MM, Frame::SCENE);
    assert_eq!(back.scale(), (1, 1000));
    assert_eq!(back.point([1000.0, -3000.0, 2000.0]), [1.0, 2.0, 3.0]);
    // One rounding: the nearest number to 0.1 mm in metres, which 0.1 * 0.001 is not.
    assert_eq!(back.point([0.1, 0.0, 0.0])[0], 0.0001);
    let inch = FrameChange::between(Frame { unit: LengthUnit::In, axes: Axes::SCENE }, Frame::SCENE);
    assert_eq!((inch.scale(), inch.point([100.0, 0.0, 0.0])[0]), ((127, 5000), 2.54));
    let foot = FrameChange::between(
        Frame { unit: LengthUnit::Ft, axes: Axes::SCENE },
        Frame { unit: LengthUnit::In, axes: Axes::SCENE },
    );
    assert_eq!(foot.scale(), (12, 1));
    // No negative zero in a result: it would change a digest.
    assert!(c.point([0.0; 3]).iter().all(|x| x.is_sign_positive()));
}

#[test]
fn a_frame_with_swapped_axes_mirrors() {
    let swapped = Axes::new([[1, 0, 0], [0, 0, 1], [0, 1, 0]]).unwrap();
    assert!(FrameChange::between(Frame::SCENE, Frame { unit: LengthUnit::Mm, axes: swapped }).mirrors());
    assert!(!FrameChange::between(Frame::Z_UP_M, Frame::SCENE).mirrors());
    for bad in [
        [[1, 1, 0], [0, 1, 0], [0, 0, 1]],
        [[1, 0, 0], [1, 0, 0], [0, 0, 1]],
        [[2, 0, 0], [0, 1, 0], [0, 0, 1]],
        [[0; 3]; 3],
        [[i8::MIN, 0, 0], [0, 1, 0], [0, 0, 1]],
    ] {
        assert_eq!(code(Axes::new(bad)), Code::MalformedInput, "{bad:?}");
    }
}

#[test]
fn a_digest_is_sha256_and_reads_back() {
    // FIPS 180-4, one block: "abc".
    let abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    assert_eq!(Digest::of(b"abc").to_string(), abc);
    assert_eq!(Digest::parse(abc).unwrap(), Digest::of(b"abc"));
    for bad in ["", &abc[1..], &abc.to_uppercase(), &format!("{}é", &abc[2..])] {
        assert_eq!(code(Digest::parse(bad)), Code::MalformedInput);
    }
    let of = |x: f64| {
        let mut h = Hasher::default();
        h.f64(x);
        h.finish()
    };
    assert_eq!(of(-0.0), of(0.0));
    let texts = |a: &str, b: &str| {
        let mut h = Hasher::default();
        h.text(a).text(b);
        h.finish()
    };
    assert_ne!(texts("ab", "c"), texts("a", "bc"));
}

#[test]
fn a_key_accepts_only_its_own_content() {
    let key = SceneKey { project: "p".into(), scene: "s".into(), revision: 3, digest: Digest::of(b"3") };
    assert!(key.require(&key.clone()).is_ok());
    let other = |f: fn(&mut SceneKey)| {
        let mut k = key.clone();
        f(&mut k);
        assert_ne!(k.identity(), key.identity());
        code(key.require(&k))
    };
    assert_eq!(other(|k| k.revision = 4), Code::Stale);
    assert_eq!(other(|k| k.digest = Digest::of(b"4")), Code::Stale);
    assert_eq!(other(|k| k.scene = "t".into()), Code::NotFound);
    assert_eq!(other(|k| k.project = "q".into()), Code::NotFound);
    // Another project does not learn that the revision would have been wrong as well.
    assert_eq!(other(|k| (k.project, k.revision) = ("q".into(), 9)), Code::NotFound);
}

#[test]
fn work_ends_at_its_count_and_at_a_cancel() {
    let mut w = Work::steps(3);
    assert!((0..3).all(|_| w.tick().is_ok()));
    assert_eq!((code(w.tick()), w.left()), (Code::WorkBudget, 0));
    assert_eq!(code(Work::steps(9).take(10)), Code::WorkBudget);
    let cancel = Cancel::default();
    let mut w = Work::new(1 << 40, cancel.clone());
    assert!(w.tick().is_ok());
    cancel.cancel();
    assert_eq!(code(w.take(1)), Code::Cancelled);
    let after = (0..10_000).position(|_| w.tick().is_err()).unwrap();
    assert!(after < 4096, "noticed after {after} steps");
}

#[test]
fn memory_that_does_not_exist_is_an_error() {
    assert_eq!(code(reserve::<P3>(usize::MAX / 32, "test")), Code::OutOfMemory);
    assert_eq!(reserve::<P3>(5, "test").unwrap().capacity(), 5);
}

#[test]
fn limits_only_get_smaller_and_codes_are_distinct() {
    let l = Limits { vertices: 5, ..L }.within(Limits { triangles: 7, vertices: 50, ..L });
    assert_eq!((l.vertices, l.triangles, l.bytes), (5, 7, L.bytes));
    let names: std::collections::BTreeSet<_> = Code::ALL.iter().map(|c| c.as_str()).collect();
    assert_eq!(names.len(), Code::ALL.len());
    assert_eq!(Error::new(Code::Stale, "x").to_string(), "STALE: x");
}
