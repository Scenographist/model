use sceno_types::{Error, P3, Result, check_point};

/// A box along the axes, with its faces. Touching boxes have a point in common.
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(C)]
pub struct Aabb {
    pub min: P3,
    pub max: P3,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Overlap {
    Disjoint,
    /// A common point and no common volume, as for two boxes with a common face, and for any box without volume.
    Touch,
    Overlap,
}
impl Aabb {
    /// Contains nothing. The start of a union.
    pub const EMPTY: Aabb = Aabb { min: [f64::INFINITY; 3], max: [f64::NEG_INFINITY; 3] };
    pub fn new(min: P3, max: P3) -> Result<Aabb> {
        check_point(&min, 0)?;
        check_point(&max, 1)?;
        if (0..3).any(|k| min[k] > max[k]) {
            return Err(Error::malformed("a box ends before it starts"));
        }
        Ok(Aabb { min, max })
    }
    pub fn of<'a>(points: impl IntoIterator<Item = &'a P3>) -> Aabb {
        points.into_iter().fold(Aabb::EMPTY, |b, p| b.union(&Aabb { min: *p, max: *p }))
    }
    #[inline]
    pub fn union(&self, o: &Aabb) -> Aabb {
        Aabb {
            min: [self.min[0].min(o.min[0]), self.min[1].min(o.min[1]), self.min[2].min(o.min[2])],
            max: [self.max[0].max(o.max[0]), self.max[1].max(o.max[1]), self.max[2].max(o.max[2])],
        }
    }
    /// Exact: comparing two `f64` does not round.
    #[inline]
    pub fn meets(&self, o: &Aabb) -> bool {
        (0..3).all(|k| self.min[k] <= o.max[k] && o.min[k] <= self.max[k])
    }
    pub fn relation(&self, o: &Aabb) -> Overlap {
        if !self.meets(o) {
            Overlap::Disjoint
        } else if (0..3).all(|k| self.min[k].max(o.min[k]) < self.max[k].min(o.max[k])) {
            Overlap::Overlap
        } else {
            Overlap::Touch
        }
    }
    pub fn contains(&self, p: &P3) -> bool {
        (0..3).all(|k| self.min[k] <= p[k] && p[k] <= self.max[k])
    }
    /// Twice the middle, which orders boxes along an axis as well as the middle does.
    #[inline]
    pub(crate) fn twice_middle(&self, k: usize) -> f64 {
        self.min[k] + self.max[k]
    }
    pub fn size(&self) -> P3 {
        [0, 1, 2].map(|k| self.max[k] - self.min[k])
    }
    /// The square of the shortest distance. It never becomes larger when either box grows, rounding included.
    #[inline]
    pub fn distance_squared(&self, o: &Aabb) -> f64 {
        (0..3).fold(0.0, |s, k| {
            let d = (self.min[k] - o.max[k]).max(o.min[k] - self.max[k]).max(0.0);
            s + d * d
        })
    }
    /// Larger by `by` on every side, and never smaller than that by rounding.
    pub fn grow(&self, by: f64) -> Aabb {
        Aabb { min: self.min.map(|x| (x - by).next_down()), max: self.max.map(|x| (x + by).next_up()) }
    }
}
