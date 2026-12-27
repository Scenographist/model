//! Which device to use for one workload, decided from measurements and from nothing else.

/// Written before the first measurement. A device has to be this many times faster from call to result.
pub const REQUIRED_GAIN: f64 = 1.5;

#[derive(Debug, Clone, PartialEq)]
pub struct Measured {
    pub name: String,
    pub kind: crate::Kind,
    /// Digest of workload and size. Only equal ones may be compared.
    pub workload: String,
    /// Median wall time from call to result, with upload and readback.
    pub end_to_end_ms: f64,
    /// Whether every result was equal to the reference.
    pub correct: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Choice {
    Cpu { reason: String },
    Device { name: String, gain: f64 },
}

/// `cpu_ms` is the best CPU implementation at hand, not the slowest one.
pub fn choose(workload: &str, cpu_ms: f64, devices: &[Measured]) -> Choice {
    let mut reasons = Vec::new();
    let mut best: Option<(&Measured, f64)> = None;
    for d in devices {
        let gain = cpu_ms / d.end_to_end_ms;
        let fault = if d.workload != workload { Some("measured on another workload".into()) }
            else if d.kind != crate::Kind::ReportedHardware { Some(format!("it is {}, not a GPU", d.kind.name())) }
            else if !d.correct { Some("its results differ from the reference".into()) }
            else if !gain.is_finite() || gain <= 0.0 { Some("no usable time".into()) }
            else if gain < REQUIRED_GAIN { Some(format!("{gain:.2} times the CPU, and {REQUIRED_GAIN} is needed")) }
            else { None };
        match fault {
            Some(why) => reasons.push(format!("{}: {why}", d.name)),
            None if best.is_none_or(|(_, g)| gain > g) => best = Some((d, gain)),
            None => {}
        }
    }
    match best {
        Some((d, gain)) => Choice::Device { name: d.name.clone(), gain },
        None => Choice::Cpu { reason: if reasons.is_empty() { "no device was measured".into() } else { reasons.join("; ") } },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Kind;
    fn device(kind: Kind, ms: f64) -> Measured {
        Measured { name: "d".into(), kind, workload: "w".into(), end_to_end_ms: ms, correct: true }
    }
    #[test]
    fn only_a_correct_measured_gain_on_reported_hardware_moves_work_off_the_cpu() {
        assert_eq!(choose("w", 15.0, &[device(Kind::ReportedHardware, 10.0)]), Choice::Device { name: "d".into(), gain: 1.5 });
        let stays = |d: Measured, word: &str| match choose("w", 15.0, &[d]) {
            Choice::Cpu { reason } => assert!(reason.contains(word), "{reason}"),
            other => panic!("{other:?}"),
        };
        stays(device(Kind::ReportedHardware, 10.1), "1.5 is needed");
        stays(device(Kind::Software, 0.1), "not a GPU");
        stays(device(Kind::Unknown, 0.1), "not a GPU");
        stays(Measured { correct: false, ..device(Kind::ReportedHardware, 0.1) }, "differ");
        stays(Measured { workload: "x".into(), ..device(Kind::ReportedHardware, 0.1) }, "another workload");
        stays(device(Kind::ReportedHardware, 0.0), "no usable time");
        stays(device(Kind::ReportedHardware, f64::NAN), "no usable time");
        assert_eq!(choose("w", 1.0, &[]), Choice::Cpu { reason: "no device was measured".into() });
    }
}
