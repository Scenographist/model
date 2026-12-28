//! Which device to use for one workload, decided from measurements and from nothing else.

/// Written before the first measurement. A device has to be this many times faster from call to result.
pub const REQUIRED_GAIN: f64 = 1.5;

#[derive(Debug, Clone, PartialEq)]
pub struct Measured {
    pub name: String,
    pub class: crate::Class,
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

/// `cpu` holds the time of every CPU implementation there is, and the fastest one counts. One without a time keeps the
/// work on the CPU: a device that beats only a slow method has shown nothing.
pub fn choose(workload: &str, cpu: &[(&str, Option<f64>)], devices: &[Measured]) -> Choice {
    let mut cpu_ms = f64::INFINITY;
    for (name, ms) in cpu {
        match ms {
            Some(ms) if ms.is_finite() && *ms > 0.0 => cpu_ms = cpu_ms.min(*ms),
            _ => return Choice::Cpu { reason: format!("{name} was not measured on this workload") },
        }
    }
    if cpu.is_empty() {
        return Choice::Cpu { reason: "no CPU implementation was measured".into() };
    }
    let mut reasons = Vec::new();
    let mut best: Option<(&Measured, f64)> = None;
    for d in devices {
        let gain = cpu_ms / d.end_to_end_ms;
        let fault = if d.workload != workload {
            Some("measured on another workload".into())
        } else if !d.class.is_gpu() {
            Some(format!("it is {}, not a GPU", d.class.name()))
        } else if !d.correct {
            Some("its results differ from the reference".into())
        } else if !gain.is_finite() || gain <= 0.0 {
            Some("no usable time".into())
        } else if gain < REQUIRED_GAIN {
            Some(format!("{gain:.2} times the CPU, and {REQUIRED_GAIN} is needed"))
        } else {
            None
        };
        match fault {
            Some(why) => reasons.push(format!("{}: {why}", d.name)),
            None if best.is_none_or(|(_, g)| gain > g) => best = Some((d, gain)),
            None => {}
        }
    }
    match best {
        Some((d, gain)) => Choice::Device { name: d.name.clone(), gain },
        None => Choice::Cpu {
            reason: if reasons.is_empty() { "no device was measured".into() } else { reasons.join("; ") },
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Class;
    fn device(class: Class, ms: f64) -> Measured {
        Measured { name: "d".into(), class, workload: "w".into(), end_to_end_ms: ms, correct: true }
    }
    #[test]
    fn only_a_correct_measured_gain_on_reported_hardware_moves_work_off_the_cpu() {
        assert_eq!(
            choose("w", &[("plain", Some(40.0)), ("index", Some(15.0))], &[device(Class::NvidiaGpu, 10.0)]),
            Choice::Device { name: "d".into(), gain: 1.5 }
        );
        let stays = |d: Measured, word: &str| match choose("w", &[("plain", Some(40.0)), ("index", Some(15.0))], &[d]) {
            Choice::Cpu { reason } => assert!(reason.contains(word), "{reason}"),
            other => panic!("{other:?}"),
        };
        stays(device(Class::NvidiaGpu, 10.1), "1.5 is needed");
        stays(device(Class::SoftwareVulkan, 0.1), "not a GPU");
        stays(device(Class::Unknown, 0.1), "not a GPU");
        stays(Measured { correct: false, ..device(Class::NvidiaGpu, 0.1) }, "differ");
        stays(Measured { workload: "x".into(), ..device(Class::NvidiaGpu, 0.1) }, "another workload");
        stays(device(Class::NvidiaGpu, 0.0), "no usable time");
        stays(device(Class::NvidiaGpu, f64::NAN), "no usable time");
        assert_eq!(choose("w", &[("plain", Some(1.0))], &[]), Choice::Cpu { reason: "no device was measured".into() });
        // The best CPU version has to be known.
        for index in [None, Some(f64::NAN), Some(0.0)] {
            let choice = choose("w", &[("plain", Some(40.0)), ("index", index)], &[device(Class::NvidiaGpu, 0.1)]);
            assert_eq!(choice, Choice::Cpu { reason: "index was not measured on this workload".into() });
        }
        assert!(matches!(choose("w", &[], &[device(Class::AppleGpu, 0.1)]), Choice::Cpu { .. }));
    }
}
