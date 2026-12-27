//! How the faces of a mesh hang together. The numbers mean the same as in `src/spatial/geometry/mesh.ts`.

use crate::Mesh;
use crate::predicates::collinear;
use sceno_types::{Result, Work, reserve};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Topology {
    /// Vertices that a face uses.
    pub vertices: usize,
    pub edges: usize,
    pub faces: usize,
    /// Groups of faces that edges join. A shared vertex alone does not join.
    pub components: usize,
    pub boundary_edges: usize,
    /// Edges of more than two faces.
    pub non_manifold_edges: usize,
    /// Vertices whose faces do not form one fan, so also both ends of a non-manifold edge.
    pub non_manifold_vertices: usize,
    /// Edges of two faces that both walk in the same direction.
    pub inconsistent_edges: usize,
    /// Faces with corners exactly on one line.
    pub degenerate_faces: usize,
    /// Faces beyond the first with the same three vertices, whichever way they turn.
    pub duplicate_faces: usize,
    pub unused_vertices: usize,
    /// Used vertices beyond the first at one position: seams that were not welded. This does not decide `watertight`.
    pub coincident_vertices: usize,
    pub euler_characteristic: i64,
    /// Closed, two faces at each edge, one fan at each vertex, one direction, and no face degenerate or repeated.
    pub watertight: bool,
    /// Holes through the surface, all components together. Only for a watertight mesh.
    pub genus: Option<i64>,
    /// The first of each kind of defect.
    pub first: Witnesses,
}
/// Vertex or face numbers that show a defect. "First" is by the lower vertex number of an edge and then the other.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Witnesses {
    pub boundary_edge: Option<[u32; 2]>,
    pub non_manifold_edge: Option<[u32; 2]>,
    pub non_manifold_vertex: Option<u32>,
    pub inconsistent_edge: Option<[u32; 2]>,
    pub degenerate_face: Option<u32>,
    pub duplicate_face: Option<u32>,
}

struct Sets(Vec<u32>);
impl Sets {
    fn new(n: usize) -> Result<Sets> {
        let mut p = reserve(n, "groups")?;
        p.extend(0..n as u32);
        Ok(Sets(p))
    }
    fn find(&mut self, mut i: u32) -> u32 {
        while self.0[i as usize] != i {
            let up = self.0[self.0[i as usize] as usize];
            self.0[i as usize] = up;
            i = up;
        }
        i
    }
    /// The lower number becomes the root, so a group is called after its first member.
    fn join(&mut self, a: u32, b: u32) {
        let (a, b) = (self.find(a), self.find(b));
        self.0[a.max(b) as usize] = a.min(b);
    }
}

/// Puts `items` into one bucket for each vertex: where each bucket starts, and the items in order of arrival.
fn buckets<T: Copy + Default>(
    vertices: usize,
    items: impl Iterator<Item = (u32, T)> + Clone,
    count: usize,
) -> Result<(Vec<u32>, Vec<T>)> {
    let mut start = reserve(vertices + 2, "buckets")?;
    start.resize(vertices + 2, 0u32);
    for (v, _) in items.clone() {
        start[v as usize + 2] += 1;
    }
    for i in 2..start.len() {
        start[i] += start[i - 1];
    }
    let mut out = reserve(count, "buckets")?;
    out.resize(count, T::default());
    for (v, x) in items {
        let at = &mut start[v as usize + 1];
        out[*at as usize] = x;
        *at += 1;
    }
    start.pop();
    Ok((start, out))
}

/// Looks at the cancel switch from time to time in a loop whose steps were paid before.
#[inline]
fn look(i: usize, work: &mut Work) -> Result<()> {
    if i.is_multiple_of(4096) { work.take(0) } else { Ok(()) }
}
/// Vertex 0 to 2 of a face that comes next.
const NEXT: [usize; 3] = [1, 2, 0];

pub fn topology(m: &Mesh<'_>, work: &mut Work) -> Result<Topology> {
    analyse(m, work).map(|(t, _)| t)
}
/// Also gives for each face the first face of its component.
pub(crate) fn analyse(m: &Mesh<'_>, work: &mut Work) -> Result<(Topology, Vec<u32>)> {
    let (points, faces) = (m.vertices(), m.triangles());
    let mut t = Topology { faces: faces.len(), ..Topology::default() };
    work.take(points.len() as u64 + 4 * faces.len() as u64)?;
    duplicates(m, &mut t, work)?;
    for f in 0..faces.len() {
        look(f, work)?;
        let [a, b, c] = m.corners(f);
        if collinear(a, b, c) {
            t.degenerate_faces += 1;
            t.first.degenerate_face.get_or_insert(f as u32);
        }
    }
    work.take(0)?;

    // One entry for each side of a face, under the lower vertex: the other vertex, the corner it starts from, its direction.
    let sides = faces.iter().enumerate().flat_map(|(f, x)| {
        (0..3).filter_map(move |k| {
            let (i, j) = (x[k], x[NEXT[k]]);
            // A repeated number makes no edge.
            (i != j).then(|| (i.min(j), (i.max(j), (3 * f + k) as u32, i < j)))
        })
    });
    let count = sides.clone().count();
    let (start, mut side) = buckets(points.len(), sides, count)?;
    let (mut parts, mut fans) = (Sets::new(faces.len())?, Sets::new(3 * faces.len())?);
    let mut crowded = reserve(points.len(), "vertices")?;
    crowded.resize(points.len(), false);
    // The corner of a face at vertex `v`, if `k` is one end of a side that ends there.
    let corner_at = |c: u32, v: u32| {
        let (f, k) = (c / 3, (c % 3) as usize);
        if faces[f as usize][k] == v { c } else { 3 * f + NEXT[k] as u32 }
    };
    for v in 0..points.len() as u32 {
        look(v as usize, work)?;
        let own = &mut side[start[v as usize] as usize..start[v as usize + 1] as usize];
        own.sort_unstable();
        for e in own.chunk_by(|a, b| a.0 == b.0) {
            let (w, ends) = (e[0].0, [v, e[0].0]);
            t.edges += 1;
            match e {
                [_] => {
                    t.boundary_edges += 1;
                    t.first.boundary_edge.get_or_insert(ends);
                }
                [a, b] => {
                    if a.2 == b.2 {
                        t.inconsistent_edges += 1;
                        t.first.inconsistent_edge.get_or_insert(ends);
                    }
                }
                _ => {
                    t.non_manifold_edges += 1;
                    t.first.non_manifold_edge.get_or_insert(ends);
                    crowded[v as usize] = true;
                    crowded[w as usize] = true;
                }
            }
            for x in &e[1..] {
                parts.join(e[0].1 / 3, x.1 / 3);
                fans.join(corner_at(e[0].1, v), corner_at(x.1, v));
                fans.join(corner_at(e[0].1, w), corner_at(x.1, w));
            }
        }
    }
    drop((start, side));
    work.take(0)?;

    // Fans at each vertex. Two corners of one face at one vertex are one place.
    let mut count = reserve(points.len(), "vertices")?;
    count.resize(points.len(), 0u32);
    for (f, x) in faces.iter().enumerate() {
        look(f, work)?;
        for k in 0..3 {
            if x[k] == x[NEXT[k]] {
                fans.join((3 * f + k) as u32, (3 * f + NEXT[k]) as u32);
            }
        }
    }
    for c in 0..3 * faces.len() as u32 {
        look(c as usize, work)?;
        if fans.0[c as usize] == c {
            count[faces[c as usize / 3][c as usize % 3] as usize] += 1;
        }
    }
    for (v, n) in count.iter().enumerate() {
        t.vertices += usize::from(*n > 0);
        if *n > 1 || crowded[v] {
            t.non_manifold_vertices += 1;
            t.first.non_manifold_vertex.get_or_insert(v as u32);
        }
    }
    drop((fans, crowded));
    work.take(0)?;
    let mut roots = parts.0;
    for f in 0..roots.len() {
        // A root is lower than its members, so it is already final.
        roots[f] = roots[roots[f] as usize];
        t.components += usize::from(roots[f] == f as u32);
    }
    work.take(0)?;
    t.unused_vertices = points.len() - t.vertices;
    t.coincident_vertices = coincident(m, &count, t.vertices)?;
    t.euler_characteristic = t.vertices as i64 - t.edges as i64 + t.faces as i64;
    t.watertight = t.faces > 0
        && [
            t.boundary_edges,
            t.non_manifold_edges,
            t.non_manifold_vertices,
            t.inconsistent_edges,
            t.degenerate_faces,
            t.duplicate_faces,
        ] == [0; 6];
    // A closed surface with one direction has an even characteristic in each component.
    t.genus = t.watertight.then(|| t.components as i64 - t.euler_characteristic / 2);
    Ok((t, roots))
}

fn duplicates(m: &Mesh<'_>, t: &mut Topology, work: &mut Work) -> Result<()> {
    let sorted = m.triangles().iter().enumerate().map(|(f, x)| {
        let mut x = *x;
        x.sort_unstable();
        (x[0], (x[1], x[2], f as u32))
    });
    let (start, mut face) = buckets(m.vertices().len(), sorted, m.triangles().len())?;
    for (v, w) in start.windows(2).enumerate() {
        look(v, work)?;
        let own = &mut face[w[0] as usize..w[1] as usize];
        own.sort_unstable();
        for same in own.chunk_by(|a, b| (a.0, a.1) == (b.0, b.1)).filter(|s| s.len() > 1) {
            t.duplicate_faces += same.len() - 1;
            let f = same[1].2;
            t.first.duplicate_face = Some(t.first.duplicate_face.map_or(f, |g| g.min(f)));
        }
    }
    Ok(())
}
/// Used vertices minus used positions.
fn coincident(m: &Mesh<'_>, uses: &[u32], used: usize) -> Result<usize> {
    let mut at = reserve(used, "positions")?;
    // Adding zero turns −0 into 0. Bits are then equal exactly when the numbers are.
    at.extend(m.vertices().iter().zip(uses).filter(|(_, n)| **n > 0).map(|(p, _)| p.map(|x| (x + 0.0).to_bits())));
    at.sort_unstable();
    Ok(at.windows(2).filter(|w| w[0] == w[1]).count())
}
