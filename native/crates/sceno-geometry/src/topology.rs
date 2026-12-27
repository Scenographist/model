//! How the faces of a mesh hang together. The numbers mean the same as in `src/spatial/geometry/mesh.ts`.

use crate::Mesh;
use crate::predicates::collinear;
use sceno_types::{Limits, Result, Tri, Work, reserve};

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
    /// How many groups there are, and the first member of the group of each.
    fn done(mut self) -> (usize, Vec<u32>) {
        let mut groups = 0;
        for i in 0..self.0.len() {
            // A root is lower than its members, so it is already final.
            self.0[i] = self.0[self.0[i] as usize];
            groups += usize::from(self.0[i] == i as u32);
        }
        (groups, self.0)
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
/// Below this many faces a second thread costs more than it saves.
const LARGE: usize = 20_000;
/// Both results, side by side when there is much to do. The steps of both were paid before. If the system has no thread
/// to give, one comes after the other.
fn both<A: Send, B>(
    large: bool,
    work: &mut Work,
    one: impl Fn(&mut Work) -> Result<A> + Sync,
    other: impl FnOnce(&mut Work) -> Result<B>,
) -> Result<(A, B)> {
    std::thread::scope(|s| {
        let mut beside = work.beside();
        let one = &one;
        let there = large.then(|| std::thread::Builder::new().spawn_scoped(s, move || one(&mut beside)).ok()).flatten();
        let b = other(work);
        let a = match there {
            Some(t) => t.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic)),
            None => one(work),
        };
        Ok((a?, b?))
    })
}
/// Vertex 0 to 2 of a face that comes next, and the one before.
const NEXT: [usize; 3] = [1, 2, 0];
const LAST: [u32; 4] = [2, 0, 1, 0];

/// One side of a face as one number, so that sorting is comparing numbers: first the higher vertex, then the corner the
/// side starts from as 4·face + 0 to 2, then whether it walks from the lower vertex to the higher one.
#[derive(Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
struct Side(u64);
impl Side {
    #[inline]
    fn new(face: usize, k: usize, from: u32, to: u32) -> Side {
        Side(u64::from(from.max(to)) << 32 | (4 * face as u64 + k as u64) << 1 | u64::from(from < to))
    }
    fn far(self) -> u32 {
        (self.0 >> 32) as u32
    }
    fn corner(self) -> u32 {
        self.0 as u32 >> 1
    }
    fn up(self) -> bool {
        self.0 & 1 == 1
    }
}
/// The sides under their lower vertex, sorted: where the bucket of each vertex starts, and the sides.
fn sides(points: usize, faces: &[Tri], work: &mut Work) -> Result<(Vec<u32>, Vec<Side>)> {
    // The number of a corner has 31 bits.
    Limits::check("triangles", faces.len(), 1 << 29)?;
    let mut start = reserve(points + 2, "buckets")?;
    start.resize(points + 2, 0u32);
    for (f, &[a, b, c]) in faces.iter().enumerate() {
        look(f, work)?;
        for (x, y) in [(a, b), (b, c), (c, a)] {
            // A repeated number makes no edge.
            start[x.min(y) as usize + 2] += u32::from(x != y);
        }
    }
    let mut count = 0;
    for n in &mut start {
        count += *n;
        *n = count;
    }
    let mut out = reserve(count as usize, "buckets")?;
    out.resize(count as usize, Side::default());
    for (f, &[a, b, c]) in faces.iter().enumerate() {
        look(f, work)?;
        for (k, (x, y)) in [(a, b), (b, c), (c, a)].into_iter().enumerate() {
            if x != y {
                let at = &mut start[x.min(y) as usize + 1];
                out[*at as usize] = Side::new(f, k, x, y);
                *at += 1;
            }
        }
    }
    start.pop();
    for (v, w) in start.windows(2).enumerate() {
        look(v, work)?;
        out[w[0] as usize..w[1] as usize].sort_unstable();
    }
    Ok((start, out))
}

/// Goes around each vertex from face to face, until the first corner comes again: the vertices with a face, and all
/// corners that were met. Every corner is on exactly one such ring, so there is one ring for each vertex exactly if these
/// rings have all corners.
fn rings(first: &[u32], across: &[u32], work: &mut Work) -> Result<(usize, usize)> {
    let (mut used, mut corners) = (0, 0);
    for (v, &c) in first.iter().enumerate() {
        look(v, work)?;
        if c == u32::MAX {
            continue;
        }
        used += 1;
        let mut at = c;
        loop {
            corners += 1;
            at = across[(at & !3 | LAST[at as usize & 3]) as usize];
            if at == c {
                break;
            }
        }
    }
    Ok((used, corners))
}
/// The number of components, and for each face the first face of its own.
fn parts(faces: usize, across: &[u32], work: &mut Work) -> Result<(usize, Vec<u32>)> {
    let mut sets = Sets::new(faces)?;
    for (f, sides) in across.as_chunks::<4>().0.iter().enumerate() {
        look(f, work)?;
        // Each side is seen from both faces. The fourth number belongs to no side.
        for g in sides[..3].iter().map(|c| c / 4).filter(|g| (*g as usize) < f) {
            sets.join(f as u32, g);
        }
    }
    Ok(sets.done())
}

/// The counts of a surface where every side has exactly one partner in the other direction, every vertex one fan, and no
/// two faces the same corners, and the first face of the component of each face. Nothing if any of that fails: then
/// the general way below counts the defects. This is only faster, and a test compares the two.
fn closed(points: usize, faces: &[Tri], side: &[Side], work: &mut Work) -> Result<Option<(Topology, Vec<u32>)>> {
    if faces.is_empty() || side.len() != 3 * faces.len() {
        return Ok(None);
    }
    // For each corner the one from which the partner of its side starts.
    let mut across = reserve(4 * faces.len(), "sides")?;
    across.resize(4 * faces.len(), u32::MAX);
    let (pairs, rest) = side.as_chunks::<2>();
    let mut before = None;
    for (i, [a, b]) in pairs.iter().enumerate() {
        look(i, work)?;
        let (from, to) = (faces[a.corner() as usize / 4], faces[b.corner() as usize / 4]);
        // Buckets follow each other, so the lower vertex has to be compared as well.
        let [x, y] = [(from, a), (to, b)].map(|(t, s)| {
            let k = s.corner() as usize % 4;
            (t[k].min(t[NEXT[k]]), s.far())
        });
        if x != y || a.up() == b.up() || before == Some(x) {
            return Ok(None);
        }
        before = Some(x);
        across[a.corner() as usize] = b.corner();
        across[b.corner() as usize] = a.corner();
    }
    if !rest.is_empty() {
        return Ok(None);
    }
    let mut first = reserve(points, "vertices")?;
    first.resize(points, u32::MAX);
    for (f, t) in faces.iter().enumerate() {
        look(f, work)?;
        let near = [0, 1, 2].map(|k| across[4 * f + k] / 4);
        // Faces with the same corners are partners along all three sides.
        if near[0] == near[1] && near[1] == near[2] {
            return Ok(None);
        }
        for k in 0..3 {
            first[t[k] as usize] = (4 * f + k) as u32;
        }
    }
    let (used, corners) = rings(&first, &across, work)?;
    if corners != 3 * faces.len() {
        return Ok(None);
    }
    drop(first);
    let (components, root) = parts(faces.len(), &across, work)?;
    let t = Topology { vertices: used, edges: side.len() / 2, components, ..Topology::default() };
    Ok(Some((t, root)))
}

pub fn topology(m: &Mesh<'_>, work: &mut Work) -> Result<Topology> {
    analyse(m, work).map(|(t, _)| t)
}
/// Also gives for each face the first face of its component.
pub(crate) fn analyse(m: &Mesh<'_>, work: &mut Work) -> Result<(Topology, Vec<u32>)> {
    count(m, work, true)
}
fn count(m: &Mesh<'_>, work: &mut Work, quick: bool) -> Result<(Topology, Vec<u32>)> {
    let (points, faces) = (m.vertices(), m.triangles());
    work.take(points.len() as u64 + 4 * faces.len() as u64)?;
    // What only the positions decide, next to what only the numbers of the vertices decide.
    let (flat, (mut t, roots)) = both(
        faces.len() >= LARGE,
        work,
        |w| {
            let (mut n, mut first) = (0, None);
            for f in 0..faces.len() {
                look(f, w)?;
                let [a, b, c] = m.corners(f);
                if collinear(a, b, c) {
                    n += 1;
                    first.get_or_insert(f as u32);
                }
            }
            Ok((n, first, coincident(m, w)?))
        },
        |w| {
            let (start, side) = sides(points.len(), faces, w)?;
            let quick = if quick { closed(points.len(), faces, &side, w)? } else { None };
            quick.map_or_else(|| general(m, start, side, w), Ok)
        },
    )?;
    work.take(0)?;
    t.faces = faces.len();
    (t.degenerate_faces, t.first.degenerate_face, t.coincident_vertices) = flat;
    t.unused_vertices = points.len() - t.vertices;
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

/// Every count about sides, vertices and components, for any triangles.
fn general(m: &Mesh<'_>, start: Vec<u32>, side: Vec<Side>, work: &mut Work) -> Result<(Topology, Vec<u32>)> {
    let (points, faces, mut t) = (m.vertices(), m.triangles(), Topology::default());
    duplicates(m, &mut t, work)?;
    let (mut parts, mut fans) = (Sets::new(faces.len())?, Sets::new(3 * faces.len())?);
    let mut crowded = reserve(points.len(), "vertices")?;
    crowded.resize(points.len(), false);
    // The corner at vertex `v` of the face that has this side, as 3·face + 0 to 2.
    let corner_at = |s: Side, v: u32| {
        let (f, k) = (s.corner() / 4, (s.corner() % 4) as usize);
        3 * f + if faces[f as usize][k] == v { k } else { NEXT[k] } as u32
    };
    for v in 0..points.len() as u32 {
        look(v as usize, work)?;
        let own = &side[start[v as usize] as usize..start[v as usize + 1] as usize];
        for e in own.chunk_by(|a, b| a.far() == b.far()) {
            let (w, ends) = (e[0].far(), [v, e[0].far()]);
            t.edges += 1;
            match e {
                [_] => {
                    t.boundary_edges += 1;
                    t.first.boundary_edge.get_or_insert(ends);
                }
                [a, b] => {
                    if a.up() == b.up() {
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
                parts.join(e[0].corner() / 4, x.corner() / 4);
                fans.join(corner_at(e[0], v), corner_at(*x, v));
                fans.join(corner_at(e[0], w), corner_at(*x, w));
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
    let (components, roots) = parts.done();
    t.components = components;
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
fn coincident(m: &Mesh<'_>, work: &mut Work) -> Result<usize> {
    // Adding zero turns −0 into 0. Bits are then equal exactly when the numbers are.
    let key = |v: u32| m.vertices()[v as usize].map(|x| (x + 0.0).to_bits());
    let mut uses = reserve(m.vertices().len(), "vertices")?;
    uses.resize(m.vertices().len(), false);
    m.triangles().iter().flatten().for_each(|v| uses[*v as usize] = true);
    let used = (0..m.vertices().len() as u32).filter(|v| uses[*v as usize]);
    // Equal positions fall into one bucket. If many others do too, by chance or on purpose, sorting it takes n·log n at most.
    let size = m.vertices().len().next_power_of_two();
    let place = |v: u32| {
        let mix = |h: u64, x: u64| (h ^ x).wrapping_mul(0x9e37_79b9_7f4a_7c15).rotate_left(29);
        let h = key(v).into_iter().fold(0, mix).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        ((h >> 32) as usize & (size - 1)) as u32
    };
    let (start, mut own) = buckets(size, used.map(|v| (place(v), v)), m.vertices().len())?;
    let mut again = 0;
    for (i, w) in start.windows(2).enumerate() {
        look(i, work)?;
        match &mut own[w[0] as usize..w[1] as usize] {
            [] | [_] => {}
            [a, b] => again += usize::from(key(*a) == key(*b)),
            more => {
                more.sort_unstable_by_key(|v| key(*v));
                again += more.windows(2).filter(|w| key(w[0]) == key(w[1])).count();
            }
        }
    }
    Ok(again)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    /// The quick way for closed surfaces and the general one give the same counts, groups and examples.
    #[test]
    fn both_ways_count_the_same() {
        let (mut seed, mut quick) = (221u32, 0);
        let mut below = |n: usize| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 8) as usize % n
        };
        for round in 0..3000 {
            // Tori side by side, with some spare vertices, new numbers, and sometimes a face that is gone, turned, repeated or moved.
            let (mut faces, mut n): (Vec<Tri>, u32) = (vec![], 0);
            for _ in 0..1 + below(3) {
                let (a, b) = (3 + below(4) as u32, 3 + below(4) as u32);
                let at = |i: u32, j: u32| n + i % a * b + j % b;
                for (i, j) in (0..a).flat_map(|i| (0..b).map(move |j| (i, j))) {
                    faces.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)]);
                    faces.push([at(i, j), at(i + 1, j + 1), at(i, j + 1)]);
                }
                n += a * b + below(2) as u32;
            }
            for i in (1..faces.len()).rev() {
                faces.swap(i, below(i + 1));
            }
            for _ in 0..round % 3 {
                let i = below(faces.len());
                match below(6) {
                    0 => drop(faces.swap_remove(i)),
                    1 => faces[i].swap(0, 1),
                    2 => faces.push(faces[i]),
                    3 => faces[i][below(3)] = below(n as usize) as u32,
                    // Two sides become one. The faces are mixed, so partners can be taken from both surfaces.
                    4 => {
                        let (from, to) = (faces[i], faces[below(faces.len())]);
                        for k in 0..2 {
                            faces.iter_mut().flatten().filter(|v| **v == from[k]).for_each(|v| *v = to[k]);
                        }
                    }
                    // Two vertices become one.
                    _ => {
                        let (from, to) = (below(n as usize) as u32, below(n as usize) as u32);
                        faces.iter_mut().flatten().filter(|v| **v == from).for_each(|v| *v = to);
                    }
                }
            }
            let points: Vec<_> = (0..n).map(|_| [0; 3].map(|_: u8| below(6) as f64)).collect();
            let m = Mesh::new(&points, &faces, &Limits::MAX).unwrap();
            let work = &mut Work::unbounded();
            assert_eq!(count(&m, work, true).unwrap(), count(&m, work, false).unwrap(), "{faces:?}");
            let (_, side) = sides(points.len(), &faces, work).unwrap();
            quick += usize::from(closed(points.len(), &faces, &side, work).unwrap().is_some());
        }
        assert!((900..2000).contains(&quick), "{quick}");
    }

    /// Above [`LARGE`] a second thread looks at the positions. The answer is on paper, and a cancel stops both.
    #[test]
    fn a_large_mesh_with_two_threads() {
        let (a, b) = (120u32, 100u32);
        let at = |i: u32, j: u32| i % a * b + j % b;
        let mut faces: Vec<Tri> = vec![];
        for (i, j) in (0..a).flat_map(|i| (0..b).map(move |j| (i, j))) {
            faces.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)]);
            faces.push([at(i, j), at(i + 1, j + 1), at(i, j + 1)]);
        }
        assert!(faces.len() >= LARGE);
        // No three of these corners are on one line, and all are in different places.
        let turn = |k: u32, n: u32| (f64::from(k) / f64::from(n) * std::f64::consts::TAU).sin_cos();
        let mut points: Vec<_> = (0..a * b)
            .map(|v| {
                let ((s, c), (t, d)) = (turn(v / b, a), turn(v % b, b));
                [(3.0 + d) * c, t, (3.0 + d) * s]
            })
            .collect();
        let ask = |points: &[sceno_types::P3], work: &mut Work| {
            topology(&Mesh::new(points, &faces, &Limits::MAX).unwrap(), work)
        };
        let t = ask(&points, &mut Work::unbounded()).unwrap();
        assert_eq!((t.vertices, t.edges, t.components, t.genus), (12_000, 36_000, 1, Some(1)));
        assert_eq!((t.degenerate_faces, t.coincident_vertices), (0, 0));
        // Two neighbours in one place: both faces along their side have no area any more.
        points[1] = points[0];
        let t = ask(&points, &mut Work::unbounded()).unwrap();
        assert_eq!((t.degenerate_faces, t.coincident_vertices, t.watertight, t.genus), (2, 1, false, None));
        let first = faces.iter().position(|f| f.contains(&0) && f.contains(&1)).unwrap();
        assert_eq!(t.first.degenerate_face, Some(first as u32));
        let cancel = sceno_types::Cancel::default();
        let mut work = Work::new(u64::MAX, cancel.clone());
        let mut beside = work.beside();
        assert!(beside.take(1).is_ok());
        cancel.cancel();
        assert!(beside.take(0).is_err() && ask(&points, &mut work).is_err());
    }

    /// Every way to turn the faces of small surfaces: sides then have two faces in one direction.
    #[test]
    fn both_ways_agree_however_the_faces_are_turned() {
        let tetrahedron = vec![[0, 1, 2], [0, 2, 3], [0, 3, 1], [1, 3, 2]];
        let octahedron = (0..4).flat_map(|i| [[i, (i + 1) % 4, 4], [(i + 1) % 4, i, 5]]).collect();
        // The projective plane on six vertices has no inside in any way.
        let plane = (0..5).flat_map(|i| [[i, (i + 1) % 5, 5], [i, (i + 1) % 5, (i + 3) % 5]]).collect();
        for surface in [tetrahedron, octahedron, plane] {
            let points = [[0.0; 3]; 6];
            for turned in 0..1u32 << surface.len() {
                let mut faces: Vec<Tri> = surface.clone();
                faces.iter_mut().enumerate().filter(|(i, _)| turned >> i & 1 == 1).for_each(|(_, f)| f.swap(0, 1));
                let (m, work) = (Mesh::new(&points, &faces, &Limits::MAX).unwrap(), &mut Work::unbounded());
                assert_eq!(count(&m, work, true).unwrap(), count(&m, work, false).unwrap(), "{faces:?}");
            }
        }
    }
}
