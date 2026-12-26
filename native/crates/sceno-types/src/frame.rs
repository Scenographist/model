use crate::{Error, P3, Result};

/// A unit of length. The inch is 0.0254 m by definition, so every ratio is exact.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum LengthUnit {
    M,
    Cm,
    Mm,
    In,
    Ft,
}
impl LengthUnit {
    pub const ALL: [LengthUnit; 5] = [LengthUnit::M, LengthUnit::Cm, LengthUnit::Mm, LengthUnit::In, LengthUnit::Ft];
    /// Tenths of a millimetre in one unit: a whole number for each of them.
    pub const fn tenth_millimetres(self) -> u32 {
        match self {
            LengthUnit::M => 10_000,
            LengthUnit::Cm => 100,
            LengthUnit::Mm => 10,
            LengthUnit::In => 254,
            LengthUnit::Ft => 3048,
        }
    }
    pub const fn as_str(self) -> &'static str {
        match self {
            LengthUnit::M => "m",
            LengthUnit::Cm => "cm",
            LengthUnit::Mm => "mm",
            LengthUnit::In => "in",
            LengthUnit::Ft => "ft",
        }
    }
    pub fn parse(s: &str) -> Option<LengthUnit> {
        LengthUnit::ALL.into_iter().find(|u| u.as_str() == s)
    }
}

/// Rows map scene coordinates to a frame's own axes. Each entry is 0, 1 or −1, with one per row and column.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Axes([[i8; 3]; 3]);
impl Axes {
    pub const SCENE: Axes = Axes([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
    /// IFC, STEP, Blender: right-handed, Z up. (x, y, z) → (x, −z, y).
    pub const Z_UP: Axes = Axes([[1, 0, 0], [0, 0, -1], [0, 1, 0]]);
    pub fn new(rows: [[i8; 3]; 3]) -> Result<Axes> {
        let one = |v: [i8; 3]| v.iter().filter(|x| x.abs() == 1).count() == 1 && v.iter().all(|x| x.abs() <= 1);
        let column = |k: usize| [rows[0][k], rows[1][k], rows[2][k]];
        // `i8::MIN` has no absolute value.
        if rows.iter().flatten().any(|x| *x == i8::MIN) || !rows.into_iter().chain([0, 1, 2].map(column)).all(one) {
            return Err(Error::malformed("axes have to be a signed permutation"));
        }
        Ok(Axes(rows))
    }
    pub const fn rows(self) -> [[i8; 3]; 3] {
        self.0
    }
    fn determinant(self) -> i8 {
        let m = self.0;
        m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
            + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
    }
}

/// A unit and the direction of the axes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Frame {
    pub unit: LengthUnit,
    pub axes: Axes,
}
impl Frame {
    /// The product's scene, and glTF: metres, right-handed, Y up.
    pub const SCENE: Frame = Frame { unit: LengthUnit::M, axes: Axes::SCENE };
    pub const Z_UP_M: Frame = Frame { unit: LengthUnit::M, axes: Axes::Z_UP };
    pub const Z_UP_MM: Frame = Frame { unit: LengthUnit::Mm, axes: Axes::Z_UP };
}

/// How to carry a point from one frame to another.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FrameChange {
    axes: Axes,
    /// The ratio of the units, as a fraction in lowest terms.
    scale: (u32, u32),
}
impl FrameChange {
    pub fn between(from: Frame, to: Frame) -> FrameChange {
        let (a, b) = (to.axes.0, from.axes.0);
        // The inverse of a signed permutation is its transpose.
        let axes = Axes([0, 1, 2].map(|i| [0, 1, 2].map(|j| (0..3).map(|k| a[i][k] * b[j][k]).sum())));
        let (n, d) = (from.unit.tenth_millimetres(), to.unit.tenth_millimetres());
        let g = gcd(n, d);
        FrameChange { axes, scale: (n / g, d / g) }
    }
    pub const fn scale(self) -> (u32, u32) {
        self.scale
    }
    /// The change turns a left hand into a right one, so windings have to be reversed.
    pub fn mirrors(self) -> bool {
        self.axes.determinant() < 0
    }
    /// The nearest `f64` to the exact result, when only one of the two numbers of the ratio is not 1.
    /// Otherwise there are two roundings instead of one.
    pub fn point(self, p: P3) -> P3 {
        let (n, d) = (f64::from(self.scale.0), f64::from(self.scale.1));
        self.axes.0.map(|row| {
            let x = row.iter().zip(p).fold(0.0, |s, (a, x)| match a {
                1 => x,
                -1 => -x,
                _ => s,
            });
            x * n / d + 0.0
        })
    }
}
const fn gcd(a: u32, b: u32) -> u32 {
    if b == 0 { a } else { gcd(b, a % b) }
}
