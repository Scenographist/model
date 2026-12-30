//! What is held, for whom, and when it ends. The store is asked directly, and then a whole process over its channel.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]
use sceno_ffi::buffers::store::{Bond, MAX_PROJECTS, NotHeld, Owner, Store, TooLarge};
use sceno_ffi::frame::Section;
use sceno_ffi::{channel, ops, worker};
use sceno_protocol::{
    Answer, Budget, CancelFlag, Capability, Failure, Job, Request, SchemaRef, Status, Tensor, describe,
};
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

type Change = fn(&mut Bond);
fn owner(account: &str, project: &str) -> Owner {
    Owner { account: account.into(), project: project.into() }
}
fn bond() -> Bond {
    Bond {
        owner: owner("ann", "stage"),
        scene: ("scene".into(), 3, "a".repeat(64)),
        profile: "0".repeat(64),
        purpose: "look".into(),
        epoch: 5,
    }
}
fn caps(names: &[&str]) -> Vec<String> {
    names.iter().map(|n| (*n).to_owned()).collect()
}
fn keep(s: &mut Store<u32>, b: &Bond, content: &str, bytes: usize, thing: u32) -> String {
    s.hold(b.clone(), caps(&["see"]), content.into(), bytes, thing).unwrap().unwrap()
}

#[test]
fn a_use_that_differs_in_anything_finds_nothing() {
    let mut s = Store::new(100, 10);
    let h = keep(&mut s, &bond(), "c", 1, 7);
    assert_eq!(s.get(&h, "c", &bond(), "see").as_deref(), Ok(&7));
    let changes: [(&str, Change); 8] = [
        ("account", |b| b.owner.account = "bob".into()),
        ("project", |b| b.owner.project = "other".into()),
        ("scene", |b| b.scene.0 = "scene2".into()),
        ("revision", |b| b.scene.1 = 4),
        ("digest", |b| b.scene.2 = "b".repeat(64)),
        ("profile", |b| b.profile = "1".repeat(64)),
        ("purpose", |b| b.purpose = "export".into()),
        ("lower epoch", |b| b.epoch = 4),
    ];
    for (what, change) in changes {
        let mut b = bond();
        change(&mut b);
        assert_eq!(s.get(&h, "c", &b, "see"), Err(NotHeld), "{what}");
    }
    assert_eq!(s.get(&h, "d", &bond(), "see"), Err(NotHeld));
    assert_eq!(s.get(&h, "c", &bond(), "touch"), Err(NotHeld));
    assert_eq!(s.get("", "c", &bond(), "see"), Err(NotHeld));
    // None of them did any harm.
    assert_eq!(s.get(&h, "c", &bond(), "see").as_deref(), Ok(&7));
}
#[test]
fn a_higher_epoch_ends_what_was_sent_before_and_a_lower_one_never_comes_back() {
    let mut s = Store::new(100, 10);
    let (h, other) = (keep(&mut s, &bond(), "c", 1, 7), Bond { owner: owner("ann", "other"), ..bond() });
    let theirs = keep(&mut s, &other, "c", 1, 8);
    let higher = Bond { epoch: 6, ..bond() };
    assert_eq!(s.get(&h, "c", &higher, "see"), Err(NotHeld));
    assert_eq!((s.of(&higher.owner), s.len()), ((0, 0), 1), "it is gone, not only refused");
    assert_eq!(s.get(&h, "c", &bond(), "see"), Err(NotHeld), "the old epoch is over");
    assert_eq!(s.hold(bond(), caps(&["see"]), "c".into(), 1, 9), Ok(Err(NotHeld)));
    assert_eq!(s.get(&theirs, "c", &other, "see").as_deref(), Ok(&8), "another project does not notice");
    let again = keep(&mut s, &higher, "c", 1, 9);
    assert_ne!(again, h);
}
#[test]
fn a_withdrawal_ends_everything_of_one_project_at_the_same_epoch() {
    let mut s = Store::new(100, 10);
    let other = Bond { owner: owner("bob", "stage"), ..bond() };
    let (a, b, c) =
        (keep(&mut s, &bond(), "a", 1, 1), keep(&mut s, &bond(), "b", 2, 2), keep(&mut s, &other, "c", 4, 3));
    assert_eq!((s.of(&bond().owner), s.of(&other.owner)), ((2, 3), (1, 4)));
    assert_eq!(s.withdraw(&bond().owner, 5), 2);
    assert_eq!((s.get(&a, "a", &bond(), "see"), s.get(&b, "b", &bond(), "see")), (Err(NotHeld), Err(NotHeld)));
    assert!(s.get(&c, "c", &other, "see").is_ok());
    let new = keep(&mut s, &bond(), "a", 1, 1);
    assert!(new != a, "an old handle does not come back to life");
    // Only its own project lets a thing go.
    assert!(!s.release(&other.owner, &new) && s.release(&bond().owner, &new) && !s.release(&bond().owner, &new));
}
#[test]
fn the_same_thing_is_kept_once_and_an_older_revision_ends() {
    let mut s = Store::new(100, 10);
    let h = keep(&mut s, &bond(), "c", 10, 7);
    assert_eq!((keep(&mut s, &bond(), "c", 10, 7), s.len(), s.bytes()), (h.clone(), 1, 10));
    let second = keep(&mut s, &bond(), "d", 10, 8);
    let newer = Bond { scene: ("scene".into(), 4, "c".repeat(64)), ..bond() };
    keep(&mut s, &newer, "c", 10, 9);
    assert_eq!((s.get(&h, "c", &bond(), "see"), s.get(&second, "d", &bond(), "see")), (Err(NotHeld), Err(NotHeld)));
    assert_eq!(s.len(), 1);
}
/// The rule in words, as slow as it likes: a list in the order of use.
#[test]
fn what_was_used_longest_ago_goes_first_and_the_limits_always_hold() {
    let mut seed = 11u64;
    let mut random = |n: u64| {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (seed >> 33) % n
    };
    let (most_bytes, most_things) = (50, 6);
    let mut s = Store::new(most_bytes, most_things);
    let mut order: Vec<u64> = vec![];
    let mut known: BTreeMap<u64, (String, usize)> = BTreeMap::new();
    for step in 0..20_000 {
        let id = random(20);
        let (content, bytes) = (format!("{id}"), (id as usize * 7) % 23);
        if random(3) == 0 {
            let handle = keep(&mut s, &bond(), &content, bytes, id as u32);
            if !order.contains(&id) {
                while order.len() >= most_things || order.iter().map(|i| known[i].1).sum::<usize>() + bytes > most_bytes
                {
                    order.remove(0);
                }
                known.insert(id, (handle.clone(), bytes));
            }
            order.retain(|i| *i != id);
            order.push(id);
            assert_eq!(known[&id].0, handle);
        } else if let Some((handle, _)) = known.get(&id) {
            let there = order.contains(&id);
            assert_eq!(s.get(handle, &content, &bond(), "see").is_ok(), there, "step {step}");
            if there {
                order.retain(|i| *i != id);
                order.push(id);
            }
        }
        assert!(s.bytes() <= most_bytes && s.len() == order.len() && s.len() <= most_things);
    }
    assert!(s.evicted() > 1000);
    assert_eq!(s.hold(bond(), caps(&["see"]), "large".into(), most_bytes + 1, 0), Err(TooLarge));
    assert_eq!(s.len(), order.len(), "what is too large throws nothing out");
}
#[test]
fn an_older_epoch_stays_refused_however_many_other_projects_come() {
    let mut s = Store::new(1000, 10);
    let (old, now) = (Bond { epoch: 4, ..bond() }, bond());
    let first = keep(&mut s, &old, "c", 1, 7);
    let second = keep(&mut s, &now, "c", 1, 7);
    for i in 0..5000 {
        keep(&mut s, &Bond { owner: owner("ann", &format!("p{i}")), epoch: 1, ..bond() }, "c", 1, 0);
    }
    // What was held had to make room. That ends the handle, and gives no old right back. The old epoch comes first
    // here: a use with the new one would say it again.
    assert_eq!(s.find(&old, &caps(&["see"]), "c"), Err(NotHeld));
    assert_eq!(s.hold(old.clone(), caps(&["see"]), "c".into(), 1, 9), Ok(Err(NotHeld)));
    assert_eq!(s.get(&second, "c", &now, "see"), Err(NotHeld));
    assert_eq!(s.of(&now.owner), (0, 0));
    // Who has the right of today may send it again, and gets another handle.
    let third = keep(&mut s, &now, "c", 1, 7);
    assert!(third != first && third != second);
    assert_eq!(s.get(&third, "c", &now, "see").as_deref(), Ok(&7));
    assert_eq!(s.get(&third, "c", &old, "see"), Err(NotHeld));
}
#[test]
fn a_withdrawal_counts_for_a_project_that_never_sent_anything() {
    let mut s: Store<u32> = Store::new(1000, 10);
    assert_eq!(s.withdraw(&bond().owner, 5), 0);
    assert_eq!(s.hold(Bond { epoch: 4, ..bond() }, caps(&["see"]), "c".into(), 1, 9), Ok(Err(NotHeld)));
    // A late withdrawal of an older epoch ends things too, and does not turn the epoch back.
    keep(&mut s, &bond(), "c", 1, 7);
    assert_eq!(s.withdraw(&bond().owner, 3), 1);
    assert_eq!(s.hold(Bond { epoch: 4, ..bond() }, caps(&["see"]), "c".into(), 1, 9), Ok(Err(NotHeld)));
    keep(&mut s, &bond(), "c", 1, 7);
}
#[test]
fn a_process_that_knows_too_many_projects_takes_no_new_one_and_forgets_none() {
    let mut s = Store::new(1000, 10);
    let h = keep(&mut s, &bond(), "c", 1, 7);
    for i in 1..MAX_PROJECTS {
        s.withdraw(&owner("ann", &format!("p{i}")), 2);
    }
    let new = Bond { owner: owner("ann", "one more"), ..bond() };
    for _ in 0..2 {
        assert_eq!(s.hold(new.clone(), caps(&["see"]), "c".into(), 1, 9), Ok(Err(NotHeld)));
    }
    assert_eq!(s.withdraw(&new.owner, 9), 0);
    assert_eq!(s.get(&h, "c", &bond(), "see").as_deref(), Ok(&7), "the ones that are known go on");
    let second = |epoch| Bond { owner: owner("ann", "p1"), epoch, ..bond() };
    assert_eq!(s.hold(second(1), caps(&["see"]), "c".into(), 1, 9), Ok(Err(NotHeld)));
    keep(&mut s, &second(3), "c", 1, 8);
}
#[test]
fn two_processes_never_give_the_same_handle() {
    let (mut a, mut b) = (Store::new(100, 10), Store::new(100, 10));
    let h = keep(&mut a, &bond(), "c", 1, 7);
    assert_ne!(h, keep(&mut b, &bond(), "c", 1, 7));
    assert_eq!(b.get(&h, "c", &bond(), "see"), Err(NotHeld));
}

// From here on: the operations, as the channel calls them ----------------------------------------------------------

struct Who<'a> {
    account: &'a str,
    project: Option<&'a str>,
    scene: Option<(&'a str, u64, String)>,
}
impl Who<'_> {
    fn new(project: &str) -> Who<'_> {
        Who { account: "ann", project: Some(project), scene: Some(("scene", 3, "a".repeat(64))) }
    }
}
fn call_until(
    who: &Who<'_>,
    name: &str,
    version: u64,
    input: &str,
    tensors: Vec<Tensor>,
    cancel: CancelFlag,
) -> Result<Answer, Failure> {
    let schema = || SchemaRef { schema_id: "x".into(), schema_sha256: "0".repeat(64) };
    let request = Request {
        request_id: "r".into(),
        cancellation_id: "c".into(),
        account_id: who.account.into(),
        project_id: who.project.map(Into::into),
        scene: who.scene.clone().map(|(s, r, d)| (s.to_owned(), r, d)),
        capability: Capability { name: name.into(), version },
        profile: ("kernel".into(), "1".into(), "0".repeat(64)),
        budget: Budget { max_wall_ms: 1000, max_memory_bytes: 1 << 30, max_output_bytes: 1 << 30 },
        input: schema(),
        input_text: input.into(),
        output: schema(),
        buffers: describe(&tensors).unwrap(),
    };
    let worker = worker();
    let handler = worker.handlers.iter().find(|h| h.0 == request.capability).unwrap().1;
    handler(Job { request: &request, tensors, cancel, deadline: Instant::now() + Duration::from_secs(20) })
}
fn call(who: &Who<'_>, name: &str, version: u64, input: &str, tensors: Vec<Tensor>) -> Result<Answer, Failure> {
    call_until(who, name, version, input, tensors, CancelFlag::default())
}
fn code<T: std::fmt::Debug>(r: Result<T, Failure>) -> String {
    r.unwrap_err().code
}
fn field(a: &Answer, key: &str) -> String {
    let from = a.text.find(&format!("\"{key}\":")).unwrap() + key.len() + 3;
    a.text[from..].trim_start_matches('"').chars().take_while(|c| c.is_alphanumeric()).collect()
}
fn tetrahedron(size: f64) -> Vec<Tensor> {
    let p = [[0.0, 0.0, 0.0], [size, 0.0, 0.0], [0.0, size, 0.0], [0.0, 0.0, size]].concat();
    let t: Vec<u8> = [0u32, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3].iter().flat_map(|x| x.to_le_bytes()).collect();
    vec![
        channel::tensor(Section::f64s(ops::POSITIONS, &p)),
        Tensor { name: "data_2".into(), dtype: sceno_protocol::Dtype::U32, shape: vec![12], data: t },
    ]
}
fn hold(kind: &str, caps: &str, epoch: u64) -> String {
    format!("{{\"capabilities\":[{caps}],\"epoch\":{epoch},\"kind\":\"{kind}\",\"purpose\":\"look\",\"steps\":0}}")
}
fn using(held: &Answer, epoch: u64) -> String {
    let (digest, handle) = (field(held, "digest"), field(held, "handle"));
    format!("{{\"digest\":\"{digest}\",\"epoch\":{epoch},\"handle\":\"{handle}\",\"purpose\":\"look\",\"steps\":0}}")
}
const BOTH: &str = "\"mesh.solid\",\"mesh.topology\"";

#[test]
fn a_held_mesh_answers_as_one_that_is_sent_and_only_to_its_own_project() {
    let who = Who::new("mesh");
    let held = call(&who, "buffers.hold", 1, &hold("mesh", BOTH, 1), tetrahedron(2.0)).unwrap();
    for name in ["mesh.topology", "mesh.solid"] {
        let once = call(&who, name, 1, "{}", tetrahedron(2.0)).unwrap();
        for _ in 0..3 {
            let a = call(&who, name, 2, &using(&held, 1), vec![]).unwrap();
            assert_eq!(a.tensors, once.tensors, "{name}");
        }
        for other in [
            Who::new("mesh2"),
            Who { account: "bob", ..Who::new("mesh") },
            Who { scene: Some(("scene", 4, "a".repeat(64))), ..Who::new("mesh") },
        ] {
            assert_eq!(code(call(&other, name, 2, &using(&held, 1), vec![])), "BUFFER_NOT_HELD");
        }
    }
    // Four thirds of a cubic metre is 2³ / 6.
    let volume = call(&who, "mesh.solid", 2, &using(&held, 1), vec![]).unwrap().tensors;
    let value = f64::from_le_bytes(volume[1].data[..8].try_into().unwrap());
    assert!((value - 8.0 / 6.0).abs() < 1e-12);
    assert_eq!(code(call(&who, "boxes.ask", 2, &using(&held, 1), vec![])), "BUFFER_NOT_HELD");
    assert_eq!(code(call(&who, "mesh.solid", 2, &using(&held, 2), vec![])), "BUFFER_NOT_HELD");
    assert_eq!(code(call(&who, "mesh.solid", 2, &using(&held, 1), vec![])), "BUFFER_NOT_HELD");
}
#[test]
fn only_what_was_allowed_when_it_was_sent_can_be_asked() {
    let who = Who::new("narrow");
    let held = call(&who, "buffers.hold", 1, &hold("mesh", "\"mesh.topology\"", 1), tetrahedron(1.0)).unwrap();
    assert!(call(&who, "mesh.topology", 2, &using(&held, 1), vec![]).is_ok());
    assert_eq!(code(call(&who, "mesh.solid", 2, &using(&held, 1), vec![])), "BUFFER_NOT_HELD");
}
#[test]
fn what_cannot_be_read_is_not_held() {
    let who = Who::new("bad");
    let mut nan = tetrahedron(1.0);
    nan[0].data[..8].copy_from_slice(&f64::NAN.to_le_bytes());
    let mut far = tetrahedron(1.0);
    far[1].data[..4].copy_from_slice(&9u32.to_le_bytes());
    let mut twice = tetrahedron(1.0);
    twice.push(channel::tensor(Section::text(2, "a second section 2")));
    assert_eq!(code(call(&who, "buffers.hold", 1, &hold("mesh", BOTH, 1), twice)), "MALFORMED_INPUT");
    assert_eq!(code(call(&who, "buffers.hold", 1, &hold("mesh", BOTH, 1), nan)), "NON_FINITE");
    assert_eq!(code(call(&who, "buffers.hold", 1, &hold("mesh", BOTH, 1), far)), "MALFORMED_INPUT");
    for (what, input) in [
        ("nothing to ask", hold("mesh", "", 1)),
        ("another kind", hold("file", "\"mesh.solid\"", 1)),
        ("not for a mesh", hold("mesh", "\"boxes.ask\"", 1)),
        ("wrong order", hold("mesh", "\"mesh.topology\",\"mesh.solid\"", 1)),
        ("twice", hold("mesh", "\"mesh.solid\",\"mesh.solid\"", 1)),
        ("one key more", hold("mesh", BOTH, 1).replace("}", ",\"path\":\"/etc/passwd\"}")),
        ("a path in place of a mesh", "\"/dev/shm/x\"".into()),
        ("no number", hold("mesh", BOTH, 1).replace("\"epoch\":1", "\"epoch\":-1")),
        ("nothing", "{}".into()),
    ] {
        assert_eq!(code(call(&who, "buffers.hold", 1, &input, tetrahedron(1.0))), "MALFORMED_INPUT", "{what}");
    }
    for who in [Who { project: None, ..Who::new("bad") }, Who { scene: None, ..Who::new("bad") }] {
        assert_eq!(code(call(&who, "buffers.hold", 1, &hold("mesh", BOTH, 1), tetrahedron(1.0))), "MALFORMED_INPUT");
    }
    assert_eq!(field(&call(&who, "buffers.held", 1, "{}", vec![]).unwrap(), "things"), "0");
}
#[test]
fn a_cancelled_or_too_costly_hold_keeps_nothing() {
    let who = Who::new("cancel");
    let flag = CancelFlag::default();
    flag.set();
    let f = call_until(&who, "buffers.hold", 1, &hold("mesh", BOTH, 1), tetrahedron(1.0), flag).unwrap_err();
    assert_eq!(f.status, Status::Cancelled);
    let boxes: Vec<f64> = (0..5000).flat_map(|i| [f64::from(i), 0.0, 0.0, f64::from(i) + 0.5, 1.0, 1.0]).collect();
    let layers = Tensor {
        name: "data_2".into(),
        dtype: sceno_protocol::Dtype::U32,
        shape: vec![5000],
        data: [1, 0, 0, 0].repeat(5000),
    };
    let few = hold("boxes", "\"boxes.ask\"", 1).replace("\"steps\":0", "\"steps\":10");
    let f = call(&who, "buffers.hold", 1, &few, vec![channel::tensor(Section::f64s(1, &boxes)), layers]).unwrap_err();
    assert_eq!((f.status, f.code.as_str()), (Status::Failed, "WORK_BUDGET"));
    assert_eq!(field(&call(&who, "buffers.held", 1, "{}", vec![]).unwrap(), "things"), "0");
}
#[test]
fn release_and_withdrawal_come_from_the_owner() {
    let (who, other) = (Who::new("let-go"), Who::new("let-go-2"));
    let send = |size| call(&who, "buffers.hold", 1, &hold("mesh", BOTH, 1), tetrahedron(size)).unwrap();
    let (a, b) = (send(1.0), send(2.0));
    let release = format!("{{\"handle\":\"{}\"}}", field(&a, "handle"));
    assert_eq!(field(&call(&other, "buffers.release", 1, &release, vec![]).unwrap(), "released"), "0");
    assert_eq!(field(&call(&who, "buffers.release", 1, &release, vec![]).unwrap(), "released"), "1");
    assert_eq!(code(call(&who, "mesh.solid", 2, &using(&a, 1), vec![])), "BUFFER_NOT_HELD");
    assert_eq!(field(&call(&other, "buffers.withdraw", 1, "{\"epoch\":1}", vec![]).unwrap(), "released"), "0");
    assert!(call(&who, "mesh.solid", 2, &using(&b, 1), vec![]).is_ok());
    assert_eq!(field(&call(&who, "buffers.withdraw", 1, "{\"epoch\":1}", vec![]).unwrap(), "released"), "1");
    assert_eq!(code(call(&who, "mesh.solid", 2, &using(&b, 1), vec![])), "BUFFER_NOT_HELD");
}
