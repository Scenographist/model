//! Lux at points from point lights, with hard shadows from triangles.

use std::sync::atomic::{AtomicBool, Ordering};

use crate::{Refusal, V3, finite, within};

/// Rays per call. Each point sends one to each light.
pub const MAX_RAYS: usize = 1 << 28;
pub const MAX_TRIANGLES: usize = 1 << 22;
/// Blocks of triangles between two looks at the cancel flag.
const CHUNK: usize = 1 << 12;
pub const MAX_THREADS: usize = 256;
/// Farthest coordinate, metres.
pub const FARTHEST_M: f64 = 1e9;
const LANES: usize = 8;
/// What is this near to either end of a ray is the surface itself or the lamp, as in the reference and the product.
const END_M: f64 = 1e-6;

#[derive(Clone, Copy, Debug)]
pub struct Light {
    pub at: V3,
    /// Candela, the same in every direction.
    pub intensity: f64,
}

/// Corners of [`LANES`] triangles: corner, axis, triangle.
type Block = [[[f64; LANES]; 3]; 3];

fn blocks(triangles: &[[V3; 3]]) -> Vec<Block> {
    // Empty lanes hold a triangle without area, which blocks nothing.
    let mut out = vec![[[[0.0; LANES]; 3]; 3]; triangles.len().div_ceil(LANES)];
    for (i, triangle) in triangles.iter().enumerate() {
        for (corner, p) in triangle.iter().enumerate() {
            for axis in 0..3 {
                out[i / LANES][corner][axis][i % LANES] = p[axis];
            }
        }
    }
    out
}

/// Whether anything stands strictly between the ends of a ray, seen from either side. `None` when cancelled.
///
/// After Woop, Benthin and Wald (2013): the ray is turned into the z axis, and the signs of three areas decide. Two
/// triangles that share an edge work out the same area with opposite signs, so no ray slips between them.
fn blocked(from: V3, d: V3, reach: f64, solid: &[Block], cancel: &AtomicBool) -> Option<bool> {
    let z = (0..3).fold(0, |best, k| if d[k].abs() > d[best].abs() { k } else { best });
    let (x, y) = ((z + 1) % 3, (z + 2) % 3);
    let (lean_x, lean_y, along) = (d[x] / d[z], d[y] / d[z], d[z]);
    let end = reach - END_M;
    for part in solid.chunks(CHUNK) {
        if cancel.load(Ordering::Relaxed) {
            return None;
        }
        for b in part {
            let mut any = false;
            #[allow(clippy::needless_range_loop, reason = "one triangle is spread over nine arrays")]
            for l in 0..LANES {
                let flat = |c: usize| {
                    let depth = b[c][z][l] - from[z];
                    (b[c][x][l] - from[x] - lean_x * depth, b[c][y][l] - from[y] - lean_y * depth, depth / along)
                };
                let ((ax, ay, az), (bx, by, bz), (cx, cy, cz)) = (flat(0), flat(1), flat(2));
                let (u, v, w) = (cx * by - cy * bx, ax * cy - ay * cx, bx * ay - by * ax);
                let area = u + v + w;
                let inside = ((u >= 0.0) & (v >= 0.0) & (w >= 0.0)) | ((u <= 0.0) & (v <= 0.0) & (w <= 0.0));
                let t = (u * az + v * bz + w * cz) / area;
                any |= inside & (area != 0.0) & (t > END_M) & (t < end);
            }
            if any {
                return Some(true);
            }
        }
    }
    Some(false)
}

#[cfg(test)]
#[test]
fn one_ray_past_many_triangles_can_be_cancelled() {
    let solid = blocks(&[[[9.0, 1.0, 9.0], [9.5, 1.0, 9.0], [9.0, 1.0, 9.5]]]);
    let ask = |cancel| blocked([0.0; 3], [0.0, 1.0, 0.0], 3.0, &solid, &AtomicBool::new(cancel));
    assert_eq!((ask(false), ask(true)), (Some(false), None));
}

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// One row per point, one column per light: `I·cosθ / d²`, or 0 in shadow and for light from behind.
///
/// # Errors
/// For input that is not finite, too large, farther out than [`FARTHEST_M`], or has a light on a point, and when `cancel` is set.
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
    let far = |v: &V3| v.iter().any(|x| x.abs() > FARTHEST_M);
    if points.iter().any(far) || lights.iter().any(|l| far(&l.at)) || triangles.iter().flatten().any(far) {
        return Err(Refusal::OutOfRange("position"));
    }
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
            let open = cosine > 0.0 && !blocked(*p, direction, d, &solid, cancel).ok_or(Refusal::Cancelled)?;
            *lux = if open { light.intensity * cosine / (d * d) } else { 0.0 };
        }
        Ok(())
    };

    let mut lux = vec![0.0; points.len() * lights.len()];
    let part = points.len().div_ceil(threads.clamp(1, MAX_THREADS));
    std::thread::scope(|scope| {
        let running: Vec<_> = lux
            .chunks_mut(part * lights.len())
            .zip(points.chunks(part).zip(normals.chunks(part)))
            .map(|(out, (points, normals))| {
                scope.spawn(move || {
                    for (i, (p, n)) in points.iter().zip(normals).enumerate() {
                        if cancel.load(Ordering::Relaxed) {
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
