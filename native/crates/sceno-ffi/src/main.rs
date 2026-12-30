use std::process::ExitCode;

/// Exit code 0: the caller closed the input. 2: arguments, which it does not take. 3: a frame that cannot be read.
fn main() -> ExitCode {
    if std::env::args_os().len() > 1 {
        eprintln!("sceno-native takes no arguments. It speaks the native channel; see docs/native/interface.md");
        return ExitCode::from(2);
    }
    sceno_protocol::serve_stdio(&sceno_ffi::worker())
}
