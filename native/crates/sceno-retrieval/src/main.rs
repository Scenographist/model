use std::io::{BufReader, BufWriter, stdin, stdout};

fn main() -> std::io::Result<()> {
    // The default message of a panic can quote text of a document.
    std::panic::set_hook(Box::new(|_| {}));
    sceno_retrieval::protocol::Server::default()
        .serve(&mut BufReader::with_capacity(1 << 20, stdin().lock()), &mut BufWriter::new(stdout().lock()))
}
