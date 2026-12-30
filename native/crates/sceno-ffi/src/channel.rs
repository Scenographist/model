//! Sections as buffers of `sceno-protocol`. A buffer is called `text_1`, `bytes_1`
//! or `data_1`: what it holds and the number of its section. It has one dimension.

use crate::frame::{Frame, Kind, MAX_SECTIONS, REFUSED, Section};
use crate::ops::{OPERATIONS, answer_until};
use sceno_protocol::json::{Json, MAX_SAFE_INTEGER, parse};
use sceno_protocol::{Answer, Dtype, Failure, Job, Tensor, Worker};
use sceno_types::{Cancel, Code, Error, Limits};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::Thread;
use std::time::Duration;

/// Every operation with version 1, and what `buffers` adds.
pub fn worker() -> Worker {
    let version = env!("CARGO_PKG_VERSION");
    let mut worker = Worker::cpu("sceno-native", version, version);
    worker.max_payload_bytes = worker.max_payload_bytes.min(Limits::MAX.bytes as u64);
    crate::buffers::serve(OPERATIONS.iter().fold(worker, |w, (_, name)| w.with(name, 1, call)))
}

fn malformed(why: impl Into<String>) -> Failure {
    Failure::refused(Code::MalformedInput.as_str(), why)
}
/// The section that this buffer stands for.
pub fn section(t: Tensor) -> Result<Section, Failure> {
    let wrong = || malformed(format!("{} is no section with one dimension", t.name));
    let (form, tag) = t.name.split_once('_').ok_or_else(wrong)?;
    let tag: u32 = tag.parse().map_err(|_| wrong())?;
    let kind = match (form, t.dtype) {
        ("text", Dtype::U8) => Kind::Text,
        ("bytes", Dtype::U8) => Kind::Bytes,
        ("data", Dtype::F64) => Kind::F64,
        ("data", Dtype::F32) => Kind::F32,
        ("data", Dtype::U32) => Kind::U32,
        ("data", Dtype::U64) => Kind::U64,
        _ => return Err(wrong()),
    };
    if t.shape.len() != 1 || name(kind, tag) != t.name {
        return Err(wrong());
    }
    Ok(Section { tag, kind, bytes: t.data })
}
/// All sections of a request. Each number is there once.
pub(crate) fn sections(tensors: Vec<Tensor>) -> Result<Vec<Section>, Failure> {
    if tensors.len() > MAX_SECTIONS {
        return Err(Failure::refused(Code::LimitExceeded.as_str(), format!("at most {MAX_SECTIONS} sections")));
    }
    let mut sections = Vec::<Section>::with_capacity(tensors.len());
    for t in tensors {
        let s = section(t)?;
        if sections.iter().any(|x| x.tag == s.tag) {
            return Err(malformed(format!("section {} is there twice", s.tag)));
        }
        sections.push(s);
    }
    Ok(sections)
}
/// What the machine could not do has failed. Everything else was refused.
fn failure(code: &str, detail: impl Into<String>) -> Failure {
    let failed = code == Code::OutOfMemory.as_str() || code == Code::WorkBudget.as_str();
    if failed { Failure::failed(code, detail) } else { Failure::refused(code, detail) }
}
pub(crate) fn refusal(e: &Error) -> Failure {
    failure(e.code.as_str(), e.detail.as_str())
}
fn name(kind: Kind, tag: u32) -> String {
    let form = match kind {
        Kind::Text => "text",
        Kind::Bytes => "bytes",
        _ => "data",
    };
    format!("{form}_{tag}")
}
/// The buffer that stands for this section.
pub fn tensor(s: Section) -> Tensor {
    let dtype = match s.kind {
        Kind::Text | Kind::Bytes => Dtype::U8,
        Kind::F64 => Dtype::F64,
        Kind::F32 => Dtype::F32,
        Kind::U32 => Dtype::U32,
        Kind::U64 => Dtype::U64,
    };
    Tensor { name: name(s.kind, s.tag), dtype, shape: vec![s.count() as u64], data: s.bytes }
}

/// `{"steps":n}` with the steps that the call may take. `{}` or 0 stands for the default.
fn steps(text: &str) -> Result<u64, Failure> {
    let wrong = || malformed("the input has to be {} or {\"steps\":n} with a whole number");
    let Json::Object(fields) = parse(text).map_err(|_| wrong())? else { return Err(wrong()) };
    match fields.as_slice() {
        [] => Ok(0),
        [(key, Json::Number(n))] if key == "steps" && *n >= 0.0 && n.fract() == 0.0 && *n <= MAX_SAFE_INTEGER => {
            Ok(*n as u64)
        }
        _ => Err(wrong()),
    }
}

fn call(mut job: Job<'_>) -> Result<Answer, Failure> {
    let name = &job.request.capability.name;
    let what = OPERATIONS
        .iter()
        .find(|o| o.1 == name)
        .ok_or_else(|| Failure::refused(Code::Unsupported.as_str(), format!("there is no operation {name}")))?
        .0;
    let sections = sections(std::mem::take(&mut job.tensors))?;
    let f = Frame { what, id: 0, steps: steps(&job.request.input_text)?, sections };
    let a = bounded(&job, |cancel| answer_until(&f, &Limits::MAX, cancel))?;
    if a.what == REFUSED {
        let text = |tag| a.section(tag).and_then(|s| s.as_text().map(str::to_owned)).unwrap_or_default();
        return Err(failure(&text(1), text(2)));
    }
    Ok(Answer { text: format!("{{\"steps\":{}}}", a.steps), tensors: a.sections.into_iter().map(tensor).collect() })
}

/// Runs a kernel and passes a cancel or the deadline on to it.
pub(crate) fn bounded<T>(job: &Job<'_>, kernel: impl FnOnce(Cancel) -> T) -> Result<T, Failure> {
    job.check()?;
    let (cancel, done) = (Cancel::default(), AtomicBool::new(false));
    let result = std::thread::scope(|s| {
        let watcher = s.spawn(|| {
            while !done.load(Ordering::Acquire) {
                if job.check().is_err() {
                    cancel.cancel();
                    return;
                }
                std::thread::park_timeout(Duration::from_millis(5));
            }
        });
        let _end = Done(&done, watcher.thread().clone());
        kernel(cancel.clone())
    });
    job.check()?;
    Ok(result)
}
/// Ends the watcher also when a kernel panics. Otherwise the scope would wait for it until the deadline.
struct Done<'a>(&'a AtomicBool, Thread);
impl Drop for Done<'_> {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
        self.1.unpark();
    }
}
