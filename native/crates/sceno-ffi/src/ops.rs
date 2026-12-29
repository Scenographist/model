//! The operations a caller can ask for. Each takes typed sections and gives typed sections.

use crate::buffers::Kept;
use crate::frame::{Frame, Kind, Section};
use sceno_geometry::{Defect, FrozenMesh, Mesh, Solid, Topology, topology};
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
/// These three are answered in `buffers`, which knows who asks.
pub const BUFFER_KEEP: u32 = 10;
pub const BUFFER_DROP: u32 = 11;
pub const BUFFER_WITHDRAW: u32 = 12;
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
    (BUFFER_KEEP, "buffer.keep"),
    (BUFFER_DROP, "buffer.drop"),
    (BUFFER_WITHDRAW, "buffer.withdraw"),
];

/// Sections of a mesh in a request: positions as three `f64` or `f32`, corners as `u32`.
pub const POSITIONS: u32 = 1;
pub const TRIANGLES: u32 = 2;

pub(crate) fn twice() -> Error {
    Error::malformed("the geometry is named and sent as well; it has to be one of the two")
}
/// The mesh in this frame, with every number checked.
pub(crate) fn sent_mesh(f: &Frame, limits: &Limits) -> Result<FrozenMesh> {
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
    FrozenMesh::new(points, triangles, limits)
}
/// The mesh that is already there, or the one in this frame.
enum Given<'a> {
    Held(&'a FrozenMesh),
    Sent(FrozenMesh),
}
impl Given<'_> {
    fn view(&self) -> Mesh<'_> {
        match self {
            Given::Held(m) => m.view(),
            Given::Sent(m) => m.view(),
        }
    }
}
fn mesh<'a>(f: &Frame, held: Option<&'a Kept>, limits: &Limits) -> Result<Given<'a>> {
    match held {
        None => sent_mesh(f, limits).map(Given::Sent),
        Some(_) if f.find(POSITIONS).is_some() || f.find(TRIANGLES).is_some() => Err(twice()),
        Some(Kept::Mesh(m)) => Ok(Given::Held(m)),
        Some(Kept::Boxes(_)) => Err(not_for_this()),
    }
}
pub(crate) fn not_for_this() -> Error {
    Error::new(Code::Unsupported, "what is held cannot answer this operation")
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

fn run(f: &Frame, held: Option<&Kept>, limits: &Limits, work: &mut Work) -> Result<Vec<Section>> {
    if held.is_some_and(|k| !k.answers(f.what)) {
        return Err(not_for_this());
    }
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
            let given = mesh(f, held, limits)?;
            let m = given.view();
            work.take((m.vertices().len() + m.triangles().len()) as u64)?;
            Ok(vec![Section::text(1, &mesh_digest(m.vertices(), m.triangles()).to_string())])
        }
        MESH_TOPOLOGY => Ok(vec![counts(&topology(&mesh(f, held, limits)?.view(), work)?)]),
        MESH_SOLID => {
            let given = mesh(f, held, limits)?;
            Ok(match Solid::check(given.view(), work)? {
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
        LAYOUT_SOLVE => crate::layout::solve(f, limits, work),
        LAYOUT_CONFIRM => crate::layout::confirm(f, limits, work),
        GLB_READ => crate::glb::read(f, limits, work),
        BOXES_ASK => {
            let index = held.and_then(|k| if let Kept::Boxes(b) = k { Some(b) } else { None });
            crate::boxes::ask(f, index, limits, work)
        }
        SCENE_ASK => crate::scene::ask(f, limits, work),
        n => Err(Error::new(Code::Unsupported, format!("there is no operation {n}"))),
    }
}

/// Answers one call. A refusal is an answer as well.
pub fn answer(f: &Frame, limits: &Limits) -> Frame {
    answer_until(f, limits, Cancel::default())
}
/// The same, with a switch that another thread can set.
pub fn answer_until(f: &Frame, limits: &Limits, cancel: Cancel) -> Frame {
    answer_about(f, None, limits, cancel)
}
/// The same, about geometry that is already in the process.
pub fn answer_about(f: &Frame, held: Option<&Kept>, limits: &Limits, cancel: Cancel) -> Frame {
    let allowed = if f.steps == 0 { DEFAULT_STEPS } else { f.steps };
    let mut work = Work::new(allowed, cancel);
    match run(f, held, limits, &mut work) {
        Ok(sections) => Frame { what: crate::frame::DONE, id: f.id, steps: allowed - work.left(), sections },
        Err(e) => Frame::refusal(f.id, &e),
    }
}
