//! Lux at points from point lights, with hard shadows from triangles.

use std::sync::atomic::{AtomicBool, Ordering};

use crate::{Refusal, V3, finite, within};

/// Rays per call. Each point sends one to each light.
pub const MAX_RAYS: usize = 1 << 28;
pub const MAX_TRIANGLES: usize = 1 << 22;
/// Points between two looks at the cancel flag.
const CHUNK: usize = 64;
const LANES: usize = 8;
/// The same two limits as the reference and the product's `light.direct@1`.
const END_M: f64 = 1e-6;
const ALONG: f64 = 1e-14;

#[derive(Clone, Copy, Debug)]
pub struct Light {
    pub at: V3,
    /// Candela, the same in every direction.
    pub intensity: f64,
}

/// Triangles in blocks of [`LANES`], each number of a block side by side.
struct Block {
    a: [[f64; LANES]; 3],
    e1: [[f64; LANES]; 3],
    e2: [[f64; LANES]; 3],
}

fn blocks(triangles: &[[V3; 3]]) -> Vec<Block> {
    let mut out = Vec::with_capacity(triangles.len().div_ceil(LANES));
    for group in triangles.chunks(LANES) {
        // Empty lanes hold a triangle without area, which blocks nothing.
        let mut b = Block { a: [[0.0; LANES]; 3], e1: [[0.0; LANES]; 3], e2: [[0.0; LANES]; 3] };
        for (lane, [p, q, r]) in group.iter().enumerate() {
            for k in 0..3 {
                b.a[k][lane] = p[k];
                b.e1[k][lane] = q[k] - p[k];
                b.e2[k][lane] = r[k] - p[k];
            }
        }
        out.push(b);
    }
    out
}

/// Whether anything stands strictly between the ends of a ray. Möller and Trumbore, both sides.
fn blocked(from: V3, d: V3, reach: f64, solid: &[Block]) -> bool {
    let end = reach - END_M;
    solid.iter().any(|b| {
        let mut any = false;
        for l in 0..LANES {
            let (e1, e2) = ([b.e1[0][l], b.e1[1][l], b.e1[2][l]], [b.e2[0][l], b.e2[1][l], b.e2[2][l]]);
            let h = cross(d, e2);
            let det = dot(e1, h);
            let s = [from[0] - b.a[0][l], from[1] - b.a[1][l], from[2] - b.a[2][l]];
            let u = dot(s, h) / det;
            let q = cross(s, e1);
            let v = dot(d, q) / det;
            let t = dot(e2, q) / det;
            any |=
                (det.abs() >= ALONG) & (0.0..=1.0).contains(&u) & (v >= 0.0) & (u + v <= 1.0) & (t > END_M) & (t < end);
        }
        any
    })
}
fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/// One row per point, one column per light: `I·cosθ / d²`, or 0 in shadow and for light from behind.
///
/// # Errors
/// For input that is not finite, too large, or has a light on a point, and when `cancel` is set.
pub fn illuminance(
    points: &[V3],
    normals: &[V3],
    lights: &[Light],
    triangles: &[[V3; 3]],
    threads: usize,
    cancel: &AtomicBool,
) -> Result<Vec<f64>, Refusal> {
    if points.len() != normals.len() {
        return Err(Refusal::WrongShape("one normal per point"));
    }
    if points.len().checked_mul(lights.len()).is_none_or(|n| n > MAX_RAYS) || triangles.len() > MAX_TRIANGLES {
        return Err(Refusal::TooLarge("rays or triangles"));
    }
    finite("points", points.iter().flatten().copied())?;
    finite("normals", normals.iter().flatten().copied())?;
    finite("lights", lights.iter().flat_map(|l| [l.at[0], l.at[1], l.at[2], l.intensity]))?;
    finite("triangles", triangles.iter().flatten().flatten().copied())?;
    within("intensity", lights.iter().all(|l| l.intensity >= 0.0))?;
    if points.is_empty() || lights.is_empty() {
        return Ok(Vec::new());
    }

    let solid = blocks(triangles);
    let row = |p: &V3, n: &V3, out: &mut [f64]| -> Result<(), Refusal> {
        let length = dot(*n, *n).sqrt();
        if length == 0.0 || !length.is_finite() {
            return Err(Refusal::Singular("normal"));
        }
        for (light, lux) in lights.iter().zip(out) {
            let to = [light.at[0] - p[0], light.at[1] - p[1], light.at[2] - p[2]];
            let d = dot(to, to).sqrt();
            if d <= END_M || !d.is_finite() {
                return Err(Refusal::Singular("light on a point"));
            }
            let direction = to.map(|x| x / d);
            let cosine = dot(direction, *n) / length;
            *lux = if cosine > 0.0 && !blocked(*p, direction, d, &solid) {
                light.intensity * cosine / (d * d)
            } else {
                0.0
            };
        }
        Ok(())
    };

    let mut lux = vec![0.0; points.len() * lights.len()];
    let part = points.len().div_ceil(threads.max(1));
    std::thread::scope(|scope| {
        let running: Vec<_> = lux
            .chunks_mut(part * lights.len())
            .zip(points.chunks(part).zip(normals.chunks(part)))
            .map(|(out, (points, normals))| {
                scope.spawn(move || {
                    for (i, (p, n)) in points.iter().zip(normals).enumerate() {
                        if i % CHUNK == 0 && cancel.load(Ordering::Relaxed) {
                            return Err(Refusal::Cancelled);
                        }
                        row(p, n, &mut out[i * lights.len()..(i + 1) * lights.len()])?;
                    }
                    Ok(())
                })
            })
            .collect();
        running.into_iter().try_for_each(|r| r.join().unwrap_or(Err(Refusal::Cancelled)))
    })?;
    Ok(lux)
}
