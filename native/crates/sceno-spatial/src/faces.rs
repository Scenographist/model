use sceno_geometry::sweep::segment_hits_triangle;
use sceno_geometry::{Aabb, Mesh, Sweep, Tree};
use sceno_types::{Digest, Limits, P3, Result, Tri, Work, check_point};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hit {
    pub face: u32,
    /// 0 at the start of the segment and 1 at its end.
    pub t: f64,
}
/// A tree over the faces of one mesh.
#[derive(Clone, Debug)]
pub struct FaceIndex {
    points: Vec<P3>,
    faces: Vec<Tri>,
    tree: Tree,
    source: Digest,
}
/// Two faces that are hit closer together than this count as hit together, and the lower number is given.
/// A ray through a common side meets both faces in one point, and rounding must not choose between them.
pub const SAME_PLACE: f64 = 1e-12;

impl FaceIndex {
    /// `source` says which mesh this is, for example `meshDigest`.
    pub fn build(
        points: Vec<P3>,
        faces: Vec<Tri>,
        source: Digest,
        limits: &Limits,
        work: &mut Work,
    ) -> Result<FaceIndex> {
        Mesh::new(&points, &faces, limits)?;
        let boxes = faces.iter().map(|t| Aabb::of(t.map(|i| points[i as usize]).iter()));
        let boxes = boxes.collect();
        let tree = Tree::build(boxes, work)?;
        Ok(FaceIndex { points, faces, tree, source })
    }
    pub fn source(&self) -> &Digest {
        &self.source
    }
    fn hit(&self, from: &P3, to: &P3, i: u32) -> Option<f64> {
        segment_hits_triangle(from, to, self.faces[i as usize].map(|v| &self.points[v as usize]))
            .map(|t| if t > 0.0 { t } else { 0.0 })
    }
    /// The first face on the way. Whether there is one is exact.
    pub fn first(&self, from: P3, to: P3, work: &mut Work) -> Result<Option<Hit>> {
        check_point(&from, 0)?;
        check_point(&to, 1)?;
        let way = reach(from, to)?;
        let mut best: Vec<(u32, f64, ())> = vec![];
        let value =
            |i: u32, b: &Aabb, _: &mut Work| Ok(way.earliest(b).and_then(|_| self.hit(&from, &to, i)).map(|t| (t, ())));
        self.tree.best(1, |b| way.earliest(b).map(|t| t - SAME_PLACE), value, work, &mut best)?;
        let Some((_, t, ())) = best.first().copied() else { return Ok(None) };
        // The lowest number among those in the same place.
        let mut face = u32::MAX;
        self.tree.best(
            1,
            |b| way.earliest(b).map(|e| e - SAME_PLACE).filter(|e| *e <= t + SAME_PLACE).map(|_| 0.0),
            |i, _, _| Ok(self.hit(&from, &to, i).filter(|x| *x <= t + SAME_PLACE).map(|_| (0.0, ()))),
            work,
            &mut best,
        )?;
        if let Some(b) = best.first() {
            face = b.0;
        }
        Ok(Some(Hit { face, t }))
    }
    /// Whether nothing of this mesh is on the way. Exact; a face that is only touched is in the way.
    pub fn free(&self, from: P3, to: P3, work: &mut Work) -> Result<bool> {
        check_point(&from, 0)?;
        check_point(&to, 1)?;
        let way = reach(from, to)?;
        // Any face will do. Boxes count as later than a face, so the search ends when there is one.
        let mut best = vec![];
        let value = |i: u32, b: &Aabb, _: &mut Work| {
            Ok(way.earliest(b).and_then(|_| self.hit(&from, &to, i)).map(|_| (0.0, ())))
        };
        self.tree.best(1, |b| way.earliest(b).map(|_| 1.0), value, work, &mut best)?;
        Ok(best.is_empty())
    }
}
/// A segment that surely contains the given one: the difference of two points is rounded.
fn reach(from: P3, to: P3) -> Result<Sweep> {
    let widest = (0..3).fold(0.0f64, |m, k| m.max(from[k].abs()).max(to[k].abs()));
    let by = widest * f64::EPSILON;
    Sweep::new(Aabb { min: from, max: from }.grow(by), [0, 1, 2].map(|k| to[k] - from[k]), 1.0)
}
