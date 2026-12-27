//! What still air takes from a pure tone, by the formula of ISO 9613-1, as in the Python reference.

use crate::{Refusal, finite, within};

const P0: f64 = 101.325;

/// Decibels per metre. Humidity is relative, in percent; pressure in kilopascal.
///
/// # Errors
/// Outside −20 to 50 °C, 0 to 100 %, 200 kPa and 50 Hz to 10 kHz per atmosphere.
pub fn air_absorption(frequency: f64, celsius: f64, humidity: f64, kilopascal: f64) -> Result<f64, Refusal> {
    finite("air", [frequency, celsius, humidity, kilopascal])?;
    let (t, p) = (celsius + 273.15, kilopascal / P0);
    within("air", (-20.0..=50.0).contains(&celsius) && (0.0..=100.0).contains(&humidity) && p > 0.0 && p <= 2.0)?;
    within("frequency", (50.0..=10_000.0).contains(&(frequency / p)))?;
    let r = t / 293.15;
    let h = humidity * 10f64.powf(-6.8346 * (273.16 / t).powf(1.261) + 4.6151) / p;
    let oxygen = p * (24.0 + 4.04e4 * h * (0.02 + h) / (0.391 + h));
    let nitrogen = p * r.powf(-0.5) * (9.0 + 280.0 * h * (-4.170 * (r.powf(-1.0 / 3.0) - 1.0)).exp());
    let f2 = frequency * frequency;
    let relaxing = 0.01275 * (-2239.1 / t).exp() / (oxygen + f2 / oxygen)
        + 0.1068 * (-3352.0 / t).exp() / (nitrogen + f2 / nitrogen);
    Ok(8.686 * f2 * (1.84e-11 / p * r.sqrt() + r.powf(-2.5) * relaxing))
}
