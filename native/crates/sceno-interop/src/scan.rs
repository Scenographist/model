//! One walk over JSON text before anything is built from it.

use sceno_types::{Code, Error, Limits, Result, Work};
use std::collections::BTreeSet;

/// A record of glTF takes up to about 500 bytes in memory and two in the file.
pub const MAX_RECORDS: usize = 500_000;
pub const MAX_VALUES: usize = 4_000_000;

/// Keys whose numbers may be large and are no counts.
const FRACTIONS: [&[u8]; 11] =
    [b"zfar", b"znear", b"intensity", b"range", b"min", b"max", b"matrix", b"translation", b"scale", b"xmag", b"ymag"];
const RECORDS: [&[u8]; 13] = [
    b"asset",
    b"target",
    b"attributes",
    b"pbrMetallicRoughness",
    b"baseColorTexture",
    b"metallicRoughnessTexture",
    b"normalTexture",
    b"occlusionTexture",
    b"emissiveTexture",
    b"perspective",
    b"orthographic",
    b"sparse",
    b"spot",
];

/// Counts records and values, so that a small file cannot become huge in memory.
///
/// Refuses whole numbers of 2^32 and more outside `extras`, except where glTF wants a number with a fraction. It has no
/// use for them in a file this small, and `gltf-json` 1.4.1 cuts them to 32 bits: a reference to 4294967296 would
/// become one to 0. Also refuses lists where glTF has records, because `serde` would take them.
///
/// Gives the names of all extensions that are used anywhere.
pub fn scan<'a>(json: &'a [u8], work: &mut Work) -> Result<BTreeSet<&'a [u8]>> {
    work.take(json.len() as u64 / 8)?;
    let (mut records, mut values, mut depth, mut i) = (0usize, 1usize, 0usize, 0usize);
    // The depth at which `extras` was met, while in it.
    let mut extras: Option<usize> = None;
    let mut key: &[u8] = b"";
    let mut names = BTreeSet::new();
    // What is open: a list, a record, or the record of `extensions`.
    let mut open: Vec<u8> = vec![];
    while let Some(&b) = json.get(i) {
        match b {
            b'"' => {
                let start = i + 1;
                i = start;
                while let Some(&c) = json.get(i).filter(|c| **c != b'"') {
                    i += if c == b'\\' { 2 } else { 1 };
                }
                key = json.get(start..i).unwrap_or_default();
            }
            b':' if extras.is_none() && key == b"extras" => extras = Some(depth),
            b':' if extras.is_none() && open.last() == Some(&b'e') => {
                names.insert(key);
            }
            b'{' | b'[' => {
                depth += 1;
                let up = open.last().copied();
                let named = up.is_some_and(|c| c != b'[');
                if b == b'[' && extras.is_none() && (up == Some(b'[') || named && RECORDS.contains(&key)) {
                    return Err(Error::malformed(format!("a list at byte {i} of the JSON, where glTF has a record")));
                }
                open.push(if b == b'{' && named && key == b"extensions" { b'e' } else { b });
                records += 1;
            }
            b'}' | b']' => {
                depth = depth.saturating_sub(1);
                open.pop();
                if extras.is_some_and(|d| depth < d) {
                    extras = None;
                }
            }
            b',' => {
                values += 1;
                if extras == Some(depth) {
                    extras = None;
                }
            }
            b'0'..=b'9' => {
                let start = i;
                while json.get(i).is_some_and(|c| c.is_ascii_digit() || b"+-.eE".contains(c)) {
                    i += 1;
                }
                let text = &json[start..i];
                let whole = text.iter().all(u8::is_ascii_digit);
                let large = || str::from_utf8(text).ok().and_then(|t| t.parse::<u32>().ok()).is_none();
                if whole && extras.is_none() && !FRACTIONS.contains(&key) && large() {
                    return Err(Error::malformed(format!(
                        "a whole number at byte {start} of the JSON has over 32 bits"
                    )));
                }
                continue;
            }
            _ => {}
        }
        i += 1;
    }
    let over = |what: &str, n, most| {
        Limits::check(what, n, most).map_err(|e| Error::new(Code::LimitExceeded, format!("JSON: {}", e.detail)))
    };
    over("records and lists", records, MAX_RECORDS)?;
    over("values", values, MAX_VALUES)?;
    Ok(names)
}
