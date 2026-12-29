//! Geometry that is sent once and asked about many times. See docs/native-migration/buffer-reuse.md.
//!
//! `buffers.hold` reads and checks a mesh, boxes or a scene as version 1 of an operation does, and keeps what came
//! out. Version 2 of that operation then takes a handle in place of the buffers. Nothing here opens a file, a
//! memory that is shared with another process, or a connection.

pub mod store;

use crate::channel::{bounded, refusal, sections, tensor};
use crate::frame::{Frame, Section};
use crate::{boxes, ops, scene};
use sceno_geometry::CheckedMesh;
use sceno_protocol::json::{Json, MAX_SAFE_INTEGER, parse};
use sceno_protocol::{Answer, Failure, Job, Request, Worker};
use sceno_spatial::BoxIndex;
use sceno_types::{Cancel, Error, Hasher, Limits, Work};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use store::{Bond, MAX_HELD_BYTES, MAX_HELD_THINGS, NotHeld, Owner, Store, TooLarge};

/// Checked once, when it came in. Nobody can change it afterwards.
#[derive(Debug)]
enum Thing {
    Mesh(CheckedMesh),
    Boxes(BoxIndex),
    Scene(Box<scene::Loaded>),
}
impl Thing {
    fn read(kind: &str, f: &Frame, limits: &Limits, work: &mut Work) -> Result<Thing, Error> {
        Ok(match kind {
            "mesh" => Thing::Mesh(ops::mesh(f, limits)?),
            "boxes" => Thing::Boxes(boxes::index(f, limits, work)?),
            _ => Thing::Scene(Box::new(scene::load(f, limits, work)?)),
        })
    }
    fn bytes(&self) -> usize {
        match self {
            Thing::Mesh(m) => m.bytes(),
            Thing::Boxes(b) => b.bytes(),
            Thing::Scene(s) => s.bytes(),
        }
    }
    fn ask(&self, capability: &str, f: &Frame, limits: &Limits, work: &mut Work) -> Result<Vec<Section>, Error> {
        match (self, capability) {
            (Thing::Mesh(m), "mesh.topology") => ops::topology_of(m.view(), work),
            (Thing::Mesh(m), "mesh.solid") => ops::solid_of(m.view(), work),
            (Thing::Boxes(b), "boxes.ask") => boxes::answer(b, f, limits, work),
            (Thing::Scene(s), "scene.ask") => s.ask(f, limits, work),
            _ => Err(Error::malformed(format!("{capability} does not ask about this"))),
        }
    }
}
/// What can be held, and which operations can then ask about it with version 2.
pub const KINDS: &[(&str, &[&str])] =
    &[("mesh", &["mesh.solid", "mesh.topology"]), ("boxes", &["boxes.ask"]), ("scene", &["scene.ask"])];

static STORE: LazyLock<Mutex<Store<Thing>>> = LazyLock::new(|| Mutex::new(Store::new(MAX_HELD_BYTES, MAX_HELD_THINGS)));
fn store() -> MutexGuard<'static, Store<Thing>> {
    STORE.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) fn serve(worker: Worker) -> Worker {
    let worker = worker
        .with("buffers.hold", 1, hold)
        .with("buffers.release", 1, release)
        .with("buffers.withdraw", 1, withdraw)
        .with("buffers.held", 1, held);
    KINDS.iter().flat_map(|k| k.1).fold(worker, |w, name| w.with(name, 2, ask))
}

fn wrong(why: &str) -> Failure {
    refusal(&Error::malformed(why))
}
fn gone(_: NotHeld) -> Failure {
    Failure::refused("BUFFER_NOT_HELD", "nothing is held here for this request")
}
/// The values of an object with exactly these keys.
fn input<const N: usize>(request: &Request, keys: [&str; N]) -> Result<[Json; N], Failure> {
    let bad = || wrong(&format!("the input has to be an object with exactly {}", keys.join(", ")));
    let Json::Object(mut fields) = parse(&request.input_text).map_err(|_| bad())? else { return Err(bad()) };
    if fields.len() != N {
        return Err(bad());
    }
    let mut out = [const { Json::Null }; N];
    for (slot, key) in out.iter_mut().zip(keys) {
        let i = fields.iter().position(|f| f.0 == key).ok_or_else(bad)?;
        *slot = fields.swap_remove(i).1;
    }
    Ok(out)
}
fn whole(x: &Json, what: &str) -> Result<u64, Failure> {
    match x {
        Json::Number(n) if *n >= 0.0 && n.fract() == 0.0 && *n <= MAX_SAFE_INTEGER => Ok(*n as u64),
        _ => Err(wrong(&format!("{what} has to be a whole number"))),
    }
}
fn text<'a>(x: &'a Json, what: &str) -> Result<&'a str, Failure> {
    match x {
        Json::Text(s) if (1..=128).contains(&s.len()) => Ok(s),
        _ => Err(wrong(&format!("{what} has to be a text of 1 to 128 bytes"))),
    }
}
fn owner(r: &Request) -> Result<Owner, Failure> {
    let project = r.project_id.clone().ok_or_else(|| wrong("only something of a project can be held"))?;
    Ok(Owner { account: r.account_id.clone(), project })
}
fn bond(r: &Request, purpose: &Json, epoch: &Json) -> Result<Bond, Failure> {
    Ok(Bond {
        owner: owner(r)?,
        scene: r.scene.clone().ok_or_else(|| wrong("only something of a frozen scene can be held"))?,
        profile: r.profile.2.clone(),
        purpose: text(purpose, "purpose")?.to_owned(),
        epoch: whole(epoch, "epoch")?,
    })
}
/// The channel has compared every buffer with its digest, so the digests stand for the bytes.
fn content(kind: &str, r: &Request) -> String {
    let mut h = Hasher::default();
    h.text("sceno.held/v1").text(kind).u64(r.buffers.len() as u64);
    for b in &r.buffers {
        h.text(&b.name).u64(b.byte_length).text(&b.sha256);
    }
    h.finish().to_string()
}
/// Room for the steps of a call. Zero stands for the default, as in version 1.
fn work(steps: u64, cancel: Cancel) -> (u64, Work) {
    let allowed = if steps == 0 { ops::DEFAULT_STEPS } else { steps };
    (allowed, Work::new(allowed, cancel))
}

fn hold(mut job: Job<'_>) -> Result<Answer, Failure> {
    let r = job.request;
    let [capabilities, epoch, kind, purpose, steps] = input(r, ["capabilities", "epoch", "kind", "purpose", "steps"])?;
    let bond = bond(r, &purpose, &epoch)?;
    let kind = text(&kind, "kind")?;
    let known = KINDS.iter().find(|k| k.0 == kind).ok_or_else(|| wrong("this kind of thing cannot be held"))?.1;
    let Json::List(names) = &capabilities else { return Err(wrong("capabilities has to be a list")) };
    let mut capabilities = Vec::with_capacity(names.len().min(known.len()));
    for n in names {
        let n = text(n, "a capability")?;
        if !known.contains(&n) || capabilities.last().is_some_and(|last: &String| last.as_str() >= n) {
            return Err(wrong("the capabilities have to fit the kind, each once and in order"));
        }
        capabilities.push(n.to_owned());
    }
    if capabilities.is_empty() {
        return Err(wrong("something that nobody may ask about is not held"));
    }
    let content = content(kind, r);
    let steps = whole(&steps, "steps")?;
    // Sent a second time, it is not read a second time.
    let there = store().find(&bond, &capabilities, &content).map_err(gone)?;
    let (handle, took, bytes) = match there {
        Some(handle) => (handle, 0, None),
        None => {
            let tensors = std::mem::take(&mut job.tensors);
            let f = Frame { what: 0, id: 0, steps: 0, sections: sections(tensors)? };
            let limits = Limits::MAX;
            let (thing, took) = bounded(&job, |cancel| {
                let (allowed, mut work) = work(steps, cancel);
                Thing::read(kind, &f, &limits, &mut work).map(|t| (t, allowed - work.left()))
            })?
            .map_err(|e| refusal(&e))?;
            if let Thing::Scene(s) = &thing {
                let (k, scene) = (s.key(), &bond.scene);
                // Otherwise the request would name one scene and the buffers another one.
                let same = k.project == bond.owner.project
                    && (&k.scene, k.revision, k.digest.to_string()) == (&scene.0, scene.1, scene.2.clone());
                if !same {
                    return Err(wrong("the scene is another one than the request names"));
                }
            }
            let bytes = thing.bytes();
            let kept = store().hold(bond, capabilities, content.clone(), bytes, thing);
            let handle = kept.map_err(|TooLarge| {
                refusal(&Error::new(
                    sceno_types::Code::LimitExceeded,
                    format!("{bytes} bytes to hold, at most {MAX_HELD_BYTES}"),
                ))
            })?;
            (handle.map_err(gone)?, took, Some(bytes))
        }
    };
    let bytes = bytes.map_or_else(|| "null".to_owned(), |b| b.to_string());
    let text = format!("{{\"bytes\":{bytes},\"digest\":\"{content}\",\"handle\":\"{handle}\",\"steps\":{took}}}");
    Ok(Answer { text, tensors: vec![] })
}

fn ask(mut job: Job<'_>) -> Result<Answer, Failure> {
    let r = job.request;
    let [digest, epoch, handle, purpose, steps] = input(r, ["digest", "epoch", "handle", "purpose", "steps"])?;
    let (bond, steps) = (bond(r, &purpose, &epoch)?, whole(&steps, "steps")?);
    let name = &r.capability.name;
    let f = Frame { what: 0, id: 0, steps, sections: sections(std::mem::take(&mut job.tensors))? };
    let thing = store().get(text(&handle, "handle")?, text(&digest, "digest")?, &bond, name).map_err(gone)?;
    let (out, took) = bounded(&job, |cancel| {
        let (allowed, mut work) = work(steps, cancel);
        thing.ask(name, &f, &Limits::MAX, &mut work).map(|out| (out, allowed - work.left()))
    })?
    .map_err(|e| refusal(&e))?;
    Ok(Answer { text: format!("{{\"steps\":{took}}}"), tensors: out.into_iter().map(tensor).collect() })
}

fn release(job: Job<'_>) -> Result<Answer, Failure> {
    let [handle] = input(job.request, ["handle"])?;
    let released = store().release(&owner(job.request)?, text(&handle, "handle")?);
    Ok(Answer { text: format!("{{\"released\":{}}}", u8::from(released)), tensors: vec![] })
}
fn withdraw(job: Job<'_>) -> Result<Answer, Failure> {
    let [epoch] = input(job.request, ["epoch"])?;
    let released = store().withdraw(&owner(job.request)?, whole(&epoch, "epoch")?);
    Ok(Answer { text: format!("{{\"released\":{released}}}"), tensors: vec![] })
}
fn held(job: Job<'_>) -> Result<Answer, Failure> {
    let [] = input(job.request, [])?;
    let (things, bytes) = store().of(&owner(job.request)?);
    let text = format!("{{\"bytes\":{bytes},\"mostBytes\":{MAX_HELD_BYTES},\"things\":{things}}}");
    Ok(Answer { text, tensors: vec![] })
}
