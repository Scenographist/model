//! One JSON object per line in and out. `open` and `search` are followed by the raw vectors they announce.
//! The parent process is trusted with the rights: a principal never talks to this one.
use std::collections::HashMap;
use std::io::{BufRead, Read, Write};

use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::gate::{evidence, id_of, lead};
use crate::lexical::{Lexical, Scored, Tuning};
use crate::names::Names;
use crate::vector::Vectors;
use crate::{
    CONTRACT, Document, Glossary, MAX_DOCUMENTS, MAX_LINE_BYTES, MAX_QUESTION, MAX_TEXT_BYTES, MAX_VECTOR_BYTES,
    Refused, Result,
};

const MAX_SCOPES: usize = 16;
/// Reciprocal rank fusion, as in `src/retrieval/adapters.ts`.
const RRF_K: f64 = 60.0;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Claim {
    scope: String,
    project: String,
    principal: String,
    commit: String,
    epoch: u64,
}
/// Vectors of one exact encoder. `documents[i]` says whose vector i is.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Announced {
    encoder: String,
    dimension: usize,
    documents: Vec<String>,
    /// Of the raw bytes that follow. A changed byte would only give another order.
    sha256: String,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Question {
    encoder: String,
    dimension: usize,
    sha256: String,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case", deny_unknown_fields)]
enum Request {
    Hello {},
    Open {
        claim: Claim,
        glossary: Glossary,
        documents: Vec<Document>,
        vectors: Option<Announced>,
    },
    Close {
        scope: String,
    },
    Revoke {
        project: String,
        epoch: u64,
    },
    Search {
        claim: Claim,
        text: String,
        limit: usize,
        judged: usize,
        vector: Option<Question>,
        least: Option<f32>,
        /// Rank as the TypeScript side does.
        #[serde(default)]
        plain: bool,
    },
}

#[derive(Debug)]
struct Scope {
    claim: Claim,
    documents: Vec<Document>,
    lexical: Lexical,
    names: Names,
    vectors: Option<(String, Vectors)>,
}

#[derive(Debug, Default)]
pub struct Server {
    epochs: HashMap<String, u64>,
    scopes: HashMap<String, Scope>,
    /// Oldest first.
    order: Vec<String>,
}

fn floats(bytes: &[u8]) -> Vec<f32> {
    let (four, _) = bytes.as_chunks::<4>();
    four.iter().map(|b| f32::from_le_bytes(*b)).collect()
}
fn vector_bytes(rows: usize, dimension: usize) -> Result<usize> {
    rows.checked_mul(dimension)
        .and_then(|n| n.checked_mul(4))
        .filter(|n| *n <= MAX_VECTOR_BYTES)
        .ok_or(Refused("vectors-too-large"))
}

impl Server {
    fn epoch(&mut self, project: &str, epoch: u64) -> Result<()> {
        match self.epochs.get(project) {
            Some(held) if epoch < *held => return Err(Refused("stale-epoch")),
            Some(held) if epoch == *held => return Ok(()),
            _ => {}
        }
        self.epochs.insert(project.to_owned(), epoch);
        self.scopes.retain(|_, s| s.claim.project != project);
        self.order.retain(|s| self.scopes.contains_key(s));
        Ok(())
    }

    fn open(
        &mut self,
        claim: Claim,
        glossary: &Glossary,
        mut documents: Vec<Document>,
        vectors: Option<(Announced, Vec<f32>)>,
    ) -> Result<Value> {
        self.epoch(&claim.project, claim.epoch)?;
        if self.scopes.contains_key(&claim.scope) {
            return Err(Refused("scope-exists"));
        }
        if documents.len() > MAX_DOCUMENTS {
            return Err(Refused("too-many-documents"));
        }
        if documents.iter().any(|d| d.id.is_empty() || d.text.len() + d.note.len() + d.header.len() > MAX_TEXT_BYTES) {
            return Err(Refused("document-size"));
        }
        documents.sort_by(|a, b| a.id.cmp(&b.id));
        if documents.array_windows::<2>().any(|[a, b]| a.id == b.id) {
            return Err(Refused("document-twice"));
        }
        let vectors = match vectors {
            None => None,
            Some((a, values)) => {
                let place = |id: &String| {
                    documents
                        .binary_search_by(|d| d.id.cmp(id))
                        .ok()
                        .and_then(|i| u32::try_from(i).ok())
                        .ok_or(Refused("vector-of-unknown-document"))
                };
                let rows = a.documents.iter().map(place).collect::<Result<Vec<u32>>>()?;
                Some((a.encoder, Vectors::new(a.dimension, values, rows, documents.len())?))
            }
        };
        let answer = json!({"documents": documents.len(), "vectors": vectors.as_ref().map_or(0, |(_, v)| v.len())});
        let scope = Scope {
            lexical: Lexical::build(&documents, glossary),
            names: Names::build(&documents),
            documents,
            vectors,
            claim,
        };
        if self.order.len() >= MAX_SCOPES {
            let oldest = self.order.remove(0);
            self.scopes.remove(&oldest);
        }
        self.order.push(scope.claim.scope.clone());
        self.scopes.insert(scope.claim.scope.clone(), scope);
        Ok(answer)
    }

    #[allow(clippy::too_many_arguments, reason = "the parts of one request")]
    fn search(
        &self,
        claim: &Claim,
        text: &str,
        limit: usize,
        judged: usize,
        vector: Option<(&str, &[f32])>,
        least: f32,
        plain: bool,
    ) -> Result<Value> {
        // One answer for all of these: which part was wrong is nobody's business.
        let scope = self
            .scopes
            .get(&claim.scope)
            .filter(|s| {
                s.claim.project == claim.project
                    && s.claim.principal == claim.principal
                    && s.claim.commit == claim.commit
                    && s.claim.epoch == claim.epoch
            })
            .ok_or(Refused("no-such-scope"))?;
        if !(1..=200).contains(&limit) || judged > limit || text.chars().count() > MAX_QUESTION {
            return Err(Refused("invalid-question"));
        }
        let named = scope.names.find(&scope.documents, text);
        let (lexical, support) =
            scope.lexical.search(text, limit.max(50), if plain { Tuning::PLAIN } else { Tuning::NATIVE });
        let near = match (vector, &scope.vectors) {
            (None, _) => vec![],
            (Some(_), None) => return Err(Refused("no-vectors")),
            (Some((encoder, _)), Some((held, _))) if encoder != held => {
                return Err(Refused("vector-of-another-encoder"));
            }
            (Some((_, v)), Some((_, held))) => held.search(v, limit.max(50), least, || true)?,
        };
        let ranked = if near.is_empty() { lexical.clone() } else { fuse(&[&lexical, &near]) };
        let mut rows = named.rows.clone();
        rows.extend(ranked.iter().map(|s| s.row).filter(|r| !named.rows.contains(r)));
        rows.truncate(limit);
        let found =
            evidence(&scope.lexical, text, rows.get(..judged.min(rows.len())).unwrap_or(&[]), support, lead(&lexical));
        let score = |list: &[Scored], row: u32| list.iter().find(|s| s.row == row).map(|s| s.score);
        let hits: Vec<Value> = rows
            .iter()
            .map(|r| json!({"id": id_of(&scope.documents, *r), "named": named.rows.contains(r), "lexical": score(&lexical, *r), "cosine": score(&near, *r)}))
            .collect();
        Ok(json!({"hits": hits, "named": named.rows.len(), "unknownNames": named.unknown, "evidence": found}))
    }

    fn answer(&mut self, request: Request, input: &mut impl Read) -> Result<Value> {
        match request {
            Request::Hello {} => Ok(json!({"contract": CONTRACT, "parsers": {}, "version": env!("CARGO_PKG_VERSION")})),
            Request::Open { claim, glossary, documents, vectors } => {
                let vectors = match vectors {
                    None => None,
                    Some(a) => {
                        let values = vectors_of(input, a.documents.len(), a.dimension, &a.sha256)?;
                        Some((a, values))
                    }
                };
                self.open(claim, &glossary, documents, vectors)
            }
            Request::Close { scope } => {
                self.scopes.remove(&scope);
                self.order.retain(|s| *s != scope);
                Ok(json!({}))
            }
            Request::Revoke { project, epoch } => self.epoch(&project, epoch).map(|()| json!({})),
            Request::Search { claim, text, limit, judged, vector, least, plain } => {
                let values = match &vector {
                    None => vec![],
                    Some(q) => vectors_of(input, 1, q.dimension, &q.sha256)?,
                };
                self.search(
                    &claim,
                    &text,
                    limit,
                    judged,
                    vector.as_ref().map(|q| (q.encoder.as_str(), values.as_slice())),
                    least.unwrap_or(-1.0),
                    plain,
                )
            }
        }
    }

    /// Runs until the input ends. A line that isn't a request ends it too: what follows could be anything.
    ///
    /// # Errors
    /// Only when the channel itself fails.
    pub fn serve(&mut self, input: &mut impl BufRead, output: &mut impl Write) -> std::io::Result<()> {
        loop {
            let mut line = vec![];
            let n = input.by_ref().take(MAX_LINE_BYTES as u64 + 1).read_until(b'\n', &mut line)?;
            if n == 0 {
                return Ok(());
            }
            let request = if line.ends_with(b"\n") { serde_json::from_slice::<Request>(&line).ok() } else { None };
            let Some(request) = request else {
                writeln!(output, "{}", json!({"ok": false, "code": "malformed-request"}))?;
                return output.flush();
            };
            let (reply, end) = match self.answer(request, input) {
                Ok(mut v) => {
                    if let Value::Object(o) = &mut v {
                        o.insert("ok".to_owned(), Value::Bool(true));
                    }
                    (v, false)
                }
                // After these the raw bytes that follow are unread, so the channel can't go on.
                Err(Refused(code)) => {
                    (json!({"ok": false, "code": code}), matches!(code, "vectors-too-large" | "truncated"))
                }
            };
            serde_json::to_writer(&mut *output, &reply)?;
            output.write_all(b"\n")?;
            output.flush()?;
            if end {
                return Ok(());
            }
        }
    }
}

/// Reads all of the announced bytes before it judges them, so the channel can go on.
fn vectors_of(input: &mut impl Read, rows: usize, dimension: usize, sha256: &str) -> Result<Vec<f32>> {
    let bytes = read(input, vector_bytes(rows, dimension)?)?;
    let actual: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if actual == sha256 { Ok(floats(&bytes)) } else { Err(Refused("vector-digest")) }
}
fn read(input: &mut impl Read, size: usize) -> Result<Vec<u8>> {
    let mut out = vec![];
    input.take(size as u64).read_to_end(&mut out).map_err(|_| Refused("truncated"))?;
    if out.len() == size { Ok(out) } else { Err(Refused("truncated")) }
}

fn fuse(lists: &[&[Scored]]) -> Vec<Scored> {
    let mut by: HashMap<u32, f64> = HashMap::new();
    for list in lists {
        for (rank, s) in (1u32..).zip(*list) {
            *by.entry(s.row).or_default() += 1.0 / (RRF_K + f64::from(rank));
        }
    }
    let mut out: Vec<Scored> = by.into_iter().map(|(row, score)| Scored { row, score }).collect();
    out.sort_by(crate::lexical::best_first);
    out
}
