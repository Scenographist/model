//! GLB: glTF 2.0 with its data in the same file. Always metres, right-handed, Y up.
//!
//! `gltf-json` gives the structure of the JSON and checks it. The container, every length, every reference that it
//! leaves unchecked and all numbers of places are checked here, before memory is asked for.

use crate::scan::scan;
use gltf_json as gltf;
use gltf_json::accessor::{ComponentType, Type};
use gltf_json::animation::{Interpolation, Property};
use gltf_json::mesh::{Mode, Semantic};
use gltf_json::validation::{Checked, Validate};
use sceno_geometry::transform::determinant;
use sceno_geometry::{Aabb, Affine, Mesh as Surface, Solid, Topology, topology};
use sceno_types::*;
use serde::Deserialize;
use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};

pub const MAX_BYTES: usize = 256 << 20;
pub const MAX_JSON_BYTES: usize = 32 << 20;
/// How far a rotation may be from unit length. `f32` numbers are within 1e-6.
const UNIT: f64 = 1e-4;
/// Keys of movement in one file. They go into the answer as text.
const MAX_KEYS: usize = 1_000_000;

/// How closely the surface of each mesh is looked at.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Look {
    Nothing,
    Topology,
    /// Also whether it bounds a solid, and the volume.
    Solid,
}

/// A part of [`Glb::positions`] or [`Glb::triangles`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Range {
    pub start: usize,
    pub count: usize,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Glb {
    /// SHA-256 of the file.
    pub source: Digest,
    pub generator: Option<String>,
    pub nodes: Vec<Node>,
    pub meshes: Vec<Mesh>,
    pub materials: Vec<Material>,
    pub images: Vec<Image>,
    pub cameras: Vec<Camera>,
    pub lights: Vec<Light>,
    pub motions: Vec<Motion>,
    /// Names of buffers outside the file. Nothing of them was read.
    pub buffers: Vec<String>,
    /// Metres, in the frame of each mesh.
    pub positions: Vec<P3>,
    /// Numbers count from the first position of their primitive.
    pub triangles: Vec<Tri>,
    /// Breaks a rule of the format, and the data is still clear.
    pub problems: Vec<String>,
    /// Valid content that was left out.
    pub unread: Vec<String>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Node {
    pub name: Option<String>,
    /// `extras.id` or `extras.objectId`, where the product writes the id of the object.
    pub id: Option<String>,
    /// `extras.occurrenceGroupFor`: a node of the product that only groups.
    pub group_for: Option<String>,
    pub parent: Option<u32>,
    pub in_scene: bool,
    /// Has an extension, known or not.
    pub extended: bool,
    pub world: Affine,
    /// The turn in the world without scale, or `None` when the node is sheared or mirrored there.
    pub axes: Option<M3>,
    pub mesh: Option<u32>,
    pub camera: Option<u32>,
    pub light: Option<u32>,
}
type M3 = [[f64; 3]; 3];
#[derive(Clone, Debug, PartialEq)]
pub struct Mesh {
    pub name: Option<String>,
    pub primitives: Vec<Primitive>,
    /// Vertices at exactly one place count as one: glTF splits them wherever a normal or a texture changes.
    pub surface: Option<SurfaceCheck>,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Primitive {
    pub positions: Range,
    /// `None` for points, lines, strips and fans.
    pub triangles: Option<Range>,
    pub material: Option<u32>,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SurfaceCheck {
    pub topology: Topology,
    /// Volume in m³ before the node's scale and a bound for its error, or why there is none. `None`: not asked.
    pub solid: Option<std::result::Result<[f64; 2], &'static str>>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Material {
    pub name: Option<String>,
    /// Numbers of images: colour, metal and roughness, normals, as far as they are there.
    pub images: Vec<u32>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Image {
    pub name: Option<String>,
    pub mime: Option<String>,
    /// The name of another file. `None`: the picture is in this file.
    pub uri: Option<String>,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Camera {
    /// Radians. The aspect ratio may be open.
    Perspective {
        yfov: f64,
        aspect: Option<f64>,
        /// Metres.
        near: f64,
        far: Option<f64>,
    },
    Orthographic,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Light {
    pub name: Option<String>,
    pub kind: &'static str,
    /// Linear red, green and blue.
    pub color: P3,
    /// Candela, or lux for a directional light.
    pub intensity: f64,
    /// Metres, or `None` for no end.
    pub range: Option<f64>,
    /// Radians from the axis to where the light starts to fade, for a spot.
    pub inner_cone: Option<f64>,
    /// Radians from the axis to the edge, for a spot.
    pub outer_cone: Option<f64>,
}
/// The first movement of a node, in the frame of its parent.
#[derive(Clone, Debug, PartialEq)]
pub struct Motion {
    pub node: u32,
    pub times: Vec<f64>,
    pub positions: Vec<P3>,
    pub interpolation: &'static str,
}

/// `%20` and the like, once. `None` if that is no text.
fn decoded(uri: &str) -> Option<String> {
    let (b, mut out, mut i) = (uri.as_bytes(), Vec::with_capacity(uri.len()), 0);
    while let Some(&c) = b.get(i) {
        if c == b'%' {
            let two = b.get(i + 1..i + 3).filter(|x| x.iter().all(u8::is_ascii_hexdigit))?;
            out.push(u8::from_str_radix(str::from_utf8(two).ok()?, 16).ok()?);
            i += 3;
        } else {
            out.push(c);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}
/// Is this the name of a file beside this one, and nothing that leads elsewhere?
pub fn stays_beside(uri: &str) -> bool {
    let Some(name) = decoded(uri).filter(|_| !uri.contains(['?', '#'])) else { return false };
    !name.contains(['\\', ':'])
        && !name.chars().any(char::is_control)
        && name.split('/').all(|part| !part.is_empty() && part != "." && part != "..")
}

// `gltf-json` keeps numbers of places as `f32`. In the file they are decimals, so they are read once more as `f64`.
#[derive(Deserialize)]
struct Exact {
    #[serde(default)]
    nodes: Vec<ExactNode>,
    #[serde(default)]
    cameras: Vec<ExactCamera>,
    #[serde(default)]
    accessors: Vec<Bounds>,
    #[serde(default)]
    extensions: ExactExtensions,
}
#[derive(Deserialize)]
struct ExactNode {
    translation: Option<P3>,
    rotation: Option<[f64; 4]>,
    scale: Option<P3>,
    matrix: Option<[f64; 16]>,
}
#[derive(Deserialize)]
struct Bounds {
    min: Option<Vec<f64>>,
    max: Option<Vec<f64>>,
}
#[derive(Deserialize)]
struct ExactCamera {
    #[serde(rename = "type")]
    kind: String,
    perspective: Option<ExactPerspective>,
    orthographic: Option<serde::de::IgnoredAny>,
}
#[derive(Deserialize)]
struct ExactPerspective {
    yfov: f64,
    #[serde(rename = "aspectRatio")]
    aspect: Option<f64>,
    #[serde(rename = "znear")]
    near: f64,
    #[serde(rename = "zfar")]
    far: Option<f64>,
}
#[derive(Deserialize, Default)]
struct ExactExtensions {
    #[serde(default, rename = "KHR_lights_punctual")]
    punctual: ExactLights,
}
#[derive(Deserialize, Default)]
struct ExactLights {
    #[serde(default)]
    lights: Vec<ExactLight>,
}
#[derive(Deserialize)]
struct ExactLight {
    color: Option<P3>,
    intensity: Option<f64>,
    range: Option<f64>,
    spot: Option<ExactSpot>,
}
#[derive(Deserialize)]
struct ExactSpot {
    #[serde(rename = "innerConeAngle")]
    inner: Option<f64>,
    #[serde(rename = "outerConeAngle")]
    outer: Option<f64>,
}

fn bad<T>(why: impl Into<String>) -> Result<T> {
    Err(Error::malformed(why))
}
fn unsupported<T>(why: impl Into<String>) -> Result<T> {
    Err(Error::new(Code::Unsupported, why))
}
fn word(b: &[u8], at: usize) -> Option<u32> {
    b.get(at..at.checked_add(4)?)?.try_into().ok().map(u32::from_le_bytes)
}

/// The JSON and the data of the file.
fn chunks<'a>(file: &'a [u8], unread: &mut Notes) -> Result<(&'a [u8], Option<&'a [u8]>)> {
    if word(file, 0) != Some(u32::from_le_bytes(*b"glTF")) {
        return bad("this is no GLB");
    }
    match word(file, 4) {
        Some(2) => {}
        Some(v) => return Err(Error::new(Code::UnsupportedVersion, format!("GLB of version {v}, and only 2 is read"))),
        None => return bad("the file ends in its header"),
    }
    if word(file, 8).map(|n| n as usize) != Some(file.len()) {
        return bad("the stated length is not the length of the file");
    }
    let (mut json, mut data, mut at, mut number) = (None, None, 12, 0);
    while at < file.len() {
        let (Some(n), Some(kind)) = (word(file, at), word(file, at + 4)) else {
            return bad("the file ends in the header of a chunk");
        };
        let start = at + 8;
        let Some(body) = start.checked_add(n as usize).and_then(|end| file.get(start..end)) else {
            return bad("a chunk runs past the end");
        };
        if n % 4 != 0 {
            return bad("a chunk has a length that is no multiple of 4");
        }
        match (number, &kind.to_le_bytes()) {
            (0, b"JSON") => json = Some(body),
            (0, _) => return bad("the first chunk is not JSON"),
            (1, b"BIN\0") => data = Some(body),
            (_, b"JSON" | b"BIN\0") => return bad("a chunk of JSON or data is there twice or out of place"),
            _ => unread.add("chunks of other kinds"),
        }
        (at, number) = (start + body.len(), number + 1);
    }
    let Some(json) = json else { return bad("there is no JSON") };
    Limits::check("bytes of JSON", json.len(), MAX_JSON_BYTES)?;
    Ok((json, data))
}

#[derive(Default)]
struct Notes(Vec<String>, HashSet<String>);
impl Notes {
    fn add(&mut self, what: impl Into<String> + AsRef<str>) {
        if !self.1.contains(what.as_ref()) {
            let what = what.into();
            self.1.insert(what.clone());
            self.0.push(what);
        }
    }
}

struct Reader<'a> {
    root: &'a gltf::Root,
    bounds: &'a [Bounds],
    data: Option<&'a [u8]>,
    limits: Limits,
    /// Values that may still be read. Many accessors can name the same bytes.
    vertices_left: usize,
    triangles_left: usize,
    keys_left: usize,
    positions: Vec<P3>,
    triangles: Vec<Tri>,
    known_positions: HashMap<usize, Range>,
    /// Around each range of positions, by its start.
    boxes: HashMap<usize, Aabb>,
    known_triangles: HashMap<(Option<usize>, usize), Range>,
    problems: Notes,
}
fn take(left: &mut usize, n: usize, what: &str) -> Result<()> {
    *left = left.checked_sub(n).ok_or_else(|| {
        Error::new(Code::LimitExceeded, format!("the file expands to more {what} than this reader takes"))
    })?;
    Ok(())
}
impl<'a> Reader<'a> {
    /// The bytes that an accessor may read, where it starts in them, its step and count.
    /// Only data of vertices may have a step.
    fn view(&self, i: usize, want: Type, vertices: bool) -> Result<(&'a gltf::Accessor, &'a [u8], Layout)> {
        let a = self.root.accessors.get(i).ok_or_else(|| Error::malformed(format!("there is no accessor {i}")))?;
        if a.sparse.is_some() {
            return unsupported(format!("accessor {i} is sparse"));
        }
        if a.type_.as_ref() != Checked::Valid(&want) {
            return bad(format!("accessor {i} is no {want:?}"));
        }
        let Some(v) = a.buffer_view else { return unsupported(format!("accessor {i} has no data")) };
        let Some(v) = self.root.buffer_views.get(v.value()) else {
            return bad(format!("accessor {i} names a view that is not there"));
        };
        let b = self.root.buffers.get(v.buffer.value());
        let Some(b) = b else { return bad(format!("accessor {i} names a buffer that is not there")) };
        if v.buffer.value() != 0 || b.uri.is_some() {
            return unsupported(format!("accessor {i} has its data in another file, and none is opened"));
        }
        let number = |x: u64| usize::try_from(x).map_err(|_| Error::malformed(format!("accessor {i} is too large")));
        let (start, size) = (number(v.byte_offset.unwrap_or_default().0)?, number(v.byte_length.0)?);
        let data = self.data.and_then(|d| d.get(..number(b.byte_length.0).ok()?));
        let Some(data) = data else { return bad("the buffer is longer than the data in the file") };
        let Some(bytes) = start.checked_add(size).and_then(|end| data.get(start..end)) else {
            return bad(format!("the view of accessor {i} runs past the buffer"));
        };
        let (offset, count) = (number(a.byte_offset.unwrap_or_default().0)?, number(a.count.0)?);
        if count == 0 {
            return bad(format!("accessor {i} is empty"));
        }
        let stride = v.byte_stride.as_ref().map(|s| s.0);
        if stride.is_some() && !vertices {
            return bad(format!("accessor {i} is no data of vertices, and its view has a step"));
        }
        let item = match &a.component_type {
            Checked::Valid(t) => t.0.size(),
            Checked::Invalid => return bad(format!("accessor {i} holds numbers of an unknown type")),
        };
        if !start.is_multiple_of(item) || !offset.is_multiple_of(item) || stride.is_some_and(|s| !s.is_multiple_of(4)) {
            return bad(format!("accessor {i} is not aligned to its numbers"));
        }
        Ok((a, bytes, Layout { offset, stride, count, endian: Endian::Little }))
    }
    fn is_float(a: &gltf::Accessor) -> bool {
        matches!(&a.component_type, Checked::Valid(t) if t.0 == ComponentType::F32)
    }
    fn points(&mut self, i: usize, vertices: bool) -> Result<Vec<P3>> {
        let (a, bytes, layout) = self.view(i, Type::Vec3, vertices)?;
        if !Self::is_float(a) {
            return unsupported(format!("accessor {i} holds places in another type than 32-bit floats"));
        }
        take(&mut self.vertices_left, layout.count, "points")?;
        let name = |e: Error| Error::new(e.code, format!("accessor {i}: {}", e.detail));
        Ok(read_positions(bytes, ScalarType::F32, layout, &self.limits).map_err(name)?.points)
    }
    fn times(&mut self, i: usize) -> Result<Vec<f64>> {
        let (a, bytes, layout) = self.view(i, Type::Scalar, false)?;
        if !Self::is_float(a) {
            return unsupported(format!("accessor {i} holds times in another type than 32-bit floats"));
        }
        take(&mut self.vertices_left, layout.count, "points")?;
        let mut out = reserve(layout.count, "times")?;
        for k in 0..layout.count {
            let at = k.checked_mul(4).and_then(|x| x.checked_add(layout.offset));
            let Some(x) = at.and_then(|at| word(bytes, at)) else {
                return bad(format!("accessor {i}: its items do not fit into {} bytes", bytes.len()));
            };
            let x = f64::from(f32::from_bits(x));
            if !x.is_finite() {
                return Err(Error::new(Code::NonFinite, format!("accessor {i} has a time {x}")));
            }
            out.push(x);
        }
        if out.first().is_some_and(|t| *t < 0.0) || out.windows(2).any(|w| w[0] >= w[1]) {
            self.problems.add(format!("the times of accessor {i} do not increase from 0"));
        }
        let ends = [f64::INFINITY, f64::NEG_INFINITY];
        let [least, most] = out.iter().fold(ends, |[a, b], t| [a.min(*t), b.max(*t)]);
        self.bounded(i, &[least], &[most]);
        Ok(out)
    }
    /// Compares the bounds that the file states with those that are there, as 32-bit floats.
    fn bounded(&mut self, i: usize, min: &[f64], max: &[f64]) {
        let same = |stated: &Option<Vec<f64>>, real: &[f64]| {
            stated.as_ref().is_some_and(|s| s.iter().map(|x| *x as f32).eq(real.iter().map(|x| *x as f32)))
        };
        if !same(&self.bounds[i].min, min) || !same(&self.bounds[i].max, max) {
            self.problems.add(format!("accessor {i} states other bounds than its points have"));
        }
    }
    fn places(&mut self, i: usize) -> Result<Range> {
        if let Some(r) = self.known_positions.get(&i) {
            return Ok(*r);
        }
        let points = self.points(i, true)?;
        let around = Aabb::of(&points);
        self.bounded(i, &around.min, &around.max);
        let r = Range { start: self.positions.len(), count: points.len() };
        self.positions.try_reserve(points.len()).map_err(|_| Error::new(Code::OutOfMemory, "no memory for points"))?;
        self.positions.extend(points);
        self.boxes.insert(r.start, around);
        self.known_positions.insert(i, r);
        Ok(r)
    }
    fn faces(&mut self, indices: Option<usize>, position: usize, vertices: usize) -> Result<Range> {
        let key = (indices, if indices.is_some() { vertices } else { position });
        if let Some(r) = self.known_triangles.get(&key) {
            return Ok(*r);
        }
        let start = self.triangles.len();
        let count = if let Some(i) = indices {
            let (a, bytes, layout) = self.view(i, Type::Scalar, false)?;
            let kind = match &a.component_type {
                Checked::Valid(t) if t.0 == ComponentType::U8 => IndexType::U8,
                Checked::Valid(t) if t.0 == ComponentType::U16 => IndexType::U16,
                Checked::Valid(t) if t.0 == ComponentType::U32 => IndexType::U32,
                _ => return bad(format!("accessor {i} holds indices in a type that glTF does not allow")),
            };
            take(&mut self.triangles_left, layout.count / 3, "triangles")?;
            let name = |e: Error| Error::new(e.code, format!("accessor {i}: {}", e.detail));
            let read = read_indices(bytes, kind, layout, vertices, &self.limits).map_err(name)?.triangles;
            let restart = match kind {
                IndexType::U8 => u32::from(u8::MAX),
                IndexType::U16 => u32::from(u16::MAX),
                IndexType::U32 => u32::MAX,
            };
            if read.iter().flatten().any(|x| *x == restart) {
                return bad(format!("accessor {i} has the index {restart}, which starts a new strip"));
            }
            self.triangles
                .try_reserve(read.len())
                .map_err(|_| Error::new(Code::OutOfMemory, "no memory for triangles"))?;
            self.triangles.extend(&read);
            read.len()
        } else {
            if !vertices.is_multiple_of(3) {
                return bad(format!("a mesh of triangles has {vertices} corners"));
            }
            take(&mut self.triangles_left, vertices / 3, "triangles")?;
            self.triangles.extend((0..vertices as u32 / 3).map(|t| [3 * t, 3 * t + 1, 3 * t + 2]));
            vertices / 3
        };
        let r = Range { start, count };
        self.known_triangles.insert(key, r);
        Ok(r)
    }
    fn look(&self, primitives: &[Primitive], how: Look, work: &mut Work) -> Result<Option<SurfaceCheck>> {
        let Some(parts) = primitives.iter().map(|p| p.triangles.map(|t| (p.positions, t))).collect::<Option<Vec<_>>>()
        else {
            return Ok(None);
        };
        if how == Look::Nothing || parts.is_empty() {
            return Ok(None);
        }
        let mut place: HashMap<[u64; 3], u32> = HashMap::new();
        let (mut points, mut faces) = (Vec::new(), Vec::new());
        for (p, t) in parts {
            work.take((p.count + t.count) as u64)?;
            // A mesh may name one big part many times.
            Limits::check("triangles in one mesh", faces.len() + t.count, self.limits.triangles)?;
            let mut to: Vec<u32> = reserve(p.count, "numbers of vertices")?;
            for q in &self.positions[p.start..p.start + p.count] {
                let next = points.len() as u32;
                to.push(match place.entry(q.map(|x| (x + 0.0).to_bits())) {
                    Entry::Occupied(e) => *e.get(),
                    Entry::Vacant(e) => {
                        points.push(*q);
                        *e.insert(next)
                    }
                });
            }
            faces.extend(self.triangles[t.start..t.start + t.count].iter().map(|f| f.map(|i| to[i as usize])));
        }
        drop(place);
        let m = Surface::new(&points, &faces, &self.limits)?;
        Ok(Some(if how == Look::Topology {
            SurfaceCheck { topology: topology(&m, work)?, solid: None }
        } else {
            match Solid::check(m, work)? {
                Ok(s) => {
                    SurfaceCheck { topology: *s.topology(), solid: Some(Ok([s.volume().value, s.volume().error])) }
                }
                Err((topology, d)) => SurfaceCheck { topology, solid: Some(Err(d.as_str())) },
            }
        }))
    }
}

/// The turn in a matrix that turns and makes larger, and nothing else.
fn turn_of(linear: &M3) -> Option<M3> {
    let length = [0, 1, 2].map(|c| (0..3).map(|r| linear[r][c].powi(2)).sum::<f64>().sqrt());
    let axes = linear.map(|row| [0, 1, 2].map(|c| row[c] / length[c]));
    let slant = [(0, 1), (0, 2), (1, 2)]
        .iter()
        .any(|(a, b)| (0..3).map(|r| axes[r][*a] * axes[r][*b]).sum::<f64>().abs() > UNIT);
    (!slant && determinant(&axes) > 0.0).then_some(axes)
}
/// The place of a node in its parent.
fn local(i: usize, n: &ExactNode) -> Result<Affine> {
    let name = |e: Error| match e.code {
        Code::MalformedInput => Error::new(Code::Unsupported, format!("node {i} is flattened to nothing")),
        c => Error::new(c, format!("node {i}: {}", e.detail)),
    };
    if let Some(m) = n.matrix {
        if n.translation.is_some() || n.rotation.is_some() || n.scale.is_some() {
            return bad(format!("node {i} has a matrix and a translation, rotation or scale"));
        }
        if [m[3], m[7], m[11], m[15]] != [0.0, 0.0, 0.0, 1.0] {
            return bad(format!("the matrix of node {i} is no movement in space"));
        }
        // By columns in the file.
        let linear: M3 = [0, 1, 2].map(|r| [0, 1, 2].map(|c| m[4 * c + r]));
        return Affine::new(linear, [m[12], m[13], m[14]]).map_err(name);
    }
    let q = n.rotation.unwrap_or([0.0, 0.0, 0.0, 1.0]);
    let length = q.iter().map(|x| x * x).sum::<f64>().sqrt();
    if (length - 1.0).abs() > UNIT || !length.is_finite() {
        return bad(format!("the rotation of node {i} has the length {length} and not 1"));
    }
    let [x, y, z, w] = q.map(|x| x / length);
    let turn = [
        [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - z * w), 2.0 * (x * z + y * w)],
        [2.0 * (x * y + z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - x * w)],
        [2.0 * (x * z - y * w), 2.0 * (y * z + x * w), 1.0 - 2.0 * (x * x + y * y)],
    ];
    let s = n.scale.unwrap_or([1.0; 3]);
    let linear = turn.map(|row| [0, 1, 2].map(|k| row[k] * s[k]));
    Affine::new(linear, n.translation.unwrap_or_default()).map_err(name)
}

fn nodes(root: &gltf::Root, exact: &[ExactNode], problems: &mut Notes, work: &mut Work) -> Result<Vec<Node>> {
    let n = root.nodes.len();
    work.take(n as u64)?;
    let mut parent: Vec<Option<u32>> = vec![None; n];
    for (i, node) in root.nodes.iter().enumerate() {
        for c in node.children.iter().flatten() {
            let c = c.value();
            if c >= n || parent[c].is_some() {
                return bad(format!("node {c} has two parents or is not there"));
            }
            parent[c] = Some(i as u32);
        }
    }
    let mut out = reserve(n, "nodes")?;
    for (i, (node, e)) in root.nodes.iter().zip(exact).enumerate() {
        let world = local(i, e)?;
        let extras: Option<serde_json::Value> = match node.extras.as_ref().map(|x| serde_json::from_str(x.get())) {
            Some(Err(_)) => {
                problems.add(format!("the extras of node {i} cannot be read, so its id is not known"));
                None
            }
            x => x.and_then(std::result::Result::ok),
        };
        let text = |k: &str| extras.as_ref().and_then(|x| x.get(k)).and_then(|x| x.as_str()).map(str::to_owned);
        out.push(Node {
            name: node.name.clone(),
            id: text("id").or_else(|| text("objectId")),
            group_for: text("occurrenceGroupFor"),
            parent: parent[i],
            in_scene: false,
            extended: node.extensions.is_some(),
            world,
            axes: None,
            mesh: node.mesh.map(|m| m.value() as u32),
            camera: node.camera.map(|c| c.value() as u32),
            light: node
                .extensions
                .as_ref()
                .and_then(|x| x.khr_lights_punctual.as_ref())
                .map(|l| l.light.value() as u32),
        });
    }
    // Parents before children, without calling itself: a chain can be as long as the file.
    let mut queue: Vec<usize> = (0..n).filter(|i| parent[*i].is_none()).collect();
    let mut at = 0;
    while let Some(&i) = queue.get(at) {
        at += 1;
        if let Some(p) = out[i].parent.map(|p| p as usize) {
            let up = out[p].world;
            let me = &mut out[i];
            me.world = up.after(&me.world).map_err(|e| Error::new(e.code, format!("node {i}: {}", e.detail)))?;
        }
        out[i].axes = turn_of(&out[i].world.linear);
        check_point(&out[i].world.origin, i)
            .map_err(|e| Error::new(e.code, format!("node {i} is beyond ±{MAX_COORDINATE_M} m")))?;
        queue.extend(root.nodes[i].children.iter().flatten().map(|c| c.value()));
    }
    if queue.len() < n {
        return bad("the tree of nodes has a loop");
    }
    let shown: Vec<_> =
        root.scenes.iter().enumerate().filter(|(i, _)| root.scene.is_none_or(|s| s.value() == *i)).collect();
    for r in shown.iter().flat_map(|(_, s)| &s.nodes) {
        out[r.value()].in_scene = true;
    }
    for (i, s) in root.scenes.iter().enumerate() {
        let mut seen = HashSet::new();
        for r in &s.nodes {
            if out[r.value()].parent.is_some() || !seen.insert(r.value()) {
                problems.add(format!("scene {i} names node {}, which has a parent or was named before", r.value()));
            }
        }
    }
    for i in queue {
        out[i].in_scene |= root.scenes.is_empty() || out[i].parent.is_some_and(|p| out[p as usize].in_scene);
    }
    Ok(out)
}

/// Reads a whole file. It gives everything it understood, or refuses.
pub fn read(file: &[u8], look: Look, limits: &Limits, work: &mut Work) -> Result<Glb> {
    let limits = limits.within(Limits::MAX);
    Limits::check("bytes", file.len(), limits.bytes.min(MAX_BYTES))?;
    let (mut unread, mut problems) = (Notes::default(), Notes::default());
    let (json, data) = chunks(file, &mut unread)?;
    work.take(file.len() as u64 / 64)?;
    let used = scan(json, work)?;
    let broken = |e: serde_json::Error| Error::malformed(format!("the JSON is not glTF: {e}"));
    let root: gltf::Root = gltf::deserialize::from_slice(json).map_err(broken)?;
    let exact: Exact = serde_json::from_slice(json).map_err(broken)?;

    if root.asset.version != "2.0" || root.asset.min_version.as_ref().is_some_and(|v| v != "2.0") {
        return Err(Error::new(
            Code::UnsupportedVersion,
            format!("glTF {:?}, and only 2.0 is read", root.asset.version),
        ));
    }
    // An extension that is needed changes what the file means.
    if let Some(x) = root.extensions_required.iter().find(|x| *x != "KHR_lights_punctual") {
        return unsupported(format!("the file needs the extension {x:?}"));
    }
    Limits::check("nodes", root.nodes.len(), limits.objects)?;
    // The check of `gltf-json` 1.4.1 stops the program when a place is not there, so this comes before it.
    for (m, mesh) in root.meshes.iter().enumerate() {
        for p in &mesh.primitives {
            match p.attributes.get(&Checked::Valid(Semantic::Positions)) {
                Some(a) if a.value() < root.accessors.len() => {}
                _ => return bad(format!("mesh {m} has a part without places")),
            }
        }
    }
    // It also copies the bounds once for each part of a mesh that names them, so they have to be short.
    for (i, (a, b)) in root.accessors.iter().zip(&exact.accessors).enumerate() {
        let size = match a.type_ {
            Checked::Valid(t) => t.multiplicity(),
            Checked::Invalid => return bad(format!("accessor {i} has an unknown type")),
        };
        if [&b.min, &b.max].into_iter().flatten().any(|x| x.len() != size) {
            return bad(format!("accessor {i} states bounds that do not have {size} numbers"));
        }
        let kind = a.component_type.as_ref();
        if a.normalized && matches!(kind, Checked::Valid(t) if matches!(t.0, ComponentType::F32 | ComponentType::U32)) {
            problems.add(format!("accessor {i} is normalized, which its numbers cannot be"));
        }
    }
    let mut first = None;
    root.validate(&root, gltf::Path::new, &mut |path, e| {
        first.get_or_insert_with(|| (path().to_string(), e));
    });
    if let Some((path, e)) = first {
        return bad(format!("{path}: {e}"));
    }

    let extensions = &root.extensions_used;
    extensions.iter().filter(|x| *x != "KHR_lights_punctual").for_each(|x| unread.add(format!("extension {x}")));
    let listed: HashSet<&str> = extensions.iter().map(String::as_str).collect();
    for x in used.into_iter().map(String::from_utf8_lossy).chain(root.extensions_required.iter().map(|x| x.into())) {
        if !listed.contains(&*x) {
            problems.add(format!("the file uses the extension {x} and does not list it"));
            if x != "KHR_lights_punctual" {
                unread.add(format!("extension {x}"));
            }
        }
    }
    if !root.skins.is_empty() {
        unread.add("skins");
    }
    if let (Some(b), Some(d)) = (root.buffers.first().filter(|b| b.uri.is_none()), data)
        && d.len() as u64 > b.byte_length.0 + 3
    {
        problems.add("the data in the file is longer than its buffer");
    }
    let mut out_nodes = nodes(&root, &exact.nodes, &mut problems, work)?;
    let mut r = Reader {
        root: &root,
        bounds: &exact.accessors,
        data,
        limits,
        vertices_left: limits.vertices,
        triangles_left: limits.triangles,
        keys_left: limits.vertices.min(MAX_KEYS),
        positions: vec![],
        triangles: vec![],
        known_positions: HashMap::new(),
        boxes: HashMap::new(),
        known_triangles: HashMap::new(),
        problems,
    };
    let lights = root.extensions.as_ref().and_then(|x| x.khr_lights_punctual.as_ref()).map_or(&[][..], |l| &l.lights);
    if let Some(i) = out_nodes.iter().position(|n| n.light.is_some_and(|l| l as usize >= lights.len())) {
        return bad(format!("node {i} names a light that is not there"));
    }
    if out_nodes.iter().any(|n| n.axes.is_none()) {
        unread.add("the turn of nodes that are sheared or mirrored");
    }
    let mut meshes = reserve(root.meshes.len(), "meshes")?;
    for mesh in &root.meshes {
        let mut primitives = Vec::with_capacity(mesh.primitives.len());
        for p in &mesh.primitives {
            work.take(1)?;
            let Some(place) = p.attributes.get(&Checked::Valid(Semantic::Positions)) else {
                return bad("a part without places");
            };
            let positions = r.places(place.value())?;
            let triangles = if p.mode == Checked::Valid(Mode::Triangles) {
                Some(r.faces(p.indices.map(|i| i.value()), place.value(), positions.count)?)
            } else {
                unread.add("how points, lines, strips and fans are joined");
                None
            };
            let count = |i: usize| root.accessors.get(i).map(|a| a.count.0);
            if p.attributes.values().any(|a| count(a.value()) != count(place.value())) {
                r.problems.add(format!("mesh {} has a part with another number of values than places", meshes.len()));
            }
            if p.attributes.len() > 1 {
                unread.add("normals, texture coordinates and other data of vertices");
            }
            if p.targets.as_ref().is_some_and(|t| !t.is_empty()) {
                unread.add("morph targets");
            }
            primitives.push(Primitive { positions, triangles, material: p.material.map(|m| m.value() as u32) });
        }
        let surface = r.look(&primitives, look, work)?;
        meshes.push(Mesh { name: mesh.name.clone(), primitives, surface });
    }
    // No point of the scene may lie beyond the range either.
    let boxes: Vec<Option<Aabb>> = meshes
        .iter()
        .map(|m| {
            m.primitives.iter().filter_map(|p| r.boxes.get(&p.positions.start)).copied().reduce(|a, b| a.union(&b))
        })
        .collect();
    for (i, n) in out_nodes.iter().enumerate() {
        if let Some(b) = n.mesh.and_then(|m| boxes[m as usize]) {
            let b = n.world.bounds(&b);
            if b.min.iter().chain(&b.max).any(|x| x.abs() > MAX_COORDINATE_M || !x.is_finite()) {
                return Err(Error::new(Code::OutOfBounds, format!("node {i} reaches beyond ±{MAX_COORDINATE_M} m")));
            }
        }
    }

    let mut motions: Vec<Motion> = vec![];
    let mut moved: HashMap<usize, usize> = HashMap::new();
    for a in &root.animations {
        for c in &a.channels {
            work.take(1)?;
            let node = c.target.node.value();
            if node >= root.nodes.len() {
                return bad(format!("an animation moves node {node}, which is not there"));
            }
            match c.target.path {
                Checked::Valid(Property::Translation) => {}
                Checked::Valid(Property::Rotation) => {
                    unread.add("rotation keys");
                    continue;
                }
                Checked::Valid(Property::Scale) => {
                    unread.add("scale keys");
                    continue;
                }
                Checked::Valid(Property::MorphTargetWeights) => {
                    unread.add("weights keys");
                    continue;
                }
                Checked::Invalid => return bad("an animation changes something that glTF does not know"),
            }
            if moved.insert(node, motions.len()).is_some() {
                unread.add("further animations of one node");
                continue;
            }
            if root.nodes[node].children.as_ref().is_some_and(|c| !c.is_empty()) {
                unread.add("movement passed on to children");
            }
            let Some(s) = a.samplers.get(c.sampler.value()) else { return bad("an animation has no sampler") };
            if exact.nodes[node].matrix.is_some() {
                return bad(format!("an animation moves node {node}, which has a matrix"));
            }
            let (times, mut positions) = (r.times(s.input.value())?, r.points(s.output.value(), false)?);
            take(&mut r.keys_left, positions.len(), "keys of movement")?;
            work.take((times.len() + positions.len()) as u64)?;
            let (interpolation, each) = match s.interpolation {
                Checked::Valid(Interpolation::Linear) => ("LINEAR", 1),
                Checked::Valid(Interpolation::Step) => ("STEP", 1),
                Checked::Valid(Interpolation::CubicSpline) => ("CUBICSPLINE", 3),
                Checked::Invalid => return bad("an animation has an unknown interpolation"),
            };
            if times.len().checked_mul(each) != Some(positions.len()) {
                return bad("an animation has another number of keys than times");
            }
            if interpolation != "LINEAR" {
                unread.add(format!("{interpolation} between keys"));
            }
            if each == 3 {
                // A key holds a tangent, the value and a tangent.
                positions = positions.into_iter().skip(1).step_by(3).collect();
            }
            let above = out_nodes[node].parent.map_or(Affine::IDENTITY, |p| out_nodes[p as usize].world);
            for p in &positions {
                check_point(&above.point(p), node)
                    .map_err(|e| Error::new(e.code, format!("node {node} moves beyond ±{MAX_COORDINATE_M} m")))?;
            }
            motions.push(Motion { node: node as u32, times, positions, interpolation });
        }
    }

    let image = |t: &gltf::Index<gltf::Texture>| root.textures.get(t.value()).map(|t| t.source.value() as u32);
    let materials = root.materials.iter().map(|m| {
        if m.emissive_texture.is_some() || m.occlusion_texture.is_some() {
            unread.add("emissive and occlusion textures");
        }
        let pbr = &m.pbr_metallic_roughness;
        let info = [&pbr.base_color_texture, &pbr.metallic_roughness_texture].into_iter().flatten().map(|t| &t.index);
        Material {
            name: m.name.clone(),
            images: info.chain(m.normal_texture.as_ref().map(|n| &n.index)).filter_map(image).collect(),
        }
    });
    let materials = materials.collect();
    let outside = |u: &Option<String>| u.clone().filter(|u| !u.starts_with("data:"));
    let images = root
        .images
        .iter()
        .map(|i| Image { name: i.name.clone(), mime: i.mime_type.as_ref().map(|m| m.0.clone()), uri: outside(&i.uri) })
        .collect();
    for (i, x) in root.images.iter().enumerate() {
        let inside = x.buffer_view.map(|v| {
            root.buffer_views.get(v.value()).is_some_and(|v| {
                let end = v.byte_offset.unwrap_or_default().0.checked_add(v.byte_length.0);
                let b = root.buffers.get(v.buffer.value());
                b.is_some_and(|b| {
                    let there = v.buffer.value() != 0
                        || b.uri.is_some()
                        || data.is_some_and(|d| d.len() as u64 >= b.byte_length.0);
                    there && end.is_some_and(|e| e <= b.byte_length.0)
                })
            })
        });
        if inside == Some(false) || inside.is_some() == x.uri.is_some() {
            r.problems.add(format!("picture {i} is nowhere, or in two places"));
        }
    }
    let buffers: Vec<String> = root.buffers.iter().filter_map(|b| outside(&b.uri)).collect();
    let mut cameras = vec![];
    for c in &exact.cameras {
        let own = c.kind == "perspective";
        if own != c.perspective.is_some() || own == c.orthographic.is_some() {
            return bad(format!("a camera is {:?} and has the numbers of another kind", c.kind));
        }
        cameras.push(match &c.perspective {
            Some(p) => {
                let angle = p.yfov > 0.0 && p.yfov < std::f64::consts::PI && p.aspect.is_none_or(|a| a > 0.0);
                if !angle || p.near <= 0.0 || p.far.is_some_and(|f| f <= p.near) {
                    return bad("a camera has an angle, an aspect ratio or a distance that cannot be");
                }
                Camera::Perspective { yfov: p.yfov, aspect: p.aspect, near: p.near, far: p.far }
            }
            None => {
                unread.add("orthographic cameras");
                Camera::Orthographic
            }
        });
    }
    let mut out_lights = vec![];
    for (l, e) in lights.iter().zip(&exact.extensions.punctual.lights) {
        use gltf::extensions::scene::khr_lights_punctual::Type::*;
        let (kind, spot) = match l.type_ {
            Checked::Valid(Directional) => ("directional", false),
            Checked::Valid(Point) => ("point", false),
            Checked::Valid(Spot) => ("spot", true),
            Checked::Invalid => return bad("a light of an unknown kind"),
        };
        let outer = e.spot.as_ref().filter(|_| spot).map(|s| s.outer.unwrap_or(std::f64::consts::FRAC_PI_4));
        if outer.is_some_and(|a| !(a > 0.0 && a <= std::f64::consts::FRAC_PI_2)) {
            return bad("a spot light has an angle that cannot be");
        }
        let inner = e.spot.as_ref().filter(|_| spot).map(|s| s.inner.unwrap_or(0.0));
        // Some programs write equal angles for an edge without a fade.
        if inner.zip(outer).is_some_and(|(i, o)| !(0.0..o).contains(&i)) {
            r.problems.add("a spot light starts to fade outside its edge");
        }
        let (color, intensity) = (e.color.unwrap_or([1.0; 3]), e.intensity.unwrap_or(1.0));
        if color.iter().any(|x| *x < 0.0) || intensity < 0.0 || e.range.is_some_and(|x| x <= 0.0) {
            return bad("a light has a colour, a strength or a range that cannot be");
        }
        if spot && e.spot.is_none() {
            return bad("a spot light has no cone");
        }
        out_lights.push(Light {
            name: l.name.clone(),
            kind,
            color,
            intensity,
            range: e.range,
            inner_cone: inner,
            outer_cone: outer,
        });
    }
    out_nodes.shrink_to_fit();
    Ok(Glb {
        source: Digest::of(file),
        generator: root.asset.generator.clone(),
        nodes: out_nodes,
        meshes,
        materials,
        images,
        cameras,
        lights: out_lights,
        motions,
        buffers,
        positions: r.positions,
        triangles: r.triangles,
        problems: r.problems.0,
        unread: unread.0,
    })
}
