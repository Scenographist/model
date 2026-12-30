//! Accept one bounded training-grant verification frame on stdin. No signing or authority changes.
use ed25519_dalek::{Signature, VerifyingKey};
use std::io::{self, Read};
use std::process::ExitCode;

const MAGIC: &[u8; 8] = b"SCNGRNT1";
const SPKI_PREFIX: &[u8; 12] = b"\x30\x2a\x30\x05\x06\x03\x2b\x65\x70\x03\x21\x00";
const DOMAIN: &[u8] = b"sceno.model.training-grant/v1\n";
const SHADOW_DOMAIN: &[u8] = b"sceno.model.ranker-shadow-grant/v1\n";
const HEADER: usize = 8 + 44 + 64 + 4;
const MAX_MESSAGE: usize = 2 * 1024 * 1024;

fn verify_bytes(key: &[u8; 32], sig: &[u8; 64], message: &[u8]) -> bool {
    VerifyingKey::from_bytes(key).is_ok_and(|public| public.verify_strict(message, &Signature::from_bytes(sig)).is_ok())
}

fn verify_frame(frame: &[u8]) -> bool {
    if frame.len() < HEADER || frame.len() > HEADER + MAX_MESSAGE {
        return false;
    }
    let (header, message) = frame.split_at(HEADER);
    if !header.starts_with(MAGIC) || &header[8..20] != SPKI_PREFIX {
        return false;
    }
    if !message.starts_with(DOMAIN) && !message.starts_with(SHADOW_DOMAIN) {
        return false;
    }
    let Ok(key) = <&[u8; 32]>::try_from(&header[20..52]) else {
        return false;
    };
    let Ok(signature) = <&[u8; 64]>::try_from(&header[52..116]) else {
        return false;
    };
    let Ok(length) = <[u8; 4]>::try_from(&header[116..120]) else {
        return false;
    };
    if u32::from_be_bytes(length) as usize != message.len() {
        return false;
    }
    verify_bytes(key, signature, message)
}

fn main() -> ExitCode {
    if std::env::args_os().count() != 1 {
        return ExitCode::FAILURE;
    }
    let mut buffer = Vec::new();
    if io::stdin().take((HEADER + MAX_MESSAGE + 1) as u64).read_to_end(&mut buffer).is_err() || !verify_frame(&buffer) {
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex<const N: usize>(text: &str) -> Option<[u8; N]> {
        if text.len() != 2 * N {
            return None;
        }
        let mut bytes = [0; N];
        for (i, b) in bytes.iter_mut().enumerate() {
            *b = u8::from_str_radix(text.get(i * 2..i * 2 + 2)?, 16).ok()?;
        }
        Some(bytes)
    }

    #[test]
    fn rfc8032_vector_one_and_tampering() -> Result<(), &'static str> {
        let key =
            hex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a").ok_or("public key fixture")?;
        let sig = hex(concat!(
            "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155",
            "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"
        ))
        .ok_or("signature fixture")?;
        assert!(verify_bytes(&key, &sig, b""));
        assert!(!verify_bytes(&key, &sig, b"tampered"));
        assert!(!verify_bytes(&[0; 32], &sig, b""));
        let mut changed = sig;
        changed[0] ^= 1;
        assert!(!verify_bytes(&key, &changed, b""));
        Ok(())
    }

    #[test]
    fn malformed_frames_refuse() {
        assert!(!verify_frame(&[]));
        assert!(!verify_frame(&[0; HEADER]));
        assert!(!verify_frame(&vec![0; HEADER + MAX_MESSAGE + 1]));
    }
}
