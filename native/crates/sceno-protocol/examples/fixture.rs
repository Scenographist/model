//! A compute process for the tests, the twin of `tests/native/fixtures/worker.py`.
//! Its capabilities misbehave on request. `tests/native/worker.test.ts` runs it
//! when `SCENO_NATIVE_FIXTURE` names the program.
#![allow(clippy::panic, clippy::print_stderr, reason = "the point of this program is to go wrong")]

use sceno_protocol::{Answer, Dtype, EvidenceKind, Failure, Job, Tensor, Worker, serve_stdio};
use std::io::Write;
use std::process::ExitCode;
use std::time::Duration;

type Outcome = Result<Answer, Failure>;

fn echo(job: Job<'_>) -> Outcome {
    Ok(Answer { text: job.request.input_text.clone(), tensors: job.tensors })
}

fn wait(job: Job<'_>) -> Outcome {
    loop {
        job.check()?;
        std::thread::sleep(Duration::from_millis(1));
    }
}

fn trouble(job: Job<'_>) -> Outcome {
    let most = job.request.budget.max_output_bytes;
    let bytes = |dtype, shape, data| {
        Ok(Answer { text: "{}".to_owned(), tensors: vec![Tensor { name: "x".to_owned(), dtype, shape, data }] })
    };
    let text = job.request.input_text.as_str();
    let kind = text.trim_start_matches("{\"kind\":\"").trim_end_matches("\"}");
    match kind {
        "deaf" => std::thread::sleep(Duration::from_secs(60)),
        "crash" => std::process::exit(9),
        "error" => panic!("a secret path"),
        "refuse" => return Err(Failure::refused("INPUT_REFUSED", "not this")),
        "rubbish" => {
            let mut out = std::io::stdout();
            let _ = out.write_all(&[b'x'; 64]).and_then(|()| out.flush());
            std::thread::sleep(Duration::from_secs(60));
        }
        "print" => eprintln!("a stray line"),
        "large" => return bytes(Dtype::U8, vec![most], vec![0; most as usize]),
        "long" => return Ok(Answer { text: "x".repeat(1_000_001), tensors: Vec::new() }),
        "misshapen" => return bytes(Dtype::F64, vec![2], vec![1]),
        "environment" => {
            let mut names: Vec<String> = std::env::vars().map(|v| v.0).collect();
            names.sort();
            let names = names.into_iter().map(|n| format!("\"{n}\"")).collect::<Vec<_>>().join(",");
            return Ok(Answer { text: format!("{{\"names\":[{names}]}}"), tensors: Vec::new() });
        }
        _ => {}
    }
    Ok(Answer { text: "{}".to_owned(), tensors: Vec::new() })
}

fn main() -> ExitCode {
    let mut worker = Worker::cpu("fixture", "1", "test").with("test.echo", 1, echo).with("test.wait", 1, wait).with(
        "test.trouble",
        1,
        trouble,
    );
    worker.evidence =
        if std::env::args().nth(1).as_deref() == Some("model") { EvidenceKind::Model } else { EvidenceKind::Fixture };
    serve_stdio(&worker)
}
