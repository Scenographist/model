//! Runs on a real driver, here a software one. `cargo test --features device-tests`.
use sceno_gpu::engine::{MAX_JOB_BYTES, adapters};
use sceno_gpu::{Batch, Cancel, Class, Engine, Job, Kind, Refusal, Want};
use std::os::unix::process::ExitStatusExt;
use std::process::Command;
use std::time::Duration;

const DOUBLE: &str = "@group(0) @binding(0) var<uniform> batch: vec4<u32>;
@group(0) @binding(1) var<storage, read> a: array<u32>;
@group(0) @binding(2) var<storage, read_write> b: array<u32>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3<u32>) { let i = batch.x + id.x; b[i] = a[i] * 2u; }
@compute @workgroup_size(1) fn spin(@builtin(global_invocation_id) id: vec3<u32>) {
  var x = a[0]; for (var k = 0u; k < 2000000000u; k++) { x = x * 1664525u + 1013904223u; if (x == 7u) { b[0] += 1u; } } b[id.x] = x; }";

fn engine() -> Engine {
    Engine::open(Want::Software).expect("these tests need a software Vulkan device, such as Mesa llvmpipe")
}
fn bytes(words: &[u32]) -> Vec<u8> {
    words.iter().flat_map(|w| w.to_le_bytes()).collect()
}
fn at(first: u32, count: u32) -> Batch {
    Batch { uniform: [first, 0, 0, 0], groups: [count, 1, 1] }
}
fn job<'a>(inputs: &'a [&'a [u8]], batches: &'a [Batch]) -> Job<'a> {
    Job { shader: DOUBLE, entry: "main", inputs, output_bytes: 12, batches, deadline: Duration::from_secs(20) }
}
fn code(r: Result<(Vec<u8>, sceno_gpu::Timing), Refusal>) -> &'static str {
    r.expect_err("must be refused").code()
}

#[test]
fn runs_batches_and_returns_the_whole_output() {
    let input = bytes(&[1, 2, 3]);
    let (out, time) = engine().run(&job(&[&input], &[at(0, 1), at(1, 2)]), &Cancel::default()).unwrap();
    assert_eq!(out, bytes(&[2, 4, 6]));
    assert!(time.total >= time.upload + time.dispatch + time.compute + time.readback);
}

#[test]
fn hardware_is_refused_when_there_is_none_and_nothing_takes_its_place() {
    if adapters().iter().any(|a| sceno_gpu::engine::kind_of(&a.get_info()) == Kind::ReportedHardware) {
        return;
    }
    for want in [Want::Hardware, Want::Nvidia, Want::Apple] {
        let refused = Engine::open(want).err().expect("no fallback");
        assert_eq!(refused.code(), "WRONG_DEVICE_KIND");
        assert!(refused.to_string().contains("(software-vulkan)"), "{refused}");
    }
    assert_eq!(engine().class, Class::SoftwareVulkan);
    assert_eq!(Engine::choose(vec![], Want::Software).err().unwrap().code(), "NO_ADAPTER");
}

#[test]
fn sizes_and_limits_are_checked_before_anything_reaches_the_device() {
    let e = engine();
    let (input, odd) = (bytes(&[1, 2, 3]), vec![0u8; 5]);
    let one = [at(0, 1)];
    let run = |j: Job| code(e.run(&j, &Cancel::default()));
    assert_eq!(run(job(&[&odd], &one)), "BAD_INPUT");
    assert_eq!(run(job(&[&[]], &one)), "BAD_INPUT");
    assert_eq!(run(Job { output_bytes: 0, ..job(&[&input], &one) }), "BAD_INPUT");
    assert_eq!(run(Job { output_bytes: 6, ..job(&[&input], &one) }), "BAD_INPUT");
    assert_eq!(run(Job { output_bytes: MAX_JOB_BYTES + 4, ..job(&[&input], &one) }), "OVER_LIMIT");
    assert_eq!(run(Job { output_bytes: u64::MAX - 3, ..job(&[&input], &one) }), "OVER_LIMIT");
    // 960 MiB, and 1,080 with the output held a second time to read it.
    let large = vec![0u8; 120 << 20];
    assert_eq!(run(Job { output_bytes: 120 << 20, ..job(&[large.as_slice(); 7], &one) }), "OVER_LIMIT");
    assert_eq!(run(job(&[large.as_slice(); 5], &one)), "OVER_LIMIT", "600 MiB, held twice");
    assert_eq!(run(Job { deadline: std::time::Duration::MAX, ..job(&[&input], &one) }), "BAD_INPUT");
    assert_eq!(run(job(&[&input], &[])), "BAD_INPUT");
    assert_eq!(run(job(&[&input], &[at(0, 0)])), "BAD_INPUT");
    assert_eq!(run(job(&[&input], &[at(0, e.limits.max_compute_workgroups_per_dimension + 1)])), "OVER_LIMIT");
    let many: Vec<&[u8]> = vec![&input; e.limits.max_storage_buffers_per_shader_stage as usize];
    assert_eq!(run(job(&many, &one)), "OVER_LIMIT");
    // The device still works after all of these.
    assert!(e.run(&job(&[&input], &[at(0, 3)]), &Cancel::default()).is_ok());
}

#[test]
fn a_shader_that_does_not_fit_is_refused_and_the_device_survives() {
    let e = engine();
    let input = bytes(&[1, 2, 3]);
    let one = [at(0, 1)];
    let too_wide = DOUBLE.replace("workgroup_size(1) fn main", "workgroup_size(100000) fn main");
    for (shader, entry) in [
        ("not wgsl", "main"),
        (DOUBLE, "absent"),
        (too_wide.as_str(), "main"),
        (&DOUBLE.replace("binding(2)", "binding(7)"), "main"),
    ] {
        assert_eq!(
            code(e.run(&Job { shader, entry, ..job(&[&input], &one) }, &Cancel::default())),
            "INVALID_SHADER",
            "{entry}"
        );
    }
    assert!(e.run(&job(&[&input], &one), &Cancel::default()).is_ok());
}

#[test]
fn cancelling_leaves_no_output() {
    let (input, cancel) = (bytes(&[1, 2, 3]), Cancel::default());
    cancel.cancel();
    assert_eq!(code(engine().run(&job(&[&input], &[at(0, 3)]), &cancel)), "CANCELLED");

    let cancel = Cancel::default();
    let batches = vec![at(0, 3); 200_000];
    let other = cancel.clone();
    let stop = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        other.cancel();
    });
    assert_eq!(code(engine().run(&job(&[&input], &batches), &cancel)), "CANCELLED");
    stop.join().unwrap();
}

#[test]
fn a_lost_device_gives_no_result_and_stays_lost() {
    let e = engine();
    let input = bytes(&[1, 2, 3]);
    e.destroy();
    for _ in 0..2 {
        assert_eq!(code(e.run(&job(&[&input], &[at(0, 3)]), &Cancel::default())), "DEVICE_LOST");
    }
}

#[test]
fn work_that_takes_too_long_is_given_up_with_the_device() {
    // In a process of its own: a software device cannot be interrupted.
    if std::env::var_os("SCENO_GPU_SPIN").is_some() {
        let e = engine();
        let input = bytes(&[1, 2, 3]);
        let first = code(e.run(
            &Job { entry: "spin", deadline: Duration::from_millis(300), ..job(&[&input], &[at(0, 3)]) },
            &Cancel::default(),
        ));
        let second = code(e.run(&job(&[&input], &[at(0, 3)]), &Cancel::default()));
        println!("spin: {first} {second}");
        use std::io::Write;
        std::io::stdout().flush().unwrap();
        std::process::abort();
    }
    let out = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "work_that_takes_too_long_is_given_up_with_the_device", "--nocapture"])
        .env("SCENO_GPU_SPIN", "1")
        .output()
        .unwrap();
    assert!(String::from_utf8_lossy(&out.stdout).contains("spin: TIMED_OUT DEVICE_LOST"), "{out:?}");
}

#[test]
fn when_memory_runs_out_there_is_no_result() {
    // In a process of its own, whose address space is limited once the device is open.
    if std::env::var_os("SCENO_GPU_MEMORY").is_some() {
        let e = engine();
        let input = vec![0u8; 100 << 20];
        let (inputs, batches) = ([input.as_slice()], [at(0, 3)]);
        let job = Job { output_bytes: 100 << 20, ..job(&inputs, &batches) };
        let whole = e.run(&job, &Cancel::default()).is_ok();
        let status = std::fs::read_to_string("/proc/self/statm").unwrap();
        let used = status.split(' ').next().unwrap().parse::<u64>().unwrap() * 4096;
        let limit = |bytes: u64| {
            assert!(
                Command::new("prlimit")
                    .args([format!("--pid={}", std::process::id()), format!("--as={bytes}:unlimited")])
                    .status()
                    .unwrap()
                    .success()
            )
        };
        limit(used + (150 << 20));
        let short = e.run(&job, &Cancel::default()).map(|_| ()).map_err(|e| e.code());
        println!("memory: {whole} {short:?}");
        use std::io::Write;
        std::io::stdout().flush().unwrap();
        std::process::abort();
    }
    let out = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "when_memory_runs_out_there_is_no_result", "--nocapture"])
        .env("SCENO_GPU_MEMORY", "1")
        .output()
        .unwrap();
    // Either a refusal, or a driver that ends the process, as llvmpipe does. A worker therefore has a process of its own.
    let said = String::from_utf8_lossy(&out.stdout);
    let refused = ["OUT_OF_MEMORY", "DEVICE_LOST", "DEVICE_ERROR"]
        .iter()
        .any(|c| said.contains(&format!("memory: true Err(\"{c}\")")));
    let ended = !said.contains("memory:") && out.status.signal() == Some(11);
    assert!(refused || ended, "{out:?}");
}

fn probe(vars: &[(&str, &str)]) -> serde_json::Value {
    let mut c = Command::new(env!("CARGO_BIN_EXE_sceno-gpu"));
    c.arg("probe");
    for (k, v) in vars {
        c.env(k, v);
    }
    let out = c.output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    serde_json::from_slice(&out.stdout).unwrap()
}

#[test]
fn the_probe_says_what_ran_and_what_could_not_be_read() {
    let v = probe(&[]);
    assert_eq!(v["schema"], "sceno.model.gpu-capabilities/v1");
    let found = v["adapters"]["value"].as_array().unwrap();
    let hardware = found.iter().filter(|a| a["kind"] == "reported-hardware").count();
    assert_eq!(v["reportedHardware"], hardware);
    for a in found {
        if a["reportedType"] == "cpu" {
            assert_eq!(a["kind"], "software");
        }
        assert_eq!(a["memoryBytes"]["state"], "unavailable");
        assert!(a["memoryBytes"]["reason"].is_string());
    }
    let ready = found.iter().find(|a| a["status"]["state"] == "ready").expect("one adapter computes");
    assert!(ready["precision"]["value"]["withinWgsl"].as_bool().unwrap());
}

#[test]
fn without_a_driver_the_probe_reports_no_adapter() {
    let v = probe(&[
        ("VK_DRIVER_FILES", "/nonexistent.json"),
        ("VK_ICD_FILENAMES", "/nonexistent.json"),
        ("PATH", "/nonexistent"),
    ]);
    assert_eq!(v["adapters"]["state"], "unavailable");
    assert_eq!(v["cuda"]["state"], "unavailable");
    assert_eq!(v["reportedHardware"], 0);
    assert_eq!(v["cpu"]["threads"]["state"], "available");
}
