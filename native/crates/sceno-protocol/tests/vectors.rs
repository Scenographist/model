//! The shared cases of `contracts/native-compute/vectors.v1.json`.
#![allow(clippy::panic, clippy::unwrap_used, reason = "helpers of the tests")]

use sceno_protocol::json::{canonical, parse};
use sceno_protocol::{Error, Frame, FrameReader, FrameWriter, Json, Kind, MAX_PAYLOAD_BYTES, read_control};

fn get<'a>(value: &'a Json, key: &str) -> Option<&'a Json> {
    match value {
        Json::Object(fields) => fields.iter().find(|f| f.0 == key).map(|f| &f.1),
        _ => None,
    }
}
fn text<'a>(value: &'a Json, key: &str) -> Option<&'a str> {
    match get(value, key) {
        Some(Json::Text(s)) => Some(s),
        _ => None,
    }
}
fn list<'a>(value: &'a Json, key: &str) -> &'a [Json] {
    match get(value, key) {
        Some(Json::List(items)) => items,
        _ => panic!("{key} is no list"),
    }
}
fn base64(s: &str) -> Vec<u8> {
    let value = |c: u8| match c {
        b'A'..=b'Z' => c - b'A',
        b'a'..=b'z' => c - b'a' + 26,
        b'0'..=b'9' => c - b'0' + 52,
        b'+' => 62,
        _ => 63,
    };
    let (mut out, mut bits, mut n) = (Vec::new(), 0u32, 0);
    for c in s.bytes().filter(|c| *c != b'=') {
        bits = bits << 6 | u32::from(value(c));
        n += 6;
        if n >= 8 {
            n -= 8;
            out.push((bits >> n) as u8);
            bits &= (1 << n) - 1;
        }
    }
    out
}
fn kind(name: &str) -> Kind {
    match name {
        "request" => Kind::Request,
        "response" => Kind::Response,
        "cancel" => Kind::Cancel,
        "ready" => Kind::Ready,
        _ => panic!("{name}"),
    }
}
fn vectors() -> (Json, [u8; 32]) {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/native-compute/vectors.v1.json");
    let v = parse(&std::fs::read_to_string(path).unwrap()).unwrap();
    let hex = text(&v, "key").unwrap().to_owned();
    let key = std::array::from_fn(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).unwrap());
    (v, key)
}
fn read_all(bytes: &[u8], key: [u8; 32]) -> (Vec<Frame>, Option<Error>) {
    let (mut reader, mut frames) = (FrameReader::new(bytes, key, MAX_PAYLOAD_BYTES), Vec::new());
    loop {
        match reader.read() {
            Ok(Some(f)) => frames.push(f),
            Ok(None) => return (frames, None),
            Err(e) => return (frames, Some(e)),
        }
    }
}

#[test]
fn json_has_one_canonical_text_or_is_refused() {
    let (v, _) = vectors();
    for case in list(&v, "json") {
        let name = text(case, "name").unwrap();
        if let Some(data) = text(case, "base64") {
            assert_eq!(
                read_control(Kind::Cancel, &base64(data)).unwrap_err().code,
                text(case, "code").unwrap(),
                "{name}"
            );
        } else if let Some(code) = text(case, "code") {
            assert_eq!(parse(text(case, "text").unwrap()).map_err(|e| e.code), Err(code), "{name}");
        } else {
            let value = parse(text(case, "text").unwrap()).unwrap();
            assert_eq!(canonical(&value).unwrap(), text(case, "canonical").unwrap(), "{name}");
        }
    }
}

#[test]
fn control_documents() {
    let (v, _) = vectors();
    for case in list(&v, "control") {
        let mut document = text(case, "text").unwrap().to_owned();
        if let Some(Json::List(repeat)) = get(case, "repeat") {
            let [Json::Text(unit), Json::Number(times)] = &repeat[..] else { panic!() };
            document = document.replace("<long>", &unit.repeat(*times as usize));
        }
        let result = read_control(kind(text(case, "kind").unwrap()), document.as_bytes());
        assert_eq!(result.err().map(|e| e.code), text(case, "code"), "{}", text(case, "name").unwrap());
    }
}

#[test]
fn frames_are_read_and_written_again_byte_for_byte() {
    let (v, key) = vectors();
    for case in list(&v, "frames") {
        let (name, bytes) = (text(case, "name").unwrap(), base64(text(case, "base64").unwrap()));
        let (frames, error) = read_all(&bytes, key);
        let expected: Vec<Kind> = list(case, "frames").iter().map(|f| kind(text(f, "kind").unwrap())).collect();
        assert_eq!(frames.iter().map(|f| f.control.kind()).collect::<Vec<_>>(), expected, "{name}");
        assert_eq!(error.map(|e| e.code), text(case, "code"), "{name}");
        if text(case, "code").is_none() {
            let mut out = Vec::new();
            let mut writer = FrameWriter::new(&mut out, key);
            frames.iter().for_each(|f| writer.write(&f.control, &f.tensors).unwrap());
            assert!(out == bytes, "{name}");
        }
    }
}

#[test]
fn every_changed_bit_is_noticed() {
    let (v, key) = vectors();
    let case = list(&v, "frames").iter().find(|c| text(c, "name") == Some("a request with two buffers")).unwrap();
    let bytes = base64(text(case, "base64").unwrap());
    for bit in 0..bytes.len() * 8 {
        let mut changed = bytes.clone();
        changed[bit >> 3] ^= 1 << (bit & 7);
        assert!(read_all(&changed, key).1.is_some(), "bit {bit}");
    }
}
