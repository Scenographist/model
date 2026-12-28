//! SQL that stands in the strings of another language. The language's own parser says where the
//! pieces of a string are; what is computed between them is a hole. SQLite's grammar reads the rest.
use sqlite3_parser::ast::Stmt;

use super::Builder;
use super::sql::{skip, statements, unquote};
use super::tables::{Tables, places};
use crate::MAX_FILE_BYTES;

/// One string: byte ranges in the file, and `None` where the program puts something in.
pub(super) struct Text {
    pub parts: Vec<Option<(usize, usize)>>,
    /// Whether a backslash escapes.
    pub escapes: bool,
}

/// Stands for a hole while the text is read. A name that holds it is not known.
const HOLE: &str = "zzholezz";
/// What a hole may stand for: a name or value, nothing, a row, an assignment, a query. The first that parses is taken.
const READINGS: [&str; 5] = [HOLE, " ", "(1)", "zzholezz=1", "SELECT 1"];
const MAX_HOLES: usize = 64;
/// How much of all readings of a file is parsed. A real file needs a fraction.
const MAX_READ: usize = 16 * MAX_FILE_BYTES;

/// The text as the program sees it, and where each of its bytes comes from.
fn cook(source: &[u8], (start, end): (usize, usize), escapes: bool) -> (Vec<u8>, Vec<usize>) {
    let (mut out, mut from) = (Vec::with_capacity(end - start), Vec::with_capacity(end - start));
    let mut at = start;
    while at < end {
        let (mut byte, mut size) = (source[at], 1);
        if byte == b'\\' && escapes && at + 1 < end {
            size = 2;
            byte = match source[at + 1] {
                // The line goes on.
                b'\n' => {
                    at += 2;
                    continue;
                }
                b'n' => b'\n',
                b't' => b'\t',
                b'r' => b'\r',
                // A character given by its number is none that a name or keyword needs. `\0` ends no text.
                b'x' | b'u' | b'U' | b'N' | b'0'..=b'9' => b'?',
                other => other,
            };
        }
        out.push(byte);
        from.push(at);
        at += size;
    }
    (out, from)
}

/// It begins as a statement that names a table does, all in capitals or all in small letters.
/// `Update the scene` is a sentence.
fn is_query(text: &[u8]) -> bool {
    let start = skip(text, 0);
    let word = |b: &u8| b.is_ascii_alphabetic();
    let mut words = text[start..].split(|b| !word(b)).filter(|w| !w.is_empty());
    let Some(first) = words.next() else { return false };
    if !first.iter().all(u8::is_ascii_uppercase) && !first.iter().all(u8::is_ascii_lowercase) {
        return false;
    }
    let lower = |w: &[u8]| w.to_ascii_lowercase();
    let mut any =
        |wanted: &[&[u8]], within: usize| words.by_ref().take(within).any(|w| wanted.contains(&&lower(w)[..]));
    match &lower(first)[..] {
        b"select" => any(&[b"from"], usize::MAX),
        b"insert" | b"replace" => any(&[b"into"], 3),
        b"delete" => any(&[b"from"], 1),
        b"update" => any(&[b"set"], usize::MAX),
        // All of the tables between can come from a hole.
        b"with" if first[0].is_ascii_uppercase() => any(&[b"as", b"select"], usize::MAX),
        b"with" => any(&[b"as"], usize::MAX),
        b"create" => any(&[b"table", b"view", b"trigger"], 3),
        _ => false,
    }
}

struct Use {
    kind: &'static str,
    name: String,
    at: usize,
}
#[derive(Default)]
struct Read {
    uses: Vec<Use>,
    own: Vec<String>,
    /// The name of a table comes from a hole.
    open: usize,
}

/// `at` gives the place in the file of a byte of `text`.
fn gather(text: &[u8], at: &[usize]) -> Result<Read, usize> {
    let mut read = Read::default();
    let ended = statements(text, |statement, start, end| {
        if let Stmt::CreateTable { tbl_name, .. } | Stmt::CreateView { view_name: tbl_name, .. } = statement {
            read.own.push(unquote(tbl_name.name.0).to_lowercase());
        }
        let tables = Tables::of(statement);
        read.open += usize::from(tables.deep);
        let places = if tables.found.is_empty() { None } else { Some(places(text, start, end)) };
        for (kind, name) in tables.found {
            if name.contains(HOLE) {
                read.open += 1;
                continue;
            }
            let place = places.as_ref().map_or(start, |p| p.of(&name));
            read.uses.push(Use { kind, name, at: at.get(place).copied().unwrap_or_default() });
        }
        true
    });
    ended.map(|()| read).map_err(|(_, stopped)| stopped)
}

/// Reads one string. Nothing is said about one that is no query. One that is and cannot be read, or whose table
/// comes from a hole, is counted and listed as `query` without a name.
pub(super) fn read(out: &mut Builder, text: &Text, within: impl Fn(&Builder, usize) -> Option<usize>) {
    if !whole(out, text, &within) {
        out.unread_queries += 1;
        let at = text.parts.iter().flatten().next().map_or(0, |p| p.0);
        let place = within(out, at);
        out.relation("query", None, None, at, place);
    }
}

/// False when a query is not read, or not all of it.
fn whole(out: &mut Builder, text: &Text, within: &impl Fn(&Builder, usize) -> Option<usize>) -> bool {
    let source = out.text();
    let pieces: Vec<Option<(Vec<u8>, Vec<usize>)>> =
        text.parts.iter().map(|p| p.map(|p| cook(source, p, text.escapes))).collect();
    let holes = pieces.iter().filter(|p| p.is_none()).count();
    let mut readings = vec![0; holes];
    let mut first = true;
    loop {
        let (mut whole, mut from, mut starts) = (vec![], vec![], vec![]);
        for p in &pieces {
            match p {
                Some((bytes, places)) => {
                    whole.extend_from_slice(bytes);
                    from.extend_from_slice(places);
                }
                None => {
                    starts.push(whole.len());
                    let to = from.last().copied().unwrap_or_default();
                    whole.extend_from_slice(READINGS[readings[starts.len() - 1]].as_bytes());
                    from.resize(whole.len(), to);
                }
            }
        }
        if first && !is_query(&whole) {
            return true;
        }
        out.read_bytes += whole.len();
        if holes > MAX_HOLES || out.read_bytes > MAX_READ {
            if out.read_bytes > MAX_READ {
                out.partial();
            }
            return false;
        }
        if first {
            // A text that brings the mark along can't be told from one with a hole.
            let marks = whole.windows(HOLE.len()).filter(|w| *w == HOLE.as_bytes()).count();
            if marks != holes {
                return false;
            }
        }
        first = false;
        let stopped = match gather(&whole, &from) {
            Ok(read) => {
                // What is left out of a `WITH` could define any of the names.
                let with = whole[skip(&whole, 0)..].get(..4).is_some_and(|w| w.eq_ignore_ascii_case(b"with"));
                if with && readings.iter().any(|r| *r > 0) {
                    return false;
                }
                out.own_tables.extend(read.own);
                for u in read.uses {
                    let place = within(out, u.at);
                    out.relation(u.kind, None, Some(u.name), u.at, place);
                }
                return read.open == 0;
            }
            Err(stopped) => stopped,
        };
        // The last hole before the place where it stopped is the one to read in another way.
        // One that touches a word is a part of that word and has no other reading.
        let word = |b: Option<&u8>| b.is_some_and(|b| b.is_ascii_alphanumeric() || b"_$.\"'`[]".contains(b));
        let next = (0..holes).rev().find(|h| {
            let end = starts[*h] + READINGS[readings[*h]].len();
            starts[*h] <= stopped
                && readings[*h] + 1 < READINGS.len()
                && !word(starts[*h].checked_sub(1).and_then(|i| whole.get(i)))
                && !word(whole.get(end))
        });
        let Some(h) = next else { return false };
        readings[h] += 1;
    }
}
