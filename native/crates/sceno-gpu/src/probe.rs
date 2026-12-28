//! What this machine has. A fact that cannot be read says so with its reason, and is never guessed.
use crate::engine::{adapters, kind_of};
use crate::precision::{self, OPERATIONS};
use crate::{Class, Engine, Kind, device};
use serde_json::{Value, json};
use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const SCHEMA: &str = "sceno.model.gpu-capabilities/v1";

pub fn unavailable(reason: impl Into<String>) -> Value {
    json!({ "state": "unavailable", "reason": reason.into() })
}
fn available(value: Value) -> Value {
    json!({ "state": "available", "value": value })
}

/// The whole record.
pub fn probe() -> Value {
    let list = adapters();
    let seen: Vec<Value> = list.iter().map(adapter).collect();
    let hardware = list.iter().filter(|a| kind_of(&a.get_info()) == Kind::ReportedHardware).count();
    json!({
        "schema": SCHEMA,
        "cpu": cpu(),
        "adapters": if seen.is_empty() { unavailable("no Vulkan or Metal adapter was found") } else { available(json!(seen)) },
        "cuda": cuda("nvidia-smi"),
        "metal": if cfg!(target_os = "macos") { json!({ "state": "see-adapters" }) } else { unavailable("Metal exists only on Apple systems") },
        "reportedHardware": hardware,
        "runtime": { "crate": env!("CARGO_PKG_VERSION"), "wgpu": "31.0.1", "os": std::env::consts::OS, "arch": std::env::consts::ARCH },
    })
}

fn cpu() -> Value {
    let info = std::fs::read_to_string("/proc/cpuinfo").unwrap_or_default();
    let memory = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let line = |text: &str, key: &str| {
        text.lines().find(|l| l.starts_with(key)).and_then(|l| l.split_once(':')).map(|(_, v)| v.trim().to_string())
    };
    let threads = std::thread::available_parallelism()
        .map(|n| json!({ "state": "available", "value": n.get() }))
        .unwrap_or_else(|e| unavailable(e.to_string()));
    let bytes =
        line(&memory, "MemTotal").and_then(|v| v.split_whitespace().next()?.parse::<u64>().ok()).map(|kib| kib * 1024);
    json!({
        "model": line(&info, "model name").map(|v| available(json!(v))).unwrap_or_else(|| unavailable("/proc/cpuinfo names no model")),
        "threads": threads,
        "memoryBytes": bytes.map(|v| available(json!(v))).unwrap_or_else(|| unavailable("/proc/meminfo gives no total")),
        "vectors": vectors(),
    })
}

#[cfg(target_arch = "x86_64")]
fn vectors() -> Value {
    json!({ "avx2": is_x86_feature_detected!("avx2"), "fma": is_x86_feature_detected!("fma"), "avx512f": is_x86_feature_detected!("avx512f") })
}
#[cfg(not(target_arch = "x86_64"))]
fn vectors() -> Value {
    unavailable("not read on this architecture")
}

fn adapter(a: &wgpu::Adapter) -> Value {
    let (info, limits, features) = (a.get_info(), a.limits(), a.features());
    let has = |f| features.contains(f);
    let (status, precision) = match Engine::on(a).and_then(|e| precision::measure(&e)) {
        Ok(p) => {
            let worst: serde_json::Map<String, Value> =
                OPERATIONS.iter().zip(p.worst_ulp).map(|(k, v)| (k.to_string(), json!(v))).collect();
            let ok = p.within_wgsl();
            (
                json!({ "state": if ok { "ready" } else { "inexact" }, "check": "computed five operations and compared the bits with this CPU" }),
                available(
                    json!({ "pairs": p.pairs, "worstUlp": worst, "keepsSubnormals": p.keeps_subnormals, "withinWgsl": ok }),
                ),
            )
        }
        Err(e) => (
            json!({ "state": "failed", "code": e.code(), "check": e.to_string() }),
            unavailable("the check did not run"),
        ),
    };
    json!({
        "name": info.name, "kind": kind_of(&info).name(), "class": Class::of(&info).name(), "reportedType": device::type_name(info.device_type), "backend": info.backend.to_str(),
        "vendorId": info.vendor, "deviceId": info.device,
        "driver": if info.driver.is_empty() { unavailable("the backend gives no driver name") } else { available(json!({ "name": info.driver, "version": info.driver_info })) },
        "features": { "f64": has(wgpu::Features::SHADER_F64), "f16": has(wgpu::Features::SHADER_F16), "timestamps": has(wgpu::Features::TIMESTAMP_QUERY), "subgroups": has(wgpu::Features::SUBGROUP) },
        "limits": {
            "workgroupSize": [limits.max_compute_workgroup_size_x, limits.max_compute_workgroup_size_y, limits.max_compute_workgroup_size_z],
            "invocationsPerWorkgroup": limits.max_compute_invocations_per_workgroup,
            "workgroupsPerDimension": limits.max_compute_workgroups_per_dimension,
            "workgroupStorageBytes": limits.max_compute_workgroup_storage_size,
            "storageBindingBytes": limits.max_storage_buffer_binding_size,
            "bufferBytes": limits.max_buffer_size,
        },
        "memoryBytes": unavailable("wgpu does not report device memory"),
        "budgetBytes": crate::engine::MAX_JOB_BYTES,
        "precision": precision,
        "status": status,
    })
}

/// Asks the NVIDIA tool, with the same query as the product's node agent. `program` is a parameter for the tests.
pub fn cuda(program: &str) -> Value {
    let child = Command::new(program)
        .args(["--query-gpu=name,driver_version,memory.total", "--format=csv,noheader,nounits"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
    let mut child = match child {
        Ok(c) => c,
        Err(e) => return unavailable(format!("nvidia-smi could not be started: {}", e.kind())),
    };
    let mut pipe = child.stdout.take().expect("piped");
    let reader = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = (&mut pipe).take(65_536).read_to_string(&mut s);
        s
    });
    let until = Instant::now() + Duration::from_secs(5);
    let ended = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < until => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    match ended {
        None => unavailable("nvidia-smi did not answer in 5 seconds"),
        Some(s) if !s.success() => unavailable(format!("nvidia-smi ended with {s}")),
        Some(_) => parse_cuda(&reader.join().unwrap_or_default()),
    }
}

fn parse_cuda(text: &str) -> Value {
    let rows: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if rows.is_empty() {
        return unavailable("nvidia-smi listed no GPUs");
    }
    let mut gpus = Vec::new();
    for row in rows {
        let cells: Vec<&str> = row.split(',').map(str::trim).collect();
        let [name, driver, mib] = cells[..] else {
            return unavailable("nvidia-smi gave a row that this version does not know");
        };
        if name.is_empty() || driver.is_empty() {
            return unavailable("nvidia-smi gave a row that this version does not know");
        }
        let memory = mib.parse::<u64>().ok().filter(|n| *n > 0).and_then(|n| n.checked_mul(1 << 20));
        gpus.push(json!({ "name": name, "driver": driver, "memoryBytes": memory.map(|v| available(json!(v))).unwrap_or_else(|| unavailable("not reported")) }));
    }
    available(json!({ "gpus": gpus, "computeUsed": false, "note": "listed by nvidia-smi; no CUDA kernel exists here" }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_the_rows_of_nvidia_smi_and_refuses_what_it_does_not_know() {
        let v = parse_cuda("NVIDIA T4, 550.1, 15360\nNVIDIA X, 550.1, [N/A]\n");
        assert_eq!(v["value"]["gpus"][0]["memoryBytes"]["value"], 15360u64 << 20);
        assert_eq!(v["value"]["gpus"][1]["memoryBytes"]["state"], "unavailable");
        for bad in ["", "\n", "only a name", ", 1, 2", "a, b, 3, 4"] {
            assert_eq!(parse_cuda(bad)["state"], "unavailable", "{bad:?}");
        }
    }
    #[test]
    fn a_missing_or_failing_tool_is_unavailable() {
        assert_eq!(cuda("/nonexistent/nvidia-smi")["state"], "unavailable");
        assert_eq!(cuda("false")["state"], "unavailable");
    }
}
