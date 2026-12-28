//! Words as `src/retrieval/code-index.ts` makes them. Both sides have to agree, and a test compares them.
use std::collections::HashSet;
use std::sync::LazyLock;

use unicode_normalization::UnicodeNormalization;

/// Longer runs of letters are data.
pub const LONGEST: usize = 40;

static STOP: LazyLock<HashSet<&'static str>> = LazyLock::new(|| {
    "a an and are as at be by do does for from how in is it of on or that the this to was what when where which who why with \
     we our i my you there if can not no but so any has have had get gets than then they them their its into after before still while about one some would should"
        .split_whitespace()
        .collect()
});

fn letter_or_digit(c: char) -> bool {
    c.is_alphabetic() || c.is_numeric()
}

/// `moveLamp` becomes `move lamp`, `GLBFile` becomes `glb file`.
#[must_use]
pub fn tokens(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.nfkc().collect();
    let mut parted = String::with_capacity(text.len() + 16);
    for (i, &c) in chars.iter().enumerate() {
        let before = i.checked_sub(1).and_then(|p| chars.get(p)).copied();
        let after = chars.get(i + 1).copied();
        let starts = c.is_uppercase()
            && before.is_some_and(|b| {
                b.is_lowercase() || b.is_numeric() || (b.is_uppercase() && after.is_some_and(char::is_lowercase))
            });
        if starts {
            parted.push(' ');
        }
        parted.push(if matches!(c, '_' | '$' | '/' | '.' | '#' | '-') { ' ' } else { c });
    }
    parted
        .to_lowercase()
        .split(|c| !letter_or_digit(c))
        .filter(|w| w.chars().nth(1).is_some() && !STOP.contains(w))
        .map(str::to_owned)
        .collect()
}

fn word_chars(chars: &[char], least: usize) -> bool {
    chars.len() >= least && chars.iter().rev().take(least).all(|c| c.is_ascii_alphanumeric() || *c == '_')
}

/// A rough stem. It only has to be the same for the forms of one word.
#[must_use]
pub fn stem(word: &str) -> String {
    let mut w: Vec<char> = word.chars().collect();
    if w.len() > LONGEST {
        return word.to_owned();
    }
    let ends = |w: &[char], s: &str| w.len() >= s.len() && w.iter().rev().zip(s.chars().rev()).all(|(a, b)| *a == b);
    if ends(&w, "ies") {
        w.truncate(w.len() - 3);
        w.push('y');
    }
    if ["sses", "xes", "ches", "shes"].iter().any(|e| ends(&w, e)) {
        w.truncate(w.len() - 2);
    }
    if ends(&w, "s") && w.len() >= 2 && !matches!(w.get(w.len() - 2), Some('s' | 'u')) {
        w.pop();
    }
    for (least, endings) in [
        (3, &["ing"][..]),
        (3, &["ed"]),
        (4, &["ation", "ition"]),
        (4, &["ment", "ness"]),
        (4, &["er", "or"]),
        (3, &["e"]),
        (3, &["ly"]),
    ] {
        if let Some(e) =
            endings.iter().find(|e| ends(&w, e) && word_chars(w.get(..w.len() - e.len()).unwrap_or(&[]), least))
        {
            w.truncate(w.len() - e.len());
        }
    }
    if let [.., a, b] = w[..]
        && a == b
        && "bdgklmnprt".contains(a)
    {
        w.pop();
    }
    w.into_iter().collect()
}

#[must_use]
pub fn stems(text: &str) -> Vec<String> {
    tokens(text).iter().map(|t| stem(t)).collect()
}

/// Every word as it is written, in lower case and not taken apart.
pub fn written(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(|c| !letter_or_digit(c)).filter(|w| !w.is_empty()).map(str::to_lowercase)
}

/// Names such as `PayPal` or `WebGPU`, in lower case. Taken apart they would match other words.
#[must_use]
pub fn proper_names(text: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for w in text.split(|c| !letter_or_digit(c)).filter(|w| w.chars().count() <= LONGEST) {
        let mut chars = w.chars();
        let first = chars.next().is_some_and(char::is_uppercase);
        let rest: Vec<char> = chars.collect();
        let lower = rest.iter().take_while(|c| c.is_lowercase()).count();
        if first && lower > 0 && rest.get(lower).is_some_and(|c| c.is_uppercase()) {
            let low = w.to_lowercase();
            if !out.contains(&low) {
                out.push(low);
            }
        }
    }
    out
}

/// The comments inside a declaration.
#[must_use]
pub fn comments(text: &str) -> String {
    let mut out = String::new();
    for line in text.split('\n') {
        let trimmed = line.trim_start();
        let starts = ["//", "/*", "*", "--", "#"].iter().any(|m| trimmed.starts_with(m));
        if !starts && !line.contains("// ") {
            continue;
        }
        // After a `#` the rest is the comment, also when it holds a `*` or a web address.
        let hash = trimmed.starts_with('#').then(|| (line.len() - trimmed.len(), 1));
        let at = hash.or_else(|| ["//", "*", "--"].iter().filter_map(|m| line.find(m).map(|i| (i, m.len()))).min());
        let from = at.map_or(0, |(i, n)| i + n);
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(line.get(from..).unwrap_or(""));
    }
    out
}

/// Identifiers of four characters or more.
#[must_use]
pub fn identifiers(text: &str) -> HashSet<&str> {
    let bytes = text.as_bytes();
    let (mut out, mut i) = (HashSet::new(), 0);
    while let Some(&b) = bytes.get(i) {
        if b.is_ascii_alphabetic() || b == b'_' || b == b'$' {
            let n =
                bytes.iter().skip(i).take_while(|b| b.is_ascii_alphanumeric() || **b == b'_' || **b == b'$').count();
            if n >= 4 {
                out.extend(text.get(i..i + n));
            }
            i += n;
        } else {
            i += 1;
        }
    }
    out
}
