//! What a question costs inside the process when its geometry is sent along, part by part. The request is a file that
//! `scripts/native-buffer-bench.ts` wrote. `held <mesh|boxes> <file> [repeats]`
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::indexing_slicing)]
use sceno_ffi::channel::section;
use sceno_ffi::frame::Frame;
use sceno_ffi::ops::{BOXES_ASK, MESH_TOPOLOGY, POSITIONS, TRIANGLES, answer};
use sceno_geometry::{Aabb, CheckedMesh, Tree, topology};
use sceno_protocol::{FrameReader, KEY_BYTES, MAX_PAYLOAD_BYTES};
use sceno_types::{Digest, IndexType, Layout, Limits, ScalarType, Work, read_indices, read_positions};
use std::hint::black_box;
use std::time::Instant;

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let bytes = std::fs::read(&a[1]).unwrap();
    let repeats: usize = a.get(2).map_or(20, |x| x.parse().unwrap());
    let (boxes, limits) = (a[0] == "boxes", &Limits::MAX);
    let names: &[&str] = if boxes {
        &["readHashAndUnpack", "ofItHashing", "wholeAnswer", "ofItTheTree"]
    } else {
        &["readHashAndUnpack", "ofItHashing", "wholeAnswer", "ofItCopyingOut", "ofItChecking", "ofItTheKernel"]
    };
    let mut ms: Vec<Vec<f64>> = vec![vec![]; names.len()];
    for round in 0..repeats + 3 {
        let mut took = Vec::with_capacity(names.len());
        let mut at = Instant::now();
        let mut lap = |at: &mut Instant| {
            took.push(at.elapsed().as_secs_f64() * 1e3);
            *at = Instant::now();
        };
        let mut reader = FrameReader::new(black_box(bytes.as_slice()), [7; KEY_BYTES], MAX_PAYLOAD_BYTES);
        let got = reader.read().unwrap().unwrap();
        lap(&mut at);
        got.tensors.iter().for_each(|t| {
            black_box(Digest::of(&t.data));
        });
        lap(&mut at);
        let sections = got.tensors.into_iter().map(|t| section(t).ok().unwrap()).collect();
        let f = Frame { what: if boxes { BOXES_ASK } else { MESH_TOPOLOGY }, id: 1, steps: 0, sections };
        at = Instant::now();
        black_box(answer(&f, limits));
        lap(&mut at);
        if boxes {
            let numbers: Vec<f64> =
                f.section(1).unwrap().bytes.as_chunks().0.iter().map(|b| f64::from_le_bytes(*b)).collect();
            let all = numbers.as_chunks::<6>().0.iter();
            let all = all.map(|b| Aabb { min: [b[0], b[1], b[2]], max: [b[3], b[4], b[5]] }).collect();
            at = Instant::now();
            black_box(Tree::build(all, &mut Work::unbounded()).unwrap());
            lap(&mut at);
        } else {
            let (p, t) = (f.section(POSITIONS).unwrap(), f.section(TRIANGLES).unwrap());
            let points = read_positions(&p.bytes, ScalarType::F64, Layout::packed(p.count() / 3), limits).unwrap();
            let count = points.points.len();
            let faces = read_indices(&t.bytes, IndexType::U32, Layout::packed(t.count()), count, limits).unwrap();
            lap(&mut at);
            let mesh = CheckedMesh::new(points.points, faces.triangles, limits).unwrap();
            lap(&mut at);
            black_box(topology(&mesh.view(), &mut Work::unbounded()).unwrap());
            lap(&mut at);
        }
        if round >= 3 {
            took.iter().zip(&mut ms).for_each(|(x, all)| all.push(*x));
        }
    }
    let rows: Vec<String> = names
        .iter()
        .zip(&ms)
        .map(|(n, xs)| format!("\"{n}\":[{}]", xs.iter().map(|x| format!("{x:.4}")).collect::<Vec<_>>().join(",")))
        .collect();
    println!("{{{}}}", rows.join(","));
}
