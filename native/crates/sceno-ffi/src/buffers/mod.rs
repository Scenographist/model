//! `buffer.keep`, `buffer.drop` and `buffer.withdraw`, and how another operation names what is held.
//!
//! Who asks comes from the request itself, which the control plane signs: account, project, scene, revision
//! and digest of the snapshot. The input text adds the purpose and the epoch of rights.

mod store;
pub use store::{Caps, Kept, Owner, Place, Store};

use crate::frame::Frame;
use crate::ops;
use sceno_protocol::json::{Json, MAX_SAFE_INTEGER, parse};
use sceno_protocol::{BufferInfo, Request};
use sceno_types::{Code, Digest, Error, Hasher, Limits, Result, Work};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

/// The one store of this process. It ends with the process.
fn store() -> MutexGuard<'static, Store> {
    static STORE: OnceLock<Mutex<Store>> = OnceLock::new();
    STORE.get_or_init(|| Mutex::new(Store::new(Caps::DEFAULT))).lock().unwrap_or_else(PoisonError::into_inner)
}

const LONGEST_PURPOSE: usize = 200;

/// What the input text of a request says. Each operation takes only the fields that mean something to it.
#[derive(Debug, Default, PartialEq)]
pub struct Input {
    pub steps: u64,
    pub named: Option<Named>,
    pub kind: Option<String>,
    pub content: Option<Digest>,
    pub epoch: Option<u64>,
    pub purpose: Option<String>,
}
/// Geometry that is already here.
#[derive(Debug, PartialEq)]
pub struct Named {
    id: String,
    content: Digest,
    epoch: u64,
    purpose: String,
}
fn wrong(what: &str) -> Error {
    Error::malformed(format!("the input has a wrong or unknown field: {what}"))
}
fn fields(value: Json) -> Result<Vec<(String, Json)>> {
    match value {
        Json::Object(f) => Ok(f),
        _ => Err(Error::malformed("the input has to be an object, like {} or {\"steps\":n}")),
    }
}
fn whole(key: &str, value: &Json) -> Result<u64> {
    match value {
        Json::Number(n) if *n >= 0.0 && n.fract() == 0.0 && *n <= MAX_SAFE_INTEGER => Ok(*n as u64),
        _ => Err(wrong(key)),
    }
}
fn text(key: &str, value: Json) -> Result<String> {
    match value {
        Json::Text(s) if !s.is_empty() && s.len() <= LONGEST_PURPOSE => Ok(s),
        _ => Err(wrong(key)),
    }
}
impl Input {
    /// `what` is the number of the operation. The parser has refused repeated keys already.
    pub fn read(what: u32, source: &str) -> Result<Input> {
        let mut input = Input::default();
        let source = parse(source).map_err(|_| Error::malformed("the input is no JSON of this protocol"))?;
        for (key, value) in fields(source)? {
            match (key.as_str(), what) {
                ("steps", _) => input.steps = whole(&key, &value)?,
                ("kind", ops::BUFFER_KEEP) => input.kind = Some(text(&key, value)?),
                ("purpose", ops::BUFFER_KEEP) => input.purpose = Some(text(&key, value)?),
                ("epoch", ops::BUFFER_KEEP..=ops::BUFFER_WITHDRAW) => input.epoch = Some(whole(&key, &value)?),
                ("content", ops::BUFFER_KEEP..=ops::BUFFER_WITHDRAW) => {
                    input.content = Some(Digest::parse(&text(&key, value)?)?);
                }
                ("held", ops::DESCRIBE..=ops::GLB_READ) => input.named = Some(Named::read(value)?),
                _ => return Err(wrong(&key)),
            }
        }
        Ok(input)
    }
}
impl Named {
    fn read(value: Json) -> Result<Named> {
        let (mut id, mut content, mut epoch, mut purpose) = (None, None, None, None);
        for (key, value) in fields(value)? {
            match key.as_str() {
                "id" => id = Some(text(&key, value)?),
                "content" => content = Some(Digest::parse(&text(&key, value)?)?),
                "epoch" => epoch = Some(whole(&key, &value)?),
                "purpose" => purpose = Some(text(&key, value)?),
                _ => return Err(wrong(&key)),
            }
        }
        match (id, content, epoch, purpose) {
            (Some(id), Some(content), Some(epoch), Some(purpose)) => Ok(Named { id, content, epoch, purpose }),
            _ => Err(Error::malformed("what is held needs an id, its content, an epoch and a purpose")),
        }
    }
}

fn owner(r: &Request) -> Result<Owner> {
    let project = r.project_id.clone().ok_or_else(|| Error::malformed("only a project can have something held"))?;
    Ok(Owner { account: r.account_id.clone(), project })
}
fn place(r: &Request, purpose: String) -> Result<Place> {
    let (scene, revision, snapshot) =
        r.scene.clone().ok_or_else(|| Error::malformed("what is held belongs to one revision of a scene"))?;
    Ok(Place { owner: owner(r)?, scene, revision, snapshot, purpose })
}
/// One value for these buffers. The channel has just compared the digest of each with its bytes.
fn content(kind: &str, buffers: &[BufferInfo]) -> Digest {
    let mut h = Hasher::default();
    let mut sorted: Vec<&BufferInfo> = buffers.iter().collect();
    sorted.sort_by(|a, b| a.name.cmp(&b.name));
    h.text(kind).u64(sorted.len() as u64);
    for b in sorted {
        h.text(&b.name).text(b.dtype.as_str()).u64(b.byte_length).text(&b.sha256);
    }
    h.finish()
}

/// The geometry that a request names, or nothing if it names none.
pub fn named(r: &Request, input: &Input) -> Result<Option<Arc<Kept>>> {
    let Some(n) = &input.named else { return Ok(None) };
    store().find(&n.id, &place(r, n.purpose.clone())?, n.epoch, &n.content).map(Some)
}

/// Answers one of the three operations with the text of its answer.
pub fn answer(f: &Frame, r: &Request, input: Input, limits: &Limits, work: &mut Work) -> Result<String> {
    let epoch = input.epoch.ok_or_else(|| wrong("epoch"))?;
    let mut fields = vec![];
    if f.what == ops::BUFFER_KEEP {
        let place = place(r, input.purpose.ok_or_else(|| wrong("purpose"))?)?;
        let (id, content) = match (input.kind, input.content) {
            (Some(kind), None) => {
                let content = content(&kind, &r.buffers);
                // Before the work of reading it, and again when it is stored.
                store().allowed(&place.owner, epoch, &content)?;
                let (most, what) = match kind.as_str() {
                    "mesh" => (2, Kept::Mesh(ops::sent_mesh(f, limits)?)),
                    "boxes" => (2, Kept::Boxes(crate::boxes::index(f, limits, work)?)),
                    _ => return Err(Error::new(Code::Unsupported, format!("{kind} cannot be held"))),
                };
                if f.sections.len() != most {
                    return Err(Error::malformed(format!("{kind} has {most} sections")));
                }
                // Whoever cancelled gets no name, so nothing is stored either.
                work.take(1)?;
                (store().keep(place, epoch, content, what)?, content)
            }
            (None, Some(content)) if f.sections.is_empty() => (store().again(place, epoch, content)?, content),
            _ => return Err(Error::malformed("either the geometry and its kind, or the content of what is here")),
        };
        fields.push(("content".to_owned(), Json::text(content.to_string())));
        fields.push(("id".to_owned(), Json::text(id)));
    } else {
        if !f.sections.is_empty() {
            return Err(Error::malformed("this operation takes no sections"));
        }
        let owner = owner(r)?;
        match (f.what, input.content) {
            (ops::BUFFER_WITHDRAW, content) => store().withdraw(&owner, epoch, content)?,
            (_, Some(content)) => store().release(&owner, epoch, &content)?,
            (_, None) => return Err(wrong("content")),
        }
    }
    let s = store();
    let number = |n: usize| Json::whole(n as u64).map_err(|e| Error::malformed(e.message));
    fields.push(("heldBytes".to_owned(), number(s.bytes())?));
    fields.push(("heldNames".to_owned(), number(s.names())?));
    drop(s);
    sceno_protocol::json::canonical(&Json::Object(fields)).map_err(|e| Error::malformed(e.message))
}
