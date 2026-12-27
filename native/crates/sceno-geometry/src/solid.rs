//! Whether a mesh bounds a solid, and where a point is relative to it.

use crate::big::{Big, common, det, sub3};
use crate::predicates::{Sign, normal, segment_meets_triangle, sign2, sign3};
use crate::topology::{Topology, analyse};
use crate::tree::Slabs;
use crate::volume::{sign_of, volume_of};
use crate::{Aabb, Mesh, Tree, Volume};
use sceno_types::{Code, Error, P3, Result, Tri, Work, reserve};
use std::cell::Cell;

/// Why no volume may be claimed. The first that applies, in this order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Defect {
    Empty,
    DegenerateFace,
    DuplicateFace,
    Open,
    NonManifold,
    InconsistentOrientation,
    /// The first pair of faces that meet elsewhere than at the corners and sides they share.
    SelfIntersection([u32; 2]),
    /// The component that starts with this face looks inward where it has to look outward.
    InwardOrientation(u32),
    /// The component that starts with this face lies inside another one and looks outward.
    NestedShell(u32),
}
impl Defect {
    /// The name that `solidDefect` of `src/spatial/geometry/mesh.ts` uses.
    pub const fn as_str(self) -> &'static str {
        match self {
            Defect::Empty => "empty",
            Defect::DegenerateFace => "degenerate-face",
            Defect::DuplicateFace => "duplicate-face",
            Defect::Open => "open",
            Defect::NonManifold => "non-manifold",
            Defect::InconsistentOrientation => "inconsistent-orientation",
            Defect::SelfIntersection(_) => "self-intersection",
            Defect::InwardOrientation(_) => "inward-orientation",
            Defect::NestedShell(_) => "nested-shell",
        }
    }
}

fn face_tree(m: &Mesh<'_>, work: &mut Work) -> Result<Tree> {
    let mut boxes = reserve(m.triangles().len(), "boxes of faces")?;
    boxes.extend((0..m.triangles().len()).map(|f| Aabb::of(m.corners(f))));
    Tree::build(boxes, work)
}

/// The pair with the lowest first face, and of those the lowest second one. Exact.
pub fn self_intersection(m: &Mesh<'_>, work: &mut Work) -> Result<Option<[u32; 2]>> {
    first_crossing(m, &face_tree(m, work)?, work)
}
fn first_crossing(m: &Mesh<'_>, tree: &Tree, work: &mut Work) -> Result<Option<[u32; 2]>> {
    let mut near = Vec::new();
    for (f, b) in tree.boxes().iter().enumerate() {
        near.clear();
        tree.visit(
            |x| x.meets(b),
            work,
            |g, _| {
                if g as usize > f {
                    near.push(g);
                }
                Ok(())
            },
        )?;
        near.sort_unstable();
        for g in &near {
            work.tick()?;
            if faces_cross(m.corners(f), m.corners(*g as usize)) {
                return Ok(Some([f as u32, *g]));
            }
        }
    }
    Ok(None)
}
/// Whether two faces meet anywhere but at the corners and sides they share.
/// Shared is meant by position, so a seam that was not welded is no crossing.
fn faces_cross(f: [&P3; 3], g: [&P3; 3]) -> bool {
    let in_f = f.map(|p| g.contains(&p));
    let in_g = g.map(|p| f.contains(&p));
    let side = |t: [&P3; 3], own: [bool; 3], other: [&P3; 3]| {
        // The side opposite the shared corner.
        let k = own.iter().position(|x| *x).unwrap_or(0);
        segment_meets_triangle(t[(k + 1) % 3], t[(k + 2) % 3], other)
    };
    match in_f.iter().filter(|x| **x).count() {
        3 => true,
        2 => {
            let (i, j) = (in_f.iter().position(|x| !x).unwrap_or(0), in_g.iter().position(|x| !x).unwrap_or(0));
            let (a, b, s, t) = (f[i], g[j], f[(i + 1) % 3], f[(i + 2) % 3]);
            if sign3(s, t, a, b) != Sign::Zero {
                return false;
            }
            // In one plane: folded over if both free corners are on the same side of the shared side.
            let Some(axis) = normal(s, t, a).iter().position(|x| *x != Sign::Zero) else { return false };
            let flat = |x: &P3| [x[(axis + 1) % 3], x[(axis + 2) % 3]];
            sign2(flat(s), flat(t), flat(a)) == sign2(flat(s), flat(t), flat(b))
        }
        1 => side(f, in_f, g) || side(g, in_g, f),
        _ => (0..3).any(|i| {
            segment_meets_triangle(f[i], f[(i + 1) % 3], g) || segment_meets_triangle(g[i], g[(i + 1) % 3], f)
        }),
    }
}

/// A mesh that was shown to bound a solid with its faces outward.
#[derive(Debug)]
pub struct Solid<'a> {
    mesh: Mesh<'a>,
    tree: Tree,
    topology: Topology,
    volume: Volume,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Place {
    Inside,
    Boundary,
    Outside,
}
impl<'a> Solid<'a> {
    /// The solid, or the first reason why there is none. An error means that there is no verdict.
    pub fn check(m: Mesh<'a>, work: &mut Work) -> Result<std::result::Result<Solid<'a>, (Topology, Defect)>> {
        let (t, root) = analyse(&m, work)?;
        let no = |d| Ok(Err((t, d)));
        if t.faces == 0 {
            return no(Defect::Empty);
        }
        if t.degenerate_faces > 0 {
            return no(Defect::DegenerateFace);
        }
        if t.duplicate_faces > 0 {
            return no(Defect::DuplicateFace);
        }
        if t.boundary_edges > 0 {
            return no(Defect::Open);
        }
        if t.non_manifold_edges + t.non_manifold_vertices > 0 {
            return no(Defect::NonManifold);
        }
        if t.inconsistent_edges > 0 {
            return no(Defect::InconsistentOrientation);
        }
        let tree = face_tree(&m, work)?;
        if let Some(pair) = first_crossing(&m, &tree, work)? {
            return no(Defect::SelfIntersection(pair));
        }
        // Shells that do not cross are each wholly inside or outside another one, so one point of each is enough:
        // an outward shell has to be outside the rest, a cavity inside it. Only then is every place counted 0 or 1 times.
        for (first, faces) in shells(m.triangles(), &root, t.components)? {
            let outward = sign_of(&m, faces.iter(), work)? == Sign::Positive;
            let depth = if t.components == 1 {
                0
            } else {
                let [a, b, c] = m.corners(first as usize);
                // Four times a point inside the face. No other shell comes there.
                let p = Exact([a.map(|x| 2.0 * x), *b, *c]);
                winding(&m, &tree, &p, |f| root[f as usize] != first, work)?
            };
            match (outward, depth) {
                (true, 0) => {}
                (true, _) => return no(Defect::NestedShell(first)),
                (false, 1) if t.components > 1 => {}
                (false, _) => return no(Defect::InwardOrientation(first)),
            }
        }
        let volume = volume_of(&m, m.triangles().iter(), work)?;
        Ok(Ok(Solid { mesh: m, tree, topology: t, volume }))
    }
    pub fn topology(&self) -> &Topology {
        &self.topology
    }
    pub fn volume(&self) -> Volume {
        self.volume
    }
    /// Exact, also for a point on a face, a side or a corner.
    pub fn locate(&self, p: P3, work: &mut Work) -> Result<Place> {
        sceno_types::check_point(&p, 0)?;
        let mut on = false;
        let here = Aabb { min: p, max: p };
        self.tree.visit(
            |b| b.meets(&here),
            work,
            |f, _| {
                on = on || segment_meets_triangle(&p, &p, self.mesh.corners(f as usize));
                Ok(())
            },
        )?;
        if on {
            return Ok(Place::Boundary);
        }
        let four = Exact([p.map(|x| 2.0 * x), p.map(|x| 2.0 * x), [0.0; 3]]);
        Ok(match winding(&self.mesh, &self.tree, &four, |_| true, work)? {
            0 => Place::Outside,
            _ => Place::Inside,
        })
    }
}

/// The faces of each component, with its first face, in order of that face.
fn shells(faces: &[Tri], root: &[u32], components: usize) -> Result<Vec<(u32, Vec<Tri>)>> {
    let mut slot = reserve(faces.len(), "components")?;
    slot.resize(faces.len(), 0u32);
    let mut out: Vec<(u32, Vec<Tri>)> = reserve(components, "components")?;
    for (f, t) in faces.iter().enumerate() {
        let r = root[f] as usize;
        if r == f {
            slot[f] = out.len() as u32;
            out.push((f as u32, Vec::new()));
        }
        out[slot[r] as usize].1.push(*t);
    }
    Ok(out)
}

/// Four times a point, as a sum of three terms for each coordinate, so that it is exact.
struct Exact([P3; 3]);
/// Directions of rays, tried in order until one meets no side and no corner.
const DIRECTIONS: [P3; 6] = [
    [1.0, 0.0, 0.0],
    [1009.0, 211.0, 97.0],
    [-313.0, 1013.0, 151.0],
    [127.0, -331.0, 1019.0],
    [-1021.0, -509.0, 263.0],
    [617.0, 859.0, -1031.0],
];
/// How often the faces that `of` accepts enclose a point that is on none of them.
fn winding(m: &Mesh<'_>, tree: &Tree, p: &Exact, of: impl Fn(u32) -> bool, work: &mut Work) -> Result<i32> {
    let rough = [0, 1, 2].map(|k| (p.0[0][k] + p.0[1][k] + p.0[2][k]) / 4.0);
    for d in DIRECTIONS {
        // Coordinates end at 10 km, so `rough` is off by less than 1e-11 m. Larger boxes make up for it.
        let ray = Slabs::new(rough, d, f64::INFINITY);
        let (mut turns, unclear) = (0, Cell::new(false));
        tree.visit(
            |b| !unclear.get() && ray.enter(&b.grow(1e-9)).is_some(),
            work,
            |f, work| {
                if !of(f) {
                    return Ok(());
                }
                work.tick()?;
                let [a, b, c] = m.corners(f as usize);
                let s = [p.beside(&d, a, b), p.beside(&d, b, c), p.beside(&d, c, a)];
                if s.contains(&Sign::Positive) && s.contains(&Sign::Negative) {
                    return Ok(());
                }
                if s.contains(&Sign::Zero) {
                    unclear.set(true);
                    return Ok(());
                }
                // The line goes through the face, along its outward side if `s` is positive. Ahead of the point or behind it?
                if p.above(a, b, c) == s[0].flip() {
                    turns += s[0] as i32;
                }
                Ok(())
            },
        )?;
        if !unclear.get() {
            return Ok(turns);
        }
    }
    Err(Error::new(Code::WorkBudget, "every direction met a side of a face"))
}
impl Exact {
    /// Four times `v` minus the point, rounded, and the largest number that took part.
    fn to(&self, v: &P3, size: &mut f64) -> P3 {
        [0, 1, 2].map(|k| {
            let (x, [a, b, c]) = (4.0 * v[k], [self.0[0][k], self.0[1][k], self.0[2][k]]);
            *size = size.max(x.abs()).max(a.abs() + b.abs() + c.abs());
            x - (a + b + c)
        })
    }
    fn big(&self, points: [&P3; 3]) -> ([[Big; 3]; 3], i32) {
        let all = points.iter().flat_map(|p| p.map(|x| 4.0 * x)).chain(self.0.into_iter().flatten());
        let unit = common(all).min(0);
        let own = [0, 1, 2].map(|k| self.0.iter().fold(Big::ZERO, |s, t| s.add(&Big::of(t[k], unit))));
        (points.map(|p| sub3(&p.map(|x| Big::of(4.0 * x, unit)), &own)), unit)
    }
    /// The sign of `d · ((a − p) × (b − p))`: on which side of the line through the point the side a, b passes.
    fn beside(&self, d: &P3, a: &P3, b: &P3) -> Sign {
        let mut size = 0.0;
        let (x, y) = (self.to(a, &mut size), self.to(b, &mut size));
        let s = d[0] * (x[1] * y[2] - x[2] * y[1])
            + d[1] * (x[2] * y[0] - x[0] * y[2])
            + d[2] * (x[0] * y[1] - x[1] * y[0]);
        // |d| < 1100, each entry of x and y is below 2·size and off by less than 8u·size: well inside this bound.
        if s.abs() > 1e6 * f64::EPSILON * size * size + 1e-280 {
            return Sign::of(s);
        }
        let ([x, y, _], unit) = self.big([a, b, b]);
        det(&d.map(|k| Big::of(k, unit)), &x, &y).sign()
    }
    /// The sign of `((b − a) × (c − a)) · (p − a)`.
    fn above(&self, a: &P3, b: &P3, c: &P3) -> Sign {
        let mut size = 0.0;
        let [x, y, z] = [a, b, c].map(|v| self.to(v, &mut size));
        let s = x[0] * (y[1] * z[2] - y[2] * z[1])
            + x[1] * (y[2] * z[0] - y[0] * z[2])
            + x[2] * (y[0] * z[1] - y[1] * z[0]);
        // Seen from the point, a, b, c turn the other way.
        if s.abs() > 1e4 * f64::EPSILON * size * size * size + 1e-280 {
            return Sign::of(s).flip();
        }
        let ([x, y, z], _) = self.big([a, b, c]);
        det(&x, &y, &z).sign().flip()
    }
}
