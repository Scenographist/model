//! What one question about a mesh costs inside the process, stage by stage. The bytes of the request come from a file.
//! `cargo run --release --locked -p sceno-ffi --example stages -- <file> [repeats]`, or `scripts/native-stages.ts`.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::indexing_slicing)]
use sceno_ffi::channel::{section, tensor};
use sceno_ffi::frame::Frame;
use sceno_ffi::ops::{MESH_TOPOLOGY, POSITIONS, TRIANGLES, answer};
use sceno_geometry::{Mesh, Solid, topology};
use sceno_protocol::{FrameReader, KEY_BYTES, MAX_PAYLOAD_BYTES, describe};
use sceno_types::{IndexType, Layout, Limits, ScalarType, Work, read_indices, read_positions};
use std::hint::black_box;
use std::time::Instant;

const STAGES: [&str; 7] = ["readAndHash", "copyOut", "validate", "topology", "solidExtra", "describe", "wholeAnswer"];

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let bytes = std::fs::read(&a[0]).unwrap();
    let repeats: usize = a.get(1).map_or(41, |x| x.parse().unwrap());
    let limits = &Limits::MAX;
    let mut ms: [Vec<f64>; 7] = Default::default();
    let mut said = String::new();
    // The first three warm up.
    for round in 0..repeats + 3 {
        let mut at = Instant::now();
        let mut took = Vec::with_capacity(7);
        let mut lap = |at: &mut Instant| {
            took.push(at.elapsed().as_secs_f64() * 1e3);
            *at = Instant::now();
        };
        let got =
            FrameReader::new(black_box(bytes.as_slice()), [7; KEY_BYTES], MAX_PAYLOAD_BYTES).read().unwrap().unwrap();
        let sections = got.tensors.into_iter().map(|t| section(t).ok().unwrap()).collect();
        let f = Frame { what: MESH_TOPOLOGY, id: 1, steps: 0, sections };
        lap(&mut at);
        let (p, t) = (f.section(POSITIONS).unwrap(), f.section(TRIANGLES).unwrap());
        let points = read_positions(&p.bytes, ScalarType::F64, Layout::packed(p.count() / 3), limits).unwrap().points;
        let faces = read_indices(&t.bytes, IndexType::U32, Layout::packed(t.count()), points.len(), limits).unwrap();
        lap(&mut at);
        let mesh = Mesh::new(&points, &faces.triangles, limits).unwrap();
        lap(&mut at);
        let counted = topology(&mesh, &mut Work::unbounded()).unwrap();
        lap(&mut at);
        black_box(Solid::check(mesh, &mut Work::unbounded()).unwrap().unwrap());
        lap(&mut at);
        // The solid check counts the topology once more; what is left is the volume and the search for crossings.
        took[4] -= took[3];
        let mut at = Instant::now();
        let out = answer(&f, limits);
        let whole = at.elapsed().as_secs_f64() * 1e3;
        at = Instant::now();
        black_box(describe(&out.sections.into_iter().map(tensor).collect::<Vec<_>>()).unwrap());
        took.push(at.elapsed().as_secs_f64() * 1e3);
        took.push(whole);
        if round >= 3 {
            took.iter().zip(&mut ms).for_each(|(x, all)| all.push(*x));
        }
        said = format!(
            "{{\"vertices\":{},\"edges\":{},\"faces\":{},\"components\":{},\"boundaryEdges\":{},\"nonManifoldEdges\":{},\"nonManifoldVertices\":{},\"inconsistentEdges\":{},\"degenerateFaces\":{},\"duplicateFaces\":{},\"watertight\":{},\"genus\":{}}}",
            counted.vertices,
            counted.edges,
            counted.faces,
            counted.components,
            counted.boundary_edges,
            counted.non_manifold_edges,
            counted.non_manifold_vertices,
            counted.inconsistent_edges,
            counted.degenerate_faces,
            counted.duplicate_faces,
            counted.watertight,
            counted.genus.unwrap_or(-1),
        );
    }
    let rows: Vec<String> = STAGES
        .iter()
        .zip(&mut ms)
        .map(|(name, xs)| {
            xs.sort_by(f64::total_cmp);
            format!("\"{name}\":[{:.4},{:.4}]", xs[xs.len() / 2], xs[(xs.len() * 95 / 100).min(xs.len() - 1)])
        })
        .collect();
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let peak =
        status.lines().find_map(|l| l.strip_prefix("VmHWM:")?.trim().strip_suffix(" kB")?.trim().parse::<u64>().ok());
    println!(
        "{{\"samples\":{repeats},\"p50p95\":{{{}}},\"peakMb\":{},\"counts\":{said}}}",
        rows.join(","),
        peak.unwrap_or(0) / 1024
    );
}
