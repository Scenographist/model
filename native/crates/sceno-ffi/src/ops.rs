//! The operations a caller can ask for. Each takes typed sections and gives typed sections.

use crate::frame::{Frame, Kind, Section, VERSION};
use sceno_types::*;

/// Steps of a call that names no number.
pub const DEFAULT_STEPS: u64 = 1_000_000_000;

pub const DESCRIBE: u32 = 1;
pub const MESH_DIGEST: u32 = 2;
/// Number and name of every operation.
pub const OPERATIONS: &[(u32, &str)] = &[(DESCRIBE, "describe"), (MESH_DIGEST, "mesh.digest")];

/// Sections of a mesh in a request: positions as three `f64` or `f32`, corners as `u32`.
pub const POSITIONS: u32 = 1;
pub const TRIANGLES: u32 = 2;

fn mesh(f: &Frame, limits: &Limits) -> Result<(Vec<P3>, Vec<Tri>)> {
    let (p, t) = (f.section(POSITIONS)?, f.section(TRIANGLES)?);
    let kind = match p.kind {
        Kind::F64 => ScalarType::F64,
        Kind::F32 => ScalarType::F32,
        _ => return Err(Error::malformed("positions have to be f64 or f32")),
    };
    if !p.count().is_multiple_of(3) || t.kind != Kind::U32 {
        return Err(Error::malformed("positions come in threes, and triangles as u32"));
    }
    let points = read_positions(&p.bytes, kind, Layout::packed(p.count() / 3), limits)?.points;
    let triangles = read_indices(&t.bytes, IndexType::U32, Layout::packed(t.count()), points.len(), limits)?.triangles;
    Ok((points, triangles))
}

/// The digest that `meshDigest` of `src/spatial/geometry/acceleration.ts` gives.
pub fn mesh_digest(points: &[P3], triangles: &[Tri]) -> Digest {
    let mut h = Hasher::default();
    h.u64(points.len() as u64);
    points.iter().flatten().for_each(|x| {
        h.f64(*x);
    });
    h.u64(triangles.len() as u64);
    triangles.iter().flatten().for_each(|i| {
        h.u64(u64::from(*i));
    });
    h.finish()
}

fn run(f: &Frame, limits: &Limits, work: &mut Work) -> Result<Vec<Section>> {
    match f.what {
        DESCRIBE => {
            let names: Vec<_> = OPERATIONS.iter().map(|(n, s)| format!("{n} {s}")).collect();
            Ok(vec![
                Section::text(1, concat!("sceno-native ", env!("CARGO_PKG_VERSION"))),
                Section::text(2, &names.join("\n")),
                Section::u64s(3, &[u64::from(VERSION), u64::from(ERROR_VERSION)]),
                Section::u64s(
                    4,
                    &[limits.vertices, limits.triangles, limits.objects, limits.bytes, limits.results]
                        .map(|x| x as u64),
                ),
            ])
        }
        MESH_DIGEST => {
            let (points, triangles) = mesh(f, limits)?;
            work.take((points.len() + triangles.len()) as u64)?;
            Ok(vec![Section::text(1, &mesh_digest(&points, &triangles).to_string())])
        }
        n => Err(Error::new(Code::Unsupported, format!("there is no operation {n}"))),
    }
}

/// Answers one request. A refusal is an answer as well.
pub fn answer(f: &Frame, limits: &Limits) -> Frame {
    let allowed = if f.steps == 0 { DEFAULT_STEPS } else { f.steps };
    let mut work = Work::steps(allowed);
    match run(f, limits, &mut work) {
        Ok(sections) => Frame { what: crate::frame::DONE, id: f.id, steps: allowed - work.left(), sections },
        Err(e) => Frame::refusal(f.id, &e),
    }
}
