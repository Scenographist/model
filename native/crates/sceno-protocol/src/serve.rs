//! The loop of a compute process: one request at a time, cancel at any moment.
//!
//! The parent writes a 32-byte key and then frames to the input. The process
//! answers on its output and logs only to stderr. When the input ends, the
//! parent is gone and the process stops, also in the middle of a job.

use crate::control::{
    Capability, Control, Device, DeviceKind, Evidence, EvidenceKind, Output, Ready, Request, Response, Status,
};
use crate::frame::{Frame, FrameReader, FrameWriter, Tensor, describe};
use crate::{Error, KEY_BYTES, MAX_PAYLOAD_BYTES, Result};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

const REMEMBERED: usize = 4096;
/// As in the contract, `/output/text`, in characters.
const MAX_TEXT: usize = 1_000_000;

fn text_size(control: &Control) -> usize {
    match control {
        Control::Response(r) => r.output.as_ref().map_or(0, |o| o.text.chars().count()),
        _ => 0,
    }
}

/// Set from another thread. A kernel looks at it between steps.
#[derive(Clone, Debug, Default)]
pub struct CancelFlag(Arc<AtomicBool>);
impl CancelFlag {
    pub fn set(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
    pub fn is_set(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

/// An answer that is not a result.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    pub status: Status,
    /// Capital letters, digits and underscores.
    pub code: String,
    pub message: String,
}
impl Failure {
    pub fn refused(code: &str, message: impl Into<String>) -> Failure {
        Failure { status: Status::Refused, code: code.to_owned(), message: message.into() }
    }
    pub fn failed(code: &str, message: impl Into<String>) -> Failure {
        Failure { status: Status::Failed, code: code.to_owned(), message: message.into() }
    }
}

#[derive(Debug)]
pub struct Job<'a> {
    pub request: &'a Request,
    /// The handler owns them and may take them apart without a copy.
    pub tensors: Vec<Tensor>,
    pub cancel: CancelFlag,
    pub deadline: Instant,
}
impl Job<'_> {
    /// Call it often enough to stop in time.
    pub fn check(&self) -> std::result::Result<(), Failure> {
        check(&self.cancel, self.deadline)
    }
}
fn check(cancel: &CancelFlag, deadline: Instant) -> std::result::Result<(), Failure> {
    if cancel.is_set() {
        return Err(Failure {
            status: Status::Cancelled,
            code: "CANCELLED".to_owned(),
            message: "the caller cancelled".to_owned(),
        });
    }
    if Instant::now() > deadline {
        return Err(Failure::failed("DEADLINE_EXCEEDED", "the time budget is used up"));
    }
    Ok(())
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Answer {
    /// Canonical JSON under the output schema of the request.
    pub text: String,
    pub tensors: Vec<Tensor>,
}
pub type Handler = fn(Job<'_>) -> std::result::Result<Answer, Failure>;

#[derive(Clone, Debug)]
pub struct Worker {
    pub name: String,
    pub version: String,
    pub build: String,
    pub evidence: EvidenceKind,
    pub handlers: Vec<(Capability, Handler)>,
    /// When set, a request for another profile is refused.
    pub profile_sha256: Option<String>,
    /// Devices, each with the reason why it is not available. Results come from the first available one.
    pub devices: Vec<(Device, Option<String>)>,
    pub max_payload_bytes: u64,
}
impl Worker {
    /// A process that computes on the CPU.
    pub fn cpu(name: &str, version: &str, build: &str) -> Worker {
        Worker {
            name: name.to_owned(),
            version: version.to_owned(),
            build: build.to_owned(),
            evidence: EvidenceKind::Computed,
            handlers: Vec::new(),
            profile_sha256: None,
            devices: vec![(Device { kind: DeviceKind::Cpu, name: "cpu".to_owned() }, None)],
            max_payload_bytes: MAX_PAYLOAD_BYTES,
        }
    }
    #[must_use]
    pub fn with(mut self, name: &str, version: u64, handler: Handler) -> Worker {
        self.handlers.push((Capability { name: name.to_owned(), version }, handler));
        self
    }
    fn ready(&self) -> Control {
        let mut capabilities: Vec<Capability> = self.handlers.iter().map(|h| h.0.clone()).collect();
        capabilities.sort_by(|a, b| (&a.name, a.version).cmp(&(&b.name, b.version)));
        Control::Ready(Ready {
            runtime: (self.name.clone(), self.version.clone()),
            build: self.build.clone(),
            capabilities,
            devices: self.devices.clone(),
            max_payload_bytes: self.max_payload_bytes,
        })
    }
    fn compute(
        &self,
        request: &Request,
        tensors: Vec<Tensor>,
        cancel: CancelFlag,
        started: Instant,
    ) -> std::result::Result<Answer, Failure> {
        let handler = self
            .handlers
            .iter()
            .find(|h| h.0 == request.capability)
            .ok_or_else(|| Failure::refused("CAPABILITY_NOT_SERVED", "this process does not serve that capability"))?
            .1;
        if self.profile_sha256.as_ref().is_some_and(|p| *p != request.profile.2) {
            return Err(Failure::refused("PROFILE_NOT_SERVED", "this process runs another profile"));
        }
        let deadline = started + Duration::from_millis(request.budget.max_wall_ms);
        check(&cancel, deadline)?;
        let job = Job { request, tensors, cancel: cancel.clone(), deadline };
        let answer = catch_unwind(AssertUnwindSafe(|| handler(job)))
            .map_err(|_| Failure::failed("INTERNAL_ERROR", "the handler stopped"))??;
        check(&cancel, deadline)?;
        let size = answer.text.len() as u64 + answer.tensors.iter().map(|t| t.data.len() as u64).sum::<u64>();
        if size > request.budget.max_output_bytes {
            let most = request.budget.max_output_bytes;
            return Err(Failure::failed("OUTPUT_TOO_LARGE", format!("{size} bytes; the budget is {most}")));
        }
        Ok(answer)
    }
    fn respond(
        &self,
        request: &Request,
        sha256: &str,
        result: std::result::Result<Answer, Failure>,
        started: Instant,
    ) -> (Control, Vec<Tensor>) {
        let result = result.and_then(|a| match describe(&a.tensors) {
            Ok(infos) => Ok((a, infos)),
            Err(e) => Err(Failure::failed("INTERNAL_ERROR", e.message)),
        });
        let (status, output, error, tensors, buffers) = match result {
            Ok((a, infos)) => (
                Status::Completed,
                Some(Output { schema: request.output.clone(), text: a.text }),
                None,
                a.tensors,
                infos,
            ),
            Err(f) => {
                let message = f.message.chars().take(1000).collect();
                (f.status, None, Some((f.code, message)), Vec::new(), Vec::new())
            }
        };
        let device = self
            .devices
            .iter()
            .find(|d| d.1.is_none())
            .map_or_else(|| Device { kind: DeviceKind::Cpu, name: "none".to_owned() }, |d| d.0.clone());
        let control = Control::Response(Box::new(Response {
            request_id: request.request_id.clone(),
            request_sha256: sha256.to_owned(),
            status,
            output,
            error,
            buffers,
            wall_ms: started.elapsed().as_millis() as u64,
            peak_memory_bytes: peak_memory(),
            evidence: Evidence {
                kind: self.evidence,
                runtime: (self.name.clone(), self.version.clone()),
                build: self.build.clone(),
                device,
                profile_sha256: request.profile.2.clone(),
            },
        }));
        (control, tensors)
    }
}

/// The most memory this process has had, where the system says so in a file.
fn peak_memory() -> Option<u64> {
    let status = std::fs::read_to_string("/proc/self/status").ok()?;
    let line = status.lines().find(|l| l.starts_with("VmHWM:"))?;
    line.split_whitespace().nth(1)?.parse::<u64>().ok()?.checked_mul(1024)
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The oldest entries are forgotten first.
#[derive(Debug, Default)]
struct Memory {
    known: HashMap<String, String>,
    order: VecDeque<String>,
}
impl Memory {
    /// What was stored under this key before, or the new value.
    fn put(&mut self, key: &str, value: &str) -> &str {
        if !self.known.contains_key(key) {
            if self.order.len() == REMEMBERED
                && let Some(oldest) = self.order.pop_front()
            {
                self.known.remove(&oldest);
            }
            self.order.push_back(key.to_owned());
        }
        self.known.entry(key.to_owned()).or_insert_with(|| value.to_owned())
    }
}

type Work = (Request, String, Vec<Tensor>, CancelFlag);
#[derive(Debug, Default)]
struct State {
    /// The cancellation id of the job that runs.
    current: Option<(String, CancelFlag)>,
    seen: Memory,
    cancelled_early: Memory,
}

fn listen<R: Read, W: Write>(
    worker: &Worker,
    mut reader: FrameReader<R>,
    writer: &Mutex<FrameWriter<W>>,
    state: &Mutex<State>,
    work: &Sender<Work>,
) -> Result<()> {
    while let Some(Frame { control, control_sha256, tensors }) = reader.read()? {
        let request = match control {
            Control::Cancel(c) => {
                let mut s = lock(state);
                match &s.current {
                    Some((id, flag)) if *id == c.cancellation_id => flag.set(),
                    _ => {
                        s.cancelled_early.put(&c.cancellation_id, "");
                    }
                }
                continue;
            }
            Control::Request(r) => *r,
            Control::Response(_) | Control::Ready(_) => {
                return Err(Error::new("BAD_FRAME", "only a request or a cancel may arrive here"));
            }
        };
        let mut s = lock(state);
        let refusal = if s.seen.put(&request.request_id, &control_sha256) != control_sha256 {
            Failure::refused("REQUEST_ID_REUSED", "this request id was used for another request")
        } else if s.current.is_some() {
            Failure::refused("BUSY", "one request at a time")
        } else {
            let flag = CancelFlag::default();
            if s.cancelled_early.known.contains_key(&request.cancellation_id) {
                flag.set();
            }
            s.current = Some((request.cancellation_id.clone(), flag.clone()));
            drop(s);
            if work.send((request, control_sha256, tensors, flag)).is_err() {
                return Ok(());
            }
            continue;
        };
        drop(s);
        let (control, _) = worker.respond(&request, &control_sha256, Err(refusal), Instant::now());
        lock(writer).write(&control, &[])?;
    }
    Ok(())
}

/// Serves until the input ends. `leave` is called when it ends during a job or
/// after a broken frame, and must end the process: a kernel cannot be stopped
/// from outside. Without a job, `serve` returns.
pub fn serve<R, W>(worker: &Worker, mut input: R, output: W, leave: fn(u8)) -> Result<()>
where
    R: Read + Send,
    W: Write + Send,
{
    let mut key = [0u8; KEY_BYTES];
    if input.read_exact(&mut key).is_err() {
        return Ok(());
    }
    let writer = Mutex::new(FrameWriter::new(output, key));
    lock(&writer).write(&worker.ready(), &[])?;
    let reader = FrameReader::new(input, key, worker.max_payload_bytes);
    let state = Mutex::new(State::default());
    let (send, receive): (Sender<Work>, Receiver<Work>) = channel();
    std::thread::scope(|scope| {
        let listener = scope.spawn(|| {
            let send = send;
            let result = listen(worker, reader, &writer, &state, &send);
            if let Err(e) = &result {
                eprintln!("channel closed: {e}");
                leave(3);
            } else if lock(&state).current.is_some() {
                leave(0);
            }
            result
        });
        while let Ok((request, sha256, tensors, cancel)) = receive.recv() {
            let started = Instant::now();
            let result = worker.compute(&request, tensors, cancel, started);
            let (control, tensors) = worker.respond(&request, &sha256, result, started);
            // The next request may come as soon as this answer is out.
            lock(&state).current = None;
            let sent = lock(&writer).write(&control, &tensors);
            let sent = sent.or_else(|e| {
                // Nothing was written: the answer itself is not allowed, most often because it is too long.
                let code = match e.code {
                    "CHANNEL_CLOSED" => return Err(e),
                    "FRAME_TOO_LARGE" => "OUTPUT_TOO_LARGE",
                    _ if text_size(&control) > MAX_TEXT => "OUTPUT_TOO_LARGE",
                    _ => "INTERNAL_ERROR",
                };
                let failure = Failure::failed(code, "the answer does not fit into a frame");
                let (control, _) = worker.respond(&request, &sha256, Err(failure), started);
                lock(&writer).write(&control, &[])
            });
            if sent.is_err() {
                leave(1);
            }
        }
        listener.join().unwrap_or_else(|_| Err(Error::new("CHANNEL_CLOSED", "the reader stopped")))
    })
}

/// `main` of a compute process.
pub fn serve_stdio(worker: &Worker) -> ExitCode {
    fn leave(code: u8) {
        std::process::exit(i32::from(code));
    }
    match serve(worker, std::io::stdin(), std::io::BufWriter::new(std::io::stdout()), leave) {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => ExitCode::from(3),
    }
}
