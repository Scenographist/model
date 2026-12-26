use std::io::{BufReader, BufWriter, stdin, stdout};

fn main() -> std::io::Result<()> {
    // The default message of a panic can quote source text. The state `failed` says enough.
    std::panic::set_hook(Box::new(|_| {}));
    sceno_index::protocol::Server::default()
        .serve(&mut BufReader::with_capacity(1 << 20, stdin().lock()), &mut BufWriter::new(stdout().lock()))
}
