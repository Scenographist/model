//! `glb.read`: a GLB in, its nodes and meshes as text and typed numbers out.

use crate::frame::{Frame, Kind, Section};
use sceno_interop::glb::{self, Look, Range};
use sceno_types::*;
use serde::Serialize;

pub const ANSWER: &str = "sceno.native.glb/v1";
const NOTICE: &str = "Read from the bytes of one file. No application imported it, and no other file was opened.";

pub fn read(f: &Frame, limits: &Limits, work: &mut Work) -> Result<Vec<Section>> {
    let file = f.section(1)?;
    if file.kind != Kind::Bytes {
        return Err(Error::malformed("section 1 holds the bytes of the file"));
    }
    let look = match f.find(2) {
        None => Look::Topology,
        Some(s) if s.kind == Kind::U32 => match *s.bytes {
            [0, 0, 0, 0] => Look::Nothing,
            [1, 0, 0, 0] => Look::Topology,
            [2, 0, 0, 0] => Look::Solid,
            _ => return Err(Error::malformed("section 2 is 0, 1 or 2")),
        },
        Some(_) => return Err(Error::malformed("section 2 is one u32")),
    };
    let g = glb::read(&file.bytes, look, limits, work)?;
    let uris = g.images.iter().filter_map(|i| i.uri.as_deref()).chain(g.buffers.iter().map(String::as_str));
    let answer = Answer {
        contract: ANSWER,
        source: g.source.to_string(),
        generator: g.generator.as_deref(),
        frame: Frame3 { unit: "m", up: "y", handed: "right" },
        nodes: g.nodes.iter().map(Node::from).collect(),
        meshes: g.meshes.iter().map(Mesh::from).collect(),
        materials: g.materials.iter().map(|m| Material { name: m.name.as_deref(), images: &m.images }).collect(),
        images: g
            .images
            .iter()
            .map(|i| Image { name: i.name.as_deref(), mime_type: i.mime.as_deref(), uri: i.uri.as_deref() })
            .collect(),
        cameras: g
            .cameras
            .iter()
            .map(|c| match c {
                glb::Camera::Perspective { yfov, aspect, near, far } => {
                    Camera { kind: "perspective", yfov: Some(*yfov), aspect: *aspect, near: Some(*near), far: *far }
                }
                glb::Camera::Orthographic => {
                    Camera { kind: "orthographic", yfov: None, aspect: None, near: None, far: None }
                }
            })
            .collect(),
        lights: g
            .lights
            .iter()
            .map(|l| Light {
                name: l.name.as_deref(),
                kind: l.kind,
                color: l.color,
                intensity: l.intensity,
                range: l.range,
                inner_cone: l.inner_cone,
                outer_cone: l.outer_cone,
            })
            .collect(),
        motions: g
            .motions
            .iter()
            .map(|m| Motion { node: m.node, times: &m.times, positions: &m.positions, interpolation: m.interpolation })
            .collect(),
        files: uris.map(|uri| File { uri, stays_beside: glb::stays_beside(uri) }).collect(),
        problems: &g.problems,
        unread: &g.unread,
        notice: NOTICE,
    };
    let text = serde_json::to_vec(&answer).map_err(|e| Error::malformed(format!("the answer has no text: {e}")))?;
    let mut positions = reserve(g.positions.len() * 24, "positions")?;
    g.positions.iter().flatten().for_each(|x| positions.extend(x.to_le_bytes()));
    let mut corners = reserve(g.triangles.len() * 12, "triangles")?;
    g.triangles.iter().flatten().for_each(|i| corners.extend(i.to_le_bytes()));
    Ok(vec![
        Section { tag: 1, kind: Kind::Text, bytes: text },
        Section { tag: 2, kind: Kind::F64, bytes: positions },
        Section { tag: 3, kind: Kind::U32, bytes: corners },
    ])
}

// The shape of `NativeGlb` in src/production/receivers/native-glb.ts.
#[derive(Serialize)]
struct Answer<'a> {
    contract: &'a str,
    source: String,
    generator: Option<&'a str>,
    frame: Frame3,
    nodes: Vec<Node<'a>>,
    meshes: Vec<Mesh<'a>>,
    materials: Vec<Material<'a>>,
    images: Vec<Image<'a>>,
    cameras: Vec<Camera>,
    lights: Vec<Light<'a>>,
    motions: Vec<Motion<'a>>,
    files: Vec<File<'a>>,
    problems: &'a [String],
    unread: &'a [String],
    notice: &'a str,
}
#[derive(Serialize)]
struct Frame3 {
    unit: &'static str,
    up: &'static str,
    handed: &'static str,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Node<'a> {
    name: Option<&'a str>,
    id: Option<&'a str>,
    group_for: Option<&'a str>,
    parent: Option<u32>,
    in_scene: bool,
    extended: bool,
    linear: [P3; 3],
    origin: P3,
    axes: Option<[P3; 3]>,
    mesh: Option<u32>,
    camera: Option<u32>,
    light: Option<u32>,
}
impl<'a> From<&'a glb::Node> for Node<'a> {
    fn from(n: &'a glb::Node) -> Self {
        Node {
            name: n.name.as_deref(),
            id: n.id.as_deref(),
            group_for: n.group_for.as_deref(),
            parent: n.parent,
            in_scene: n.in_scene,
            extended: n.extended,
            linear: n.world.linear,
            origin: n.world.origin,
            axes: n.axes,
            mesh: n.mesh,
            camera: n.camera,
            light: n.light,
        }
    }
}
#[derive(Serialize)]
struct Mesh<'a> {
    name: Option<&'a str>,
    primitives: Vec<Primitive>,
    surface: Option<Surface>,
}
#[derive(Serialize)]
struct Primitive {
    positions: [usize; 2],
    triangles: Option<[usize; 2]>,
    material: Option<u32>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Surface {
    vertices: usize,
    edges: usize,
    faces: usize,
    components: usize,
    boundary_edges: usize,
    non_manifold_edges: usize,
    non_manifold_vertices: usize,
    inconsistent_edges: usize,
    degenerate_faces: usize,
    duplicate_faces: usize,
    euler_characteristic: i64,
    watertight: bool,
    genus: Option<i64>,
    #[serde(rename = "volumeM3")]
    volume_m3: Option<[f64; 2]>,
    defect: Option<&'static str>,
}
impl<'a> From<&'a glb::Mesh> for Mesh<'a> {
    fn from(m: &'a glb::Mesh) -> Self {
        let range = |r: Range| [r.start, r.count];
        let surface = m.surface.map(|s| {
            let t = s.topology;
            Surface {
                vertices: t.vertices,
                edges: t.edges,
                faces: t.faces,
                components: t.components,
                boundary_edges: t.boundary_edges,
                non_manifold_edges: t.non_manifold_edges,
                non_manifold_vertices: t.non_manifold_vertices,
                inconsistent_edges: t.inconsistent_edges,
                degenerate_faces: t.degenerate_faces,
                duplicate_faces: t.duplicate_faces,
                euler_characteristic: t.euler_characteristic,
                watertight: t.watertight,
                genus: t.genus,
                volume_m3: s.solid.and_then(std::result::Result::ok),
                defect: s.solid.and_then(std::result::Result::err),
            }
        });
        let parts = m.primitives.iter().map(|p| Primitive {
            positions: range(p.positions),
            triangles: p.triangles.map(range),
            material: p.material,
        });
        Mesh { name: m.name.as_deref(), primitives: parts.collect(), surface }
    }
}
#[derive(Serialize)]
struct Material<'a> {
    name: Option<&'a str>,
    images: &'a [u32],
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Image<'a> {
    name: Option<&'a str>,
    mime_type: Option<&'a str>,
    uri: Option<&'a str>,
}
#[derive(Serialize)]
struct Camera {
    kind: &'static str,
    yfov: Option<f64>,
    aspect: Option<f64>,
    near: Option<f64>,
    far: Option<f64>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Light<'a> {
    name: Option<&'a str>,
    kind: &'static str,
    color: P3,
    intensity: f64,
    range: Option<f64>,
    inner_cone: Option<f64>,
    outer_cone: Option<f64>,
}
#[derive(Serialize)]
struct Motion<'a> {
    node: u32,
    times: &'a [f64],
    positions: &'a [P3],
    interpolation: &'static str,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct File<'a> {
    uri: &'a str,
    stays_beside: bool,
}
