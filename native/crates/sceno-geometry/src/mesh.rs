use sceno_types::{Error, Limits, P3, Result, Tri, check_point};

/// A borrowed triangle mesh whose numbers were checked: every coordinate is finite and within 10 km, every corner exists.
#[derive(Clone, Copy, Debug)]
pub struct Mesh<'a> {
    vertices: &'a [P3],
    triangles: &'a [Tri],
}
impl<'a> Mesh<'a> {
    pub fn new(vertices: &'a [P3], triangles: &'a [Tri], limits: &Limits) -> Result<Mesh<'a>> {
        Limits::check("vertices", vertices.len(), limits.vertices.min(Limits::MAX.vertices))?;
        Limits::check("triangles", triangles.len(), limits.triangles.min(Limits::MAX.triangles))?;
        vertices.iter().enumerate().try_for_each(|(i, p)| check_point(p, i))?;
        if let Some(f) = triangles.iter().position(|t| t.iter().any(|i| *i as usize >= vertices.len())) {
            return Err(Error::malformed(format!("triangle {f} {:?} refers to a missing vertex", triangles[f])));
        }
        Ok(Mesh { vertices, triangles })
    }
    pub fn vertices(&self) -> &'a [P3] {
        self.vertices
    }
    pub fn triangles(&self) -> &'a [Tri] {
        self.triangles
    }
    #[inline]
    pub(crate) fn corners(&self, f: usize) -> [&'a P3; 3] {
        self.triangles[f].map(|i| &self.vertices[i as usize])
    }
}

/// A mesh that owns its numbers and was checked once. Nothing can change it, so nothing has to be checked again.
#[derive(Clone, Debug)]
pub struct CheckedMesh {
    vertices: Vec<P3>,
    triangles: Vec<Tri>,
}
impl CheckedMesh {
    pub fn new(vertices: Vec<P3>, triangles: Vec<Tri>, limits: &Limits) -> Result<CheckedMesh> {
        Mesh::new(&vertices, &triangles, limits)?;
        Ok(CheckedMesh { vertices, triangles })
    }
    pub fn view(&self) -> Mesh<'_> {
        Mesh { vertices: &self.vertices, triangles: &self.triangles }
    }
    /// Memory that it keeps.
    pub fn bytes(&self) -> usize {
        self.vertices.capacity() * size_of::<P3>() + self.triangles.capacity() * size_of::<Tri>()
    }
}
