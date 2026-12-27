use sha2::{Digest, Sha256};

pub fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    parts.iter().for_each(|p| h.update(p));
    h.finalize().into()
}
pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
/// RFC 2104 with a key of one block or less, which is all this protocol has.
pub fn hmac_sha256(key: &[u8; 32], parts: &[&[u8]]) -> [u8; 32] {
    let (mut inner, mut outer) = ([0x36u8; 64], [0x5cu8; 64]);
    for (i, k) in key.iter().enumerate() {
        inner[i] ^= k;
        outer[i] ^= k;
    }
    let mut h = Sha256::new();
    h.update(inner);
    parts.iter().for_each(|p| h.update(p));
    let digest: [u8; 32] = h.finalize().into();
    sha256(&[&outer, &digest])
}
/// Takes the same time wherever the first difference is.
pub(crate) fn same(a: &[u8; 32], b: &[u8]) -> bool {
    a.len() == b.len() && std::hint::black_box(a.iter().zip(b).fold(0u8, |d, (x, y)| d | (x ^ y))) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_equals_openssl() {
        // printf 'what do ya want for nothing?' | openssl dgst -sha256 -mac HMAC -macopt hexkey:000102...1f
        let key: [u8; 32] = std::array::from_fn(|i| i as u8);
        let mac = hmac_sha256(&key, &[b"what do ya want ", b"for nothing?"]);
        assert_eq!(hex(&mac), "099805f4ac310786968565c098db515cc50862b420ae31e20238312344bed36a");
        assert!(same(&mac, &mac));
        let mut other = mac;
        other[31] ^= 1;
        assert!(!same(&mac, &other) && !same(&mac, &mac[..31]));
    }
}
