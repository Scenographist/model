//! Serves two read-only questions about a mesh over the native channel.
//!
//! The input is two buffers: `positions`, f64 in threes, and `triangles`, u32 in
//! threes. The answer is canonical JSON. A mesh that is not solid is an answer
//! with its defect, not an error. Nothing here knows a scene or writes to one.

use sceno_geometry::{Mesh, Solid, Topology, topology};
use sceno_protocol::{Answer, Dtype, Failure, Job, Tensor, Worker, serve_stdio};
use sceno_types::{
    Cancel, Code, Error, IndexType, Layout, Limits, P3, ScalarType, Tri, Work, read_indices, read_positions,
};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::Thread;
use std::time::Duration;

/// More work than any mesh within the limits needs in the time of a request.
const STEPS: u64 = 1_000_000_000;

fn failure(e: &Error) -> Failure {
    match e.code {
        Code::OutOfMemory | Code::WorkBudget => Failure::failed(e.code.as_str(), e.detail.clone()),
        _ => Failure::refused(e.code.as_str(), e.detail.clone()),
    }
}
fn input<'a>(tensors: &'a [Tensor], name: &str, dtype: Dtype) -> Result<&'a Tensor, Failure> {
    tensors
        .iter()
        .find(|t| t.name == name && t.dtype == dtype && t.shape.len() == 2 && t.shape.get(1) == Some(&3))
        .ok_or_else(|| Failure::refused("MALFORMED_INPUT", format!("{name} has to be there, in rows of three")))
}
fn mesh(tensors: &[Tensor], limits: &Limits) -> Result<(Vec<P3>, Vec<Tri>), Failure> {
    if tensors.len() != 2 {
        return Err(Failure::refused("MALFORMED_INPUT", "a mesh is two buffers"));
    }
    let (p, t) = (input(tensors, "positions", Dtype::F64)?, input(tensors, "triangles", Dtype::U32)?);
    let points = read_positions(&p.data, ScalarType::F64, Layout::packed(p.data.len() / 24), limits)
        .map_err(|e| failure(&e))?
        .points;
    let triangles = read_indices(&t.data, IndexType::U32, Layout::packed(t.data.len() / 4), points.len(), limits)
        .map_err(|e| failure(&e))?
        .triangles;
    Ok((points, triangles))
}

/// Keys in the order of canonical JSON.
fn counts(t: &Topology) -> String {
    let genus = t.genus.map_or_else(|| "null".to_owned(), |g| g.to_string());
    format!(
        "\"boundaryEdges\":{},\"coincidentVertices\":{},\"components\":{},\"degenerateFaces\":{},\"duplicateFaces\":{},\"edges\":{},\"eulerCharacteristic\":{},\"faces\":{},\"genus\":{genus},\"inconsistentEdges\":{},\"nonManifoldEdges\":{},\"nonManifoldVertices\":{},\"unusedVertices\":{},\"vertices\":{},\"watertight\":{}",
        t.boundary_edges,
        t.coincident_vertices,
        t.components,
        t.degenerate_faces,
        t.duplicate_faces,
        t.edges,
        t.euler_characteristic,
        t.faces,
        t.inconsistent_edges,
        t.non_manifold_edges,
        t.non_manifold_vertices,
        t.unused_vertices,
        t.vertices,
        t.watertight
    )
}

/// Runs a kernel and passes a cancel or the deadline on to it.
fn bounded<T>(job: &Job<'_>, kernel: impl FnOnce(&mut Work) -> Result<T, Error>) -> Result<T, Failure> {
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
        kernel(&mut Work::new(STEPS, cancel.clone()))
    });
    job.check()?;
    result.map_err(|e| failure(&e))
}
/// Ends the watcher also when a kernel panics. Otherwise the scope would wait for it until the deadline.
struct Done<'a>(&'a AtomicBool, Thread);
impl Drop for Done<'_> {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
        self.1.unpark();
    }
}

fn mesh_topology(job: Job<'_>) -> Result<Answer, Failure> {
    let limits = Limits::default();
    let (points, triangles) = mesh(&job.tensors, &limits)?;
    let t = bounded(&job, |work| topology(&Mesh::new(&points, &triangles, &limits)?, work))?;
    Ok(Answer { text: format!("{{{}}}", counts(&t)), tensors: Vec::new() })
}

fn mesh_solid(job: Job<'_>) -> Result<Answer, Failure> {
    let limits = Limits::default();
    let (points, triangles) = mesh(&job.tensors, &limits)?;
    let verdict = bounded(&job, |work| Solid::check(Mesh::new(&points, &triangles, &limits)?, work))?;
    Ok(match verdict {
        // The volume goes as a buffer: Rust writes some numbers in another way than JSON.
        Ok(s) => Answer {
            text: "{\"defect\":null,\"solid\":true}".to_owned(),
            tensors: vec![Tensor::from_f64("volume", &[2], &[s.volume().value, s.volume().error])],
        },
        Err((_, d)) => {
            Answer { text: format!("{{\"defect\":\"{}\",\"solid\":false}}", d.as_str()), tensors: Vec::new() }
        }
    })
}

fn main() -> ExitCode {
    serve_stdio(
        &Worker::cpu("sceno-compute", env!("CARGO_PKG_VERSION"), env!("CARGO_PKG_VERSION"))
            .with("mesh.solid", 1, mesh_solid)
            .with("mesh.topology", 1, mesh_topology),
    )
}
