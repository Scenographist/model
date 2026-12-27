//! Strict JSON in, and the one canonical text out. Equal to `parseStrictJson`
//! and `canonicalJson` of the control plane, including ECMAScript numbers and
//! keys sorted by UTF-16 unit.

use crate::{Error, Result};

/// Nested lists and objects that a document may have.
pub const MAX_DEPTH: usize = 32;
/// The largest whole number that a 64-bit float holds without a gap.
pub const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    List(Vec<Json>),
    /// In the order of the source. `canonical` sorts.
    Object(Vec<(String, Json)>),
}
impl Json {
    pub fn text(value: impl Into<String>) -> Json {
        Json::Text(value.into())
    }
    /// A whole number up to 2^53 - 1. A larger one is no value of this protocol.
    pub fn whole(value: u64) -> Result<Json> {
        match value {
            0..=9_007_199_254_740_991 => Ok(Json::Number(value as f64)),
            _ => Err(malformed("a number is too large to hold exactly")),
        }
    }
    pub fn object<const N: usize>(fields: [(&str, Json); N]) -> Json {
        Json::Object(fields.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
    }
}

fn malformed(why: &str) -> Error {
    Error::new("MALFORMED_JSON", why)
}

/// The text ECMAScript gives this number.
fn number(value: f64, out: &mut String) -> Result<()> {
    if !value.is_finite() {
        return Err(malformed("a number must be finite"));
    }
    if value == 0.0 {
        out.push('0');
        return Ok(());
    }
    // `{:e}` gives the shortest digits that read back, as ECMAScript does. Of
    // two texts of that length ECMAScript takes the closer one, and the even one
    // when both are as close. Formatting with a fixed length rounds that way.
    let size = value.abs();
    let shortest = format!("{size:e}");
    let decimals = shortest.split_once('e').map_or(0, |(m, _)| m.len().saturating_sub(2));
    let closest = format!("{size:.decimals$e}");
    let text = if closest.parse() == Ok(size) { closest } else { shortest };
    let (mantissa, exponent) = text.split_once('e').ok_or_else(|| malformed("a number has no text"))?;
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let exponent: i32 = exponent.parse().map_err(|_| malformed("a number has no text"))?;
    let count = i32::try_from(digits.len()).map_err(|_| malformed("a number has no text"))?;
    let point = exponent + 1;
    let zeros = |n: i32| "0".repeat(n.max(0) as usize);
    if value < 0.0 {
        out.push('-');
    }
    if count <= point && point <= 21 {
        out.push_str(&digits);
        out.push_str(&zeros(point - count));
    } else if 0 < point && point <= 21 {
        let (whole, rest) = digits.split_at(point as usize);
        out.push_str(&format!("{whole}.{rest}"));
    } else if -6 < point && point <= 0 {
        out.push_str(&format!("0.{}{digits}", zeros(-point)));
    } else {
        let (first, rest) = digits.split_at(1);
        out.push_str(first);
        if !rest.is_empty() {
            out.push('.');
            out.push_str(rest);
        }
        out.push_str(&format!("e{}{}", if point > 0 { '+' } else { '-' }, (point - 1).abs()));
    }
    Ok(())
}

fn string(value: &str, out: &mut String) {
    out.push('"');
    for c in value.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

fn write(value: &Json, out: &mut String) -> Result<()> {
    match value {
        Json::Null => out.push_str("null"),
        Json::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Json::Number(n) => number(*n, out)?,
        Json::Text(s) => string(s, out),
        Json::List(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write(item, out)?;
            }
            out.push(']');
        }
        Json::Object(fields) => {
            let mut sorted: Vec<&(String, Json)> = fields.iter().collect();
            sorted.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
            out.push('{');
            for (i, (key, item)) in sorted.into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                string(key, out);
                out.push(':');
                write(item, out)?;
            }
            out.push('}');
        }
    }
    Ok(())
}

/// JSON with sorted keys, no spaces and ECMAScript numbers.
pub fn canonical(value: &Json) -> Result<String> {
    let mut out = String::new();
    write(value, &mut out)?;
    Ok(out)
}

/// Refuses repeated keys, large numbers, deep nesting and half surrogate pairs.
pub fn parse(text: &str) -> Result<Json> {
    let mut p = Parser { text, at: 0 };
    let value = p.value(0)?;
    p.space();
    if p.at != text.len() {
        return Err(malformed("text follows the document"));
    }
    Ok(value)
}

struct Parser<'a> {
    text: &'a str,
    at: usize,
}
impl Parser<'_> {
    fn peek(&self) -> Option<u8> {
        self.text.as_bytes().get(self.at).copied()
    }
    fn space(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }
    fn take(&mut self, byte: u8) -> bool {
        let found = self.peek() == Some(byte);
        self.at += usize::from(found);
        found
    }
    fn word(&mut self, word: &str, value: Json) -> Result<Json> {
        if !self.text.as_bytes()[self.at..].starts_with(word.as_bytes()) {
            return Err(malformed("not valid JSON"));
        }
        self.at += word.len();
        Ok(value)
    }
    fn value(&mut self, depth: usize) -> Result<Json> {
        self.space();
        match self.peek() {
            Some(b'{' | b'[') if depth == MAX_DEPTH => Err(malformed("nested too deep")),
            Some(b'{') => self.object(depth + 1),
            Some(b'[') => self.list(depth + 1),
            Some(b'"') => Ok(Json::Text(self.string()?)),
            Some(b't') => self.word("true", Json::Bool(true)),
            Some(b'f') => self.word("false", Json::Bool(false)),
            Some(b'n') => self.word("null", Json::Null),
            Some(b'-' | b'0'..=b'9') => self.number(),
            _ => Err(malformed("not valid JSON")),
        }
    }
    fn list(&mut self, depth: usize) -> Result<Json> {
        self.at += 1;
        let mut items = Vec::new();
        self.space();
        if self.take(b']') {
            return Ok(Json::List(items));
        }
        loop {
            items.push(self.value(depth)?);
            self.space();
            if self.take(b']') {
                return Ok(Json::List(items));
            }
            if !self.take(b',') {
                return Err(malformed("not valid JSON"));
            }
        }
    }
    fn object(&mut self, depth: usize) -> Result<Json> {
        self.at += 1;
        let mut fields: Vec<(String, Json)> = Vec::new();
        let mut keys = std::collections::HashSet::new();
        self.space();
        if self.take(b'}') {
            return Ok(Json::Object(fields));
        }
        loop {
            self.space();
            if self.peek() != Some(b'"') {
                return Err(malformed("not valid JSON"));
            }
            let key = self.string()?;
            if !keys.insert(key.clone()) {
                return Err(malformed("an object repeats a key"));
            }
            self.space();
            if !self.take(b':') {
                return Err(malformed("not valid JSON"));
            }
            fields.push((key, self.value(depth)?));
            self.space();
            if self.take(b'}') {
                return Ok(Json::Object(fields));
            }
            if !self.take(b',') {
                return Err(malformed("not valid JSON"));
            }
        }
    }
    fn digits(&mut self) -> Result<()> {
        let start = self.at;
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.at += 1;
        }
        if self.at == start { Err(malformed("not valid JSON")) } else { Ok(()) }
    }
    fn number(&mut self) -> Result<Json> {
        let start = self.at;
        self.take(b'-');
        if !self.take(b'0') {
            self.digits()?;
        }
        if self.take(b'.') {
            self.digits()?;
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.at += 1;
            if !self.take(b'+') {
                self.take(b'-');
            }
            self.digits()?;
        }
        let value: f64 = self.text[start..self.at].parse().map_err(|_| malformed("not valid JSON"))?;
        if value.abs() > MAX_SAFE_INTEGER {
            return Err(malformed("a number is too large to hold exactly"));
        }
        Ok(Json::Number(value))
    }
    fn hex4(&mut self) -> Result<u32> {
        let digits = self.text.as_bytes().get(self.at..self.at + 4).ok_or_else(|| malformed("not valid JSON"))?;
        let mut value = 0;
        for d in digits {
            value = value << 4 | char::from(*d).to_digit(16).ok_or_else(|| malformed("not valid JSON"))?;
        }
        self.at += 4;
        Ok(value)
    }
    fn string(&mut self) -> Result<String> {
        self.at += 1;
        let mut out = String::new();
        loop {
            let start = self.at;
            while !matches!(self.peek(), None | Some(b'"' | b'\\' | 0..=0x1f)) {
                self.at += 1;
            }
            out.push_str(&self.text[start..self.at]);
            if self.take(b'"') {
                return Ok(out);
            }
            if !self.take(b'\\') {
                return Err(malformed("not valid JSON"));
            }
            let escape = self.peek();
            self.at += 1;
            out.push(match escape {
                Some(c @ (b'"' | b'\\' | b'/')) => char::from(c),
                Some(b'b') => '\u{8}',
                Some(b'f') => '\u{c}',
                Some(b'n') => '\n',
                Some(b'r') => '\r',
                Some(b't') => '\t',
                Some(b'u') => {
                    let mut code = self.hex4()?;
                    if (0xd800..0xdc00).contains(&code) && self.take(b'\\') {
                        if !self.take(b'u') {
                            return Err(malformed("a text holds half of a surrogate pair"));
                        }
                        let low = self.hex4()?;
                        if !(0xdc00..0xe000).contains(&low) {
                            return Err(malformed("a text holds half of a surrogate pair"));
                        }
                        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
                    }
                    char::from_u32(code).ok_or_else(|| malformed("a text holds half of a surrogate pair"))?
                }
                _ => return Err(malformed("not valid JSON")),
            });
        }
    }
}
