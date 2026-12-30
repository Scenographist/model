//! The operations a caller can ask for. Each takes typed sections and gives typed sections.

use crate::frame::{Frame, Kind, Section};
use sceno_geometry::{CheckedMesh, Defect, Mesh, Solid, Topology, topology};
use sceno_types::*;

/// Steps of a call that names no number.
pub const DEFAULT_STEPS: u64 = 1_000_000_000;

pub const DESCRIBE: u32 = 1;
pub const MESH_DIGEST: u32 = 2;
pub const MESH_TOPOLOGY: u32 = 3;
pub const MESH_SOLID: u32 = 4;
pub const SCENE_ASK: u32 = 5;
pub const BOXES_ASK: u32 = 6;
pub const LAYOUT_SOLVE: u32 = 7;
pub const LAYOUT_CONFIRM: u32 = 8;
pub const GLB_READ: u32 = 9;
/// 10 to 12 are spoken for by #326.
pub const SCENE_CHANGES: u32 = 13;
pub const PLAN_FACTS: u32 = 14;
pub const SCENE_SIGHT: u32 = 15;
/// Number and name of every operation.
pub const OPERATIONS: &[(u32, &str)] = &[
    (DESCRIBE, "native.describe"),
    (MESH_DIGEST, "mesh.digest"),
    (MESH_TOPOLOGY, "mesh.topology"),
    (MESH_SOLID, "mesh.solid"),
    (SCENE_ASK, "scene.ask"),
    (BOXES_ASK, "boxes.ask"),
    (LAYOUT_SOLVE, "layout.solve"),
    (LAYOUT_CONFIRM, "layout.confirm"),
    (GLB_READ, "glb.read"),
    (SCENE_CHANGES, "scene.changes"),
    (PLAN_FACTS, "plan.facts"),
    (SCENE_SIGHT, "scene.sight"),
];

/// Sections of a mesh in a request: positions as three `f64` or `f32`, corners as `u32`.
pub const POSITIONS: u32 = 1;
pub const TRIANGLES: u32 = 2;

pub(crate) fn mesh(f: &Frame, limits: &Limits) -> Result<CheckedMesh> {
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
    CheckedMesh::new(points, triangles, limits)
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

/// The order of the numbers is part of the interface: see docs/native/interface.md.
fn counts(t: &Topology) -> Section {
    let flag = |x: Option<i64>| x.map_or([0, 0], |x| [1, x.cast_unsigned()]);
    let [has_genus, genus] = flag(t.genus);
    let n = [
        t.vertices,
        t.edges,
        t.faces,
        t.components,
        t.boundary_edges,
        t.non_manifold_edges,
        t.non_manifold_vertices,
        t.inconsistent_edges,
        t.degenerate_faces,
        t.duplicate_faces,
        t.unused_vertices,
        t.coincident_vertices,
    ];
    let mut all: Vec<u64> = n.iter().map(|x| *x as u64).collect();
    all.extend([t.euler_characteristic.cast_unsigned(), u64::from(t.watertight), has_genus, genus]);
    Section::u64s(1, &all)
}

pub(crate) fn topology_of(mesh: Mesh<'_>, work: &mut Work) -> Result<Vec<Section>> {
    Ok(vec![counts(&topology(&mesh, work)?)])
}
pub(crate) fn solid_of(mesh: Mesh<'_>, work: &mut Work) -> Result<Vec<Section>> {
    Ok(match Solid::check(mesh, work)? {
        Ok(s) => vec![counts(s.topology()), Section::f64s(2, &[s.volume().value, s.volume().error])],
        Err((t, d)) => {
            let faces: &[u32] = match &d {
                Defect::SelfIntersection(pair) => pair,
                Defect::InwardOrientation(f) | Defect::NestedShell(f) => std::slice::from_ref(f),
                _ => &[],
            };
            let faces: Vec<u64> = faces.iter().map(|f| u64::from(*f)).collect();
            vec![counts(&t), Section::text(3, d.as_str()), Section::u64s(4, &faces)]
        }
    })
}

fn run(f: &Frame, limits: &Limits, work: &mut Work) -> Result<Vec<Section>> {
    match f.what {
        DESCRIBE => {
            let names: Vec<_> = OPERATIONS.iter().map(|(n, s)| format!("{n} {s}")).collect();
            Ok(vec![
                Section::text(1, concat!("sceno-native ", env!("CARGO_PKG_VERSION"))),
                Section::text(2, &names.join("\n")),
                Section::u64s(3, &[u64::from(ERROR_VERSION)]),
                Section::u64s(
                    4,
                    &[limits.vertices, limits.triangles, limits.objects, limits.bytes, limits.results]
                        .map(|x| x as u64),
                ),
            ])
        }
        MESH_DIGEST => {
            let mesh = mesh(f, limits)?;
            let (points, triangles) = (mesh.view().vertices(), mesh.view().triangles());
            work.take((points.len() + triangles.len()) as u64)?;
            Ok(vec![Section::text(1, &mesh_digest(points, triangles).to_string())])
        }
        MESH_TOPOLOGY => topology_of(mesh(f, limits)?.view(), work),
        MESH_SOLID => solid_of(mesh(f, limits)?.view(), work),
        LAYOUT_SOLVE => crate::layout::solve(f, limits, work),
        LAYOUT_CONFIRM => crate::layout::confirm(f, limits, work),
        PLAN_FACTS => crate::layout::facts(f, limits, work),
        GLB_READ => crate::glb::read(f, limits, work),
        BOXES_ASK => crate::boxes::ask(f, limits, work),
        SCENE_ASK => crate::scene::ask(f, limits, work),
        SCENE_CHANGES => crate::scene::changes(f, limits, work),
        SCENE_SIGHT => crate::scene::sight(f, limits, work),
        n => Err(Error::new(Code::Unsupported, format!("there is no operation {n}"))),
    }
}

/// Answers one call. A refusal is an answer as well.
pub fn answer(f: &Frame, limits: &Limits) -> Frame {
    answer_until(f, limits, Cancel::default())
}
/// The same, with a switch that another thread can set.
pub fn answer_until(f: &Frame, limits: &Limits, cancel: Cancel) -> Frame {
    let allowed = if f.steps == 0 { DEFAULT_STEPS } else { f.steps };
    let mut work = Work::new(allowed, cancel);
    match run(f, limits, &mut work) {
        Ok(sections) => Frame { what: crate::frame::DONE, id: f.id, steps: allowed - work.left(), sections },
        Err(e) => Frame::refusal(f.id, &e),
    }
}
