use sceno_types::Limits;
use std::io::{BufReader, BufWriter, stdin, stdout};
use std::process::ExitCode;

/// Exit code 0: every request was answered. 2: a frame could not be read. 1: the caller closed the output.
fn main() -> ExitCode {
    if std::env::args_os().len() > 1 {
        eprintln!("sceno-native takes no arguments. It reads frames from standard input; see docs/native/interface.md");
        return ExitCode::from(2);
    }
    match sceno_ffi::serve(&mut BufReader::new(stdin().lock()), &mut BufWriter::new(stdout().lock()), &Limits::MAX) {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(2),
        Err(_) => ExitCode::from(1),
    }
}
