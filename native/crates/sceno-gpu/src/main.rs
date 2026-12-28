//! `sceno-gpu probe` prints what this machine has.
//! `sceno-gpu kernels <shader.wgsl> [hardware]` answers the product's kernel conformance protocol: dispatches as JSON
//! on standard input, raw output words on standard output. The shader is the product's own file, not a copy.
use sceno_gpu::{Batch, Cancel, Engine, Job, Refusal, Want, device, probe};
use serde_json::{Value, json};
use std::io::Read;
use std::process::ExitCode;
use std::time::Duration;

fn kernels(path: &str, want: Want) -> Result<Value, Refusal> {
    let bad = |what: &str| Refusal::BadInput(what.into());
    // The product's shader numbers its three buffers from 0. Here binding 0 is the uniform.
    let source = std::fs::read_to_string(path).map_err(|e| Refusal::BadInput(format!("{path}: {e}")))?;
    let shader = ["@binding(2)", "@binding(1)", "@binding(0)"]
        .iter()
        .enumerate()
        .fold(source, |s, (i, from)| s.replace(from, &format!("@binding({})", 3 - i)));
    let mut text = String::new();
    std::io::stdin().take(1 << 28).read_to_string(&mut text).map_err(|e| Refusal::BadInput(e.to_string()))?;
    let list: Value = serde_json::from_str(&text).map_err(|e| Refusal::BadInput(e.to_string()))?;
    let engine = Engine::open(want)?;
    let words = |v: &Value| -> Result<Vec<u8>, Refusal> {
        let list = v.as_array().ok_or_else(|| bad("params and input are lists of words"))?;
        list.iter()
            .map(|n| {
                n.as_u64().and_then(|n| u32::try_from(n).ok()).ok_or_else(|| bad("a word is an unsigned 32-bit number"))
            })
            .collect::<Result<Vec<u32>, _>>()
            .map(|w| w.iter().flat_map(|n| n.to_le_bytes()).collect())
    };
    let mut outputs = Vec::new();
    for d in list.as_array().ok_or_else(|| bad("a list of dispatches is needed"))? {
        let uint = |k: &str| {
            d[k].as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .ok_or_else(|| Refusal::BadInput(format!("{k} is an unsigned 32-bit number")))
        };
        let (records, wide) = (uint("records")?, uint("outputWords")?);
        let entry = d["kernel"].as_str().ok_or_else(|| bad("kernel is a name"))?.replace('-', "_");
        let (params, input) = (words(&d["params"])?, words(&d["input"])?);
        let (out, _) = engine.run(
            &Job {
                shader: &shader,
                entry: &entry,
                inputs: &[&params, &input],
                output_bytes: u64::from(records) * u64::from(wide) * 4,
                batches: &[Batch { uniform: [0; 4], groups: [records, 1, 1] }],
                deadline: Duration::from_secs(60),
            },
            &Cancel::default(),
        )?;
        outputs.push(out.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect::<Vec<_>>());
    }
    let (i, l) = (&engine.info, &engine.limits);
    Ok(
        json!({ "outputs": outputs, "device": { "name": i.name, "type": device::type_name(i.device_type), "driver": i.driver, "driverInfo": i.driver_info, "vendorId": i.vendor, "deviceId": i.device,
        "limits": { "maxInvocationsPerWorkgroup": l.max_compute_invocations_per_workgroup, "maxWorkgroupsPerDispatch": l.max_compute_workgroups_per_dimension, "maxStorageBindingBytes": l.max_storage_buffer_binding_size } } }),
    )
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let words: Vec<&str> = args.iter().map(String::as_str).collect();
    let result = match words[..] {
        ["probe"] => Ok(probe::probe()),
        ["kernels", shader] => kernels(shader, Want::Software),
        ["kernels", shader, "hardware"] => kernels(shader, Want::Hardware),
        _ => {
            eprintln!("usage: sceno-gpu probe | sceno-gpu kernels <shader.wgsl> [hardware]");
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(v) => {
            println!("{v}");
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("refused {e}");
            ExitCode::from(3)
        }
    }
}
