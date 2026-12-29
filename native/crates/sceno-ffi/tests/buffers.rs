//! Geometry that stays in the process (#326): who gets it again, and who does not.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_ffi::buffers::{Caps, Kept, Owner, Place, Store};
use sceno_ffi::frame::{Frame, Kind, Section};
use sceno_ffi::ops;
use sceno_geometry::FrozenMesh;
use sceno_types::{Cancel, Code, Digest, Limits};

const L: Limits = Limits::MAX;
fn owner(project: &str) -> Owner {
    Owner { account: "a".to_owned(), project: project.to_owned() }
}
fn place(project: &str, revision: u64) -> Place {
    let text = |s: &str| s.to_owned();
    Place { owner: owner(project), scene: text("s"), revision, snapshot: "0".repeat(64), purpose: text("clearance") }
}
/// `n` triangles, 36 bytes for each corner and face.
fn mesh(n: usize) -> Kept {
    let points = (0..3 * n).map(|i| [i as f64 % 100.0, (i % 3) as f64, 0.0]).collect();
    let faces = (0..n as u32).map(|i| [3 * i, 3 * i + 1, 3 * i + 2]).collect();
    Kept::Mesh(FrozenMesh::new(points, faces, &L).unwrap())
}
fn digest(n: u8) -> Digest {
    Digest([n; 32])
}
fn code<T>(r: sceno_types::Result<T>) -> Code {
    r.err().expect("a refusal").code
}
fn store(bytes: usize, names: usize) -> Store {
    Store::new(Caps { bytes, names, projects: 3, withdrawn: 2 })
}

#[test]
fn every_word_about_a_name_has_to_be_true() {
    let mut s = store(1 << 20, 8);
    let id = s.keep(place("p", 4), 7, digest(1), mesh(2)).unwrap();
    assert!(s.find(&id, &place("p", 4), 7, &digest(1)).is_ok());
    // Another project, account, scene or purpose learns no more than that nothing is there.
    let mut others = vec![place("q", 4)];
    let change: [fn(&mut Place); 3] =
        [|p| p.owner.account = "b".to_owned(), |p| p.scene = "t".to_owned(), |p| p.purpose = "render".to_owned()];
    for c in change {
        let mut p = place("p", 4);
        c(&mut p);
        others.push(p);
    }
    // Only three projects fit, so each gets a store of its own.
    for p in others {
        let mut s = store(1 << 20, 8);
        let id = s.keep(place("p", 4), 7, digest(1), mesh(2)).unwrap();
        assert_eq!(code(s.find(&id, &p, 7, &digest(1))), Code::NotFound, "{p:?}");
        // Another scene of the same project may have the same content. It gets a name of its own.
        match s.again(p.clone(), 7, digest(1)) {
            Ok(other) => assert!(p.scene == "t" && other != id),
            Err(e) => assert!(p.scene == "s" && e.code == Code::NotFound),
        }
        assert!(s.find(&id, &place("p", 4), 7, &digest(1)).is_ok());
    }
    assert_eq!(code(s.find(&id, &place("p", 5), 7, &digest(1))), Code::Stale);
    let mut snapshot = place("p", 4);
    snapshot.snapshot = "1".repeat(64);
    assert_eq!(code(s.find(&id, &snapshot, 7, &digest(1))), Code::Stale);
    assert_eq!(code(s.find(&id, &place("p", 4), 7, &digest(2))), Code::Stale);
    assert_eq!(code(s.find(&id, &place("p", 4), 6, &digest(1))), Code::Stale);
    assert_eq!(code(s.find(&format!("{id}0"), &place("p", 4), 7, &digest(1))), Code::NotFound);
}

#[test]
fn a_name_means_nothing_in_another_process() {
    let (mut one, mut two) = (store(1 << 20, 8), store(1 << 20, 8));
    let a = one.keep(place("p", 1), 1, digest(1), mesh(1)).unwrap();
    let b = two.keep(place("p", 1), 1, digest(1), mesh(1)).unwrap();
    assert_ne!(a, b);
    assert_eq!(code(two.find(&a, &place("p", 1), 1, &digest(1))), Code::NotFound);
}

#[test]
fn a_new_epoch_ends_everything_of_that_project_only() {
    let mut s = store(1 << 20, 8);
    let p = s.keep(place("p", 1), 1, digest(1), mesh(1)).unwrap();
    let q = s.keep(place("q", 1), 1, digest(1), mesh(1)).unwrap();
    // The new epoch is learned from any request, also from one that finds nothing.
    assert_eq!(code(s.find(&p, &place("p", 1), 2, &digest(1))), Code::NotFound);
    assert_eq!(s.names(), 1);
    assert_eq!(code(s.keep(place("p", 1), 1, digest(1), mesh(1))), Code::Stale);
    assert_eq!(code(s.withdraw(&owner("p"), 1, None)), Code::Stale);
    assert_eq!(code(s.release(&owner("p"), 1, &digest(1))), Code::Stale);
    assert!(s.find(&q, &place("q", 1), 1, &digest(1)).is_ok());
}

#[test]
fn what_was_withdrawn_does_not_come_back_in_the_same_epoch() {
    let mut s = store(1 << 20, 8);
    let one = s.keep(place("p", 1), 1, digest(1), mesh(1)).unwrap();
    let later = s.again(place("p", 2), 1, digest(1)).unwrap();
    let two = s.keep(place("p", 1), 1, digest(2), mesh(1)).unwrap();
    s.withdraw(&owner("p"), 1, Some(digest(1))).unwrap();
    for (id, revision) in [(&one, 1), (&later, 2)] {
        assert_eq!(code(s.find(id, &place("p", revision), 1, &digest(1))), Code::Withheld);
    }
    assert_eq!(code(s.keep(place("p", 3), 1, digest(1), mesh(1))), Code::Withheld);
    assert_eq!(code(s.again(place("p", 3), 1, digest(1))), Code::Withheld);
    assert!(s.find(&two, &place("p", 1), 1, &digest(2)).is_ok());
    // It can be withdrawn before it was ever here.
    s.withdraw(&owner("p"), 1, Some(digest(9))).unwrap();
    assert_eq!(code(s.keep(place("p", 1), 1, digest(9), mesh(1))), Code::Withheld);
    // One more than can be remembered: nothing of the project is allowed now, and nothing is forgotten.
    s.withdraw(&owner("p"), 1, Some(digest(8))).unwrap();
    assert_eq!(code(s.find(&two, &place("p", 1), 1, &digest(2))), Code::Withheld);
    assert_eq!(code(s.keep(place("p", 1), 1, digest(3), mesh(1))), Code::Withheld);
    assert_eq!(s.names(), 0);
    assert!(s.keep(place("p", 1), 2, digest(1), mesh(1)).is_ok());
    s.withdraw(&owner("p"), 2, None).unwrap();
    assert_eq!(code(s.keep(place("p", 1), 2, digest(3), mesh(1))), Code::Withheld);
}

#[test]
fn the_longest_unused_goes_first_and_the_limits_hold() {
    let one = mesh(10).bytes();
    let mut s = store(3 * one, 8);
    let keep = |s: &mut Store, n: u8| s.keep(place("p", 1), 1, digest(n), mesh(10)).unwrap();
    let ids: Vec<_> = (1..=3).map(|n| keep(&mut s, n)).collect();
    assert_eq!((s.names(), s.bytes()), (3, 3 * one));
    assert!(s.find(&ids[0], &place("p", 1), 1, &digest(1)).is_ok());
    keep(&mut s, 4);
    assert_eq!((s.names(), s.bytes()), (3, 3 * one));
    assert_eq!(code(s.find(&ids[1], &place("p", 1), 1, &digest(2))), Code::NotFound);
    assert!(s.find(&ids[0], &place("p", 1), 1, &digest(1)).is_ok());
    assert!(s.find(&ids[2], &place("p", 1), 1, &digest(3)).is_ok());
    // Too large by itself: refused, and nothing had to go for it.
    assert_eq!(code(s.keep(place("p", 1), 1, digest(5), mesh(31))), Code::LimitExceeded);
    assert_eq!(s.names(), 3);
    // The same content for the same place keeps its name, and other revisions share the memory.
    assert_eq!(keep(&mut s, 3), ids[2]);
    let mut s = store(3 * one, 4);
    keep(&mut s, 1);
    for revision in 2..=4 {
        s.again(place("p", revision), 1, digest(1)).unwrap();
        assert_eq!(s.bytes(), one);
    }
    s.again(place("p", 5), 1, digest(1)).unwrap();
    assert_eq!((s.names(), s.bytes()), (4, one));
    s.release(&owner("p"), 1, &digest(1)).unwrap();
    assert_eq!((s.names(), s.bytes()), (0, 0));
    keep(&mut s, 1);
}

#[test]
fn an_epoch_is_never_forgotten_to_make_room() {
    let mut s = store(1 << 20, 8);
    for p in ["p", "q", "r"] {
        s.withdraw(&owner(p), 5, None).unwrap();
    }
    assert_eq!(code(s.keep(place("t", 1), 1, digest(1), mesh(1))), Code::LimitExceeded);
    assert_eq!(code(s.keep(place("p", 1), 4, digest(1), mesh(1))), Code::Stale);
}

#[test]
fn held_geometry_gives_the_answer_of_sent_geometry() {
    let f64s = |tag, xs: &[f64]| Section::f64s(tag, xs);
    let u32s =
        |tag, xs: &[u32]| Section { tag, kind: Kind::U32, bytes: xs.iter().flat_map(|x| x.to_le_bytes()).collect() };
    let (points, faces) =
        ([0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0], [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]);
    let held = Kept::Mesh(FrozenMesh::new(points.as_chunks().0.to_vec(), faces.as_chunks().0.to_vec(), &L).unwrap());
    let ask = |what, sections, held| {
        ops::answer_about(&Frame { what, id: 0, steps: 0, sections }, held, &L, Cancel::default())
    };
    for what in [ops::MESH_DIGEST, ops::MESH_TOPOLOGY, ops::MESH_SOLID] {
        let sent = ask(what, vec![f64s(1, &points), u32s(2, &faces)], None);
        assert_eq!((sent.what, &sent), (0, &ask(what, vec![], Some(&held))));
        let both = ask(what, vec![f64s(1, &points)], Some(&held));
        assert_eq!(both.section(1).unwrap().as_text().unwrap(), "MALFORMED_INPUT");
    }
    for what in [ops::BOXES_ASK, ops::SCENE_ASK, ops::LAYOUT_SOLVE, ops::GLB_READ, ops::DESCRIBE, ops::BUFFER_KEEP] {
        assert_eq!(ask(what, vec![], Some(&held)).section(1).unwrap().as_text().unwrap(), "UNSUPPORTED");
    }
}
