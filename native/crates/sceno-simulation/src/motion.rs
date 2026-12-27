//! Moves with limited speed and acceleration, a swinging load, and boxes that meet while moving.

use crate::{Refusal, V3, finite, within};

pub const GRAVITY: f64 = 9.80665;
/// Steps of one integration at the finest level.
pub const MAX_STEPS: u32 = 1 << 24;

/// Metres from the start at time `t` of a move from rest to rest.
///
/// # Errors
/// For a negative distance, or a speed or acceleration that is not above 0.
pub fn position(distance: f64, top_speed: f64, acceleration: f64, t: f64) -> Result<f64, Refusal> {
    finite("move", [distance, top_speed, acceleration, t])?;
    within("move", distance >= 0.0 && top_speed > 0.0 && acceleration > 0.0)?;
    let v = top_speed.min((distance * acceleration).sqrt());
    if v == 0.0 {
        return Ok(if t > 0.0 { distance } else { 0.0 });
    }
    let ramp = v / acceleration;
    let cruise = (distance / v - ramp).max(0.0);
    let end = 2.0 * ramp + cruise;
    Ok(if t <= 0.0 {
        0.0
    } else if t < ramp {
        acceleration * t * t / 2.0
    } else if t < ramp + cruise {
        acceleration * ramp * ramp / 2.0 + v * (t - ramp)
    } else if t < end {
        distance - acceleration * (end - t) * (end - t) / 2.0
    } else {
        distance
    })
}

#[derive(Clone, Copy, Debug)]
pub struct Swing {
    /// Radians from hanging straight down, and radians per second.
    pub angle: f64,
    pub rate: f64,
    pub length: f64,
    /// Per second.
    pub damping: f64,
}

/// Angle and rate after `time`: fourth-order Runge–Kutta in `steps` equal steps.
///
/// # Errors
/// For input outside its range.
pub fn swing_in(s: &Swing, time: f64, steps: u32) -> Result<[f64; 2], Refusal> {
    finite("swing", [s.angle, s.rate, s.length, s.damping, time])?;
    within("swing", s.length > 0.0 && s.damping >= 0.0 && time > 0.0 && (1..=MAX_STEPS).contains(&steps))?;
    let w2 = GRAVITY / s.length;
    let slope = |y: [f64; 2]| [y[1], -w2 * y[0].sin() - s.damping * y[1]];
    let h = time / f64::from(steps);
    let mut y = [s.angle, s.rate];
    for _ in 0..steps {
        let on = |k: [f64; 2], c: f64| [y[0] + c * k[0], y[1] + c * k[1]];
        let k1 = slope(y);
        let k2 = slope(on(k1, h / 2.0));
        let k3 = slope(on(k2, h / 2.0));
        let k4 = slope(on(k3, h));
        for i in 0..2 {
            y[i] += h / 6.0 * (k1[i] + 2.0 * (k2[i] + k3[i]) + k4[i]);
        }
    }
    finite("swing", y)?;
    Ok(y)
}

/// Halves the step until two answers differ by at most `tolerance`, and gives the finer one with its steps.
///
/// It starts with steps that are short beside the fastest swing and the damping. With long steps the method kills the
/// swing, and then two wrong answers agree.
///
/// # Errors
/// [`Refusal::NotConverged`] if `most` steps do not get there. The last answer is not returned.
pub fn swing(s: &Swing, time: f64, tolerance: f64, most: u32) -> Result<([f64; 2], u32), Refusal> {
    within("tolerance", tolerance > 0.0 && tolerance.is_finite() && most <= MAX_STEPS)?;
    swing_in(s, time, 1)?;
    // No swing or turn is faster than this, in radians per second: all energy in the lowest point.
    let fastest = (s.rate * s.rate + 4.0 * GRAVITY / s.length).sqrt().max(s.damping);
    let need = 4.0 * fastest * time;
    let mut steps = 16_u32;
    while f64::from(steps) < need {
        steps = steps.checked_mul(2).filter(|n| *n <= most / 2).ok_or(Refusal::NotConverged)?;
    }
    let mut coarse = swing_in(s, time, steps)?;
    while steps <= most / 2 {
        steps *= 2;
        let fine = swing_in(s, time, steps)?;
        if (coarse[0] - fine[0]).abs().max((coarse[1] - fine[1]).abs()) <= tolerance {
            return Ok((fine, steps));
        }
        coarse = fine;
    }
    Err(Refusal::NotConverged)
}

#[derive(Clone, Copy, Debug)]
pub struct MovingBox {
    pub low: V3,
    pub high: V3,
    /// Metres per second.
    pub velocity: V3,
}

/// The first time from 0 to `horizon` at which two boxes share a point. Sliding along a face counts.
///
/// # Errors
/// For a box whose low corner is above its high corner, or a negative horizon.
pub fn boxes_touch(a: &MovingBox, b: &MovingBox, horizon: f64) -> Result<Option<f64>, Refusal> {
    for x in [a, b] {
        finite("box", x.low.into_iter().chain(x.high).chain(x.velocity))?;
        within("box", (0..3).all(|k| x.low[k] <= x.high[k]))?;
    }
    finite("horizon", [horizon])?;
    within("horizon", horizon >= 0.0)?;
    let (mut enter, mut leave) = (0.0_f64, horizon);
    for k in 0..3 {
        let v = b.velocity[k] - a.velocity[k];
        if v == 0.0 {
            if b.high[k] < a.low[k] || b.low[k] > a.high[k] {
                return Ok(None);
            }
            continue;
        }
        let (p, q) = ((a.low[k] - b.high[k]) / v, (a.high[k] - b.low[k]) / v);
        enter = enter.max(p.min(q));
        leave = leave.min(p.max(q));
    }
    Ok((enter <= leave).then_some(enter + 0.0))
}
