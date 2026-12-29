//! Sections as buffers of `sceno-protocol`. A buffer is called `text_1`, `bytes_1`
//! or `data_1`: what it holds and the number of its section. It has one dimension.

use crate::buffers::{self, Input};
use crate::frame::{Frame, Kind, MAX_SECTIONS, REFUSED, Section};
use crate::ops::{BUFFER_KEEP, BUFFER_WITHDRAW, DEFAULT_STEPS, OPERATIONS, answer_about};
use sceno_protocol::{Answer, Dtype, Failure, Job, Tensor, Worker};
use sceno_types::{Cancel, Code, Error, Limits, Work};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::Thread;
use std::time::Duration;

/// Every operation with version 1.
pub fn worker() -> Worker {
    let version = env!("CARGO_PKG_VERSION");
    let mut worker = Worker::cpu("sceno-native", version, version);
    worker.max_payload_bytes = worker.max_payload_bytes.min(Limits::MAX.bytes as u64);
    OPERATIONS.iter().fold(worker, |w, (_, name)| w.with(name, 1, call))
}

fn failure(e: Error) -> Failure {
    let failed = matches!(e.code, Code::OutOfMemory | Code::WorkBudget);
    if failed { Failure::failed(e.code.as_str(), e.detail) } else { Failure::refused(e.code.as_str(), e.detail) }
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

fn call(mut job: Job<'_>) -> Result<Answer, Failure> {
    let name = &job.request.capability.name;
    let what = OPERATIONS
        .iter()
        .find(|o| o.1 == name)
        .ok_or_else(|| Failure::refused(Code::Unsupported.as_str(), format!("there is no operation {name}")))?
        .0;
    let tensors = std::mem::take(&mut job.tensors);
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
    let input = Input::read(what, &job.request.input_text).map_err(failure)?;
    let f = Frame { what, id: 0, steps: input.steps, sections };
    if (BUFFER_KEEP..=BUFFER_WITHDRAW).contains(&what) {
        let steps = if f.steps == 0 { DEFAULT_STEPS } else { f.steps };
        let answer = bounded(&job, |cancel| {
            buffers::answer(&f, job.request, input, &Limits::MAX, &mut Work::new(steps, cancel))
        })?;
        return Ok(Answer { text: answer.map_err(failure)?, tensors: vec![] });
    }
    let held = buffers::named(job.request, &input).map_err(failure)?;
    let a = bounded(&job, |cancel| answer_about(&f, held.as_deref(), &Limits::MAX, cancel))?;
    if a.what == REFUSED {
        let text = |tag| a.section(tag).and_then(|s| s.as_text().map(str::to_owned)).unwrap_or_default();
        let code = text(1);
        let failed = code == Code::OutOfMemory.as_str() || code == Code::WorkBudget.as_str();
        return Err(if failed { Failure::failed(&code, text(2)) } else { Failure::refused(&code, text(2)) });
    }
    Ok(Answer { text: format!("{{\"steps\":{}}}", a.steps), tensors: a.sections.into_iter().map(tensor).collect() })
}

/// Runs a kernel and passes a cancel or the deadline on to it.
fn bounded<T>(job: &Job<'_>, kernel: impl FnOnce(Cancel) -> T) -> Result<T, Failure> {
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
