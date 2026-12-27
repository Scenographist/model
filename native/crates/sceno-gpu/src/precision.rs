//! How exactly a device computes in f32, measured by running six operations and comparing bits with this CPU.
use crate::{Batch, Cancel, Engine, Job, Refusal};
use std::time::Duration;

pub const OPERATIONS: [&str; 5] = ["add", "subtract", "multiply", "divide", "sqrt"];
const SHADER: &str = include_str!("../shaders/precision.wgsl");
const PAIRS: usize = 4096;

#[derive(Debug, Clone, PartialEq)]
pub struct Precision {
    pub pairs: usize,
    /// Largest distance from the correctly rounded result, in units in the last place, per operation.
    pub worst_ulp: [u32; 5],
    /// Whether results too small for a normal f32 survive. WGSL allows a device to make them zero.
    pub keeps_subnormals: bool,
}

/// Steps between two finite f32 values along the number line.
pub fn ulps(a: f32, b: f32) -> u32 {
    if a.is_nan() || b.is_nan() {
        return if a.is_nan() && b.is_nan() { 0 } else { u32::MAX };
    }
    let line = |x: f32| {
        let i = x.to_bits() as i32;
        i64::from(if i < 0 { i32::MIN.wrapping_sub(i) } else { i })
    };
    (line(a) - line(b)).unsigned_abs() as u32
}

/// Fixed values between 2⁻²⁰ and 2²⁰, of both signs. The same on every machine.
fn values() -> Vec<f32> {
    let mut state = 0x9e37_79b9u32;
    let mut next = || {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        state
    };
    (0..PAIRS * 2)
        .map(|_| {
            let (bits, exponent) = (next(), next() % 40);
            f32::from_bits((bits & 0x807f_ffff) | ((107 + exponent) << 23))
        })
        .collect()
}

pub fn measure(engine: &Engine) -> Result<Precision, Refusal> {
    let mut values = values();
    // The last pair adds up to a number below the smallest normal f32.
    let small = f32::MIN_POSITIVE;
    values.extend([small * 1.5, -small]);
    let count = values.len() / 2;
    let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_le_bytes()).collect();
    let (out, _) = engine.run(
        &Job {
            shader: SHADER,
            entry: "main",
            inputs: &[&bytes],
            output_bytes: count as u64 * 20,
            batches: &[Batch { uniform: [count as u32, 0, 0, 0], groups: [count.div_ceil(64) as u32, 1, 1] }],
            deadline: Duration::from_secs(20),
        },
        &Cancel::default(),
    )?;
    let got: Vec<f32> = out.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    let mut worst_ulp = [0; 5];
    for (pair, row) in values.chunks_exact(2).zip(got.chunks_exact(5)).take(PAIRS) {
        let (a, b) = (pair[0], pair[1]);
        for (k, want) in [a + b, a - b, a * b, a / b, a.abs().sqrt()].into_iter().enumerate() {
            worst_ulp[k] = worst_ulp[k].max(ulps(row[k], want));
        }
    }
    Ok(Precision { pairs: PAIRS, worst_ulp, keeps_subnormals: got[PAIRS * 5] == small * 0.5 })
}

impl Precision {
    /// WGSL asks for correct rounding of add, subtract and multiply, in a direction it leaves open, and 2.5 units for divide.
    /// It defines a square root by a division and an inverse root of 2 units, which is less than 7 together.
    pub fn within_wgsl(&self) -> bool {
        self.worst_ulp[..3].iter().all(|u| *u <= 1) && self.worst_ulp[3] <= 3 && self.worst_ulp[4] <= 7
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn counts_steps_across_zero_and_treats_nan_as_far() {
        assert_eq!(ulps(1.0, 1.0 + f32::EPSILON), 1);
        assert_eq!(ulps(0.0, -0.0), 0);
        assert_eq!(ulps(f32::from_bits(1), -f32::from_bits(1)), 2);
        assert_eq!(ulps(f32::NAN, 1.0), u32::MAX);
    }
    #[test]
    fn a_wide_error_is_outside_wgsl() {
        let p = Precision { pairs: 1, worst_ulp: [1, 1, 1, 3, 7], keeps_subnormals: false };
        assert!(p.within_wgsl());
        assert!(!Precision { worst_ulp: [0, 0, 2, 0, 0], ..p.clone() }.within_wgsl());
        assert!(!Precision { worst_ulp: [0, 0, 0, 4, 0], ..p.clone() }.within_wgsl());
        assert!(!Precision { worst_ulp: [0, 0, 0, 0, u32::MAX], ..p }.within_wgsl(), "a square root that is no number");
    }
}
