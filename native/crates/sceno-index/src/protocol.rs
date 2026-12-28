//! One JSON object per line in and out. `put` is followed by the raw bytes it announces.
//! The parent process is trusted with the rights: a principal never talks to this one.
use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, Read, Write};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::extract::Found;
use crate::scope::{File, Scope};
use crate::store::{Store, is_oid};
use crate::{CONTRACT, Language, MAX_FILE_BYTES, MAX_FILES, MAX_LINE_BYTES, Refused, Result};

#[derive(Debug, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    path: String,
    blob: String,
}

/// Which scope is asked, and what the caller believes about it. All of it has to be true.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Claim {
    scope: String,
    project: String,
    principal: String,
    commit: String,
    epoch: u64,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case", deny_unknown_fields)]
enum Request {
    Hello {},
    Need {
        project: String,
        epoch: u64,
        files: Vec<Entry>,
    },
    Put {
        project: String,
        epoch: u64,
        path: String,
        blob: String,
        bytes: usize,
    },
    /// The same for a file that the caller's parser read, with what it found there.
    PutFound {
        project: String,
        epoch: u64,
        path: String,
        blob: String,
        found: Vec<Found>,
        /// The caller's parser did not look at all of it.
        partial: bool,
        bytes: usize,
    },
    Skip {
        project: String,
        epoch: u64,
        path: String,
        blob: String,
        size: usize,
    },
    Open {
        claim: Claim,
        files: Vec<Entry>,
    },
    Close {
        scope: String,
    },
    /// Rights changed: everything derived for the project goes.
    Revoke {
        project: String,
        epoch: u64,
    },
    Lookup {
        claim: Claim,
        name: String,
        path: Option<String>,
        kind: Option<String>,
        limit: usize,
    },
    List {
        claim: Claim,
        from: usize,
        limit: usize,
    },
    At {
        claim: Claim,
        path: String,
        line: usize,
    },
    References {
        claim: Claim,
        id: String,
        limit: usize,
    },
    Tests {
        claim: Claim,
        id: String,
        limit: usize,
    },
    Outgoing {
        claim: Claim,
        path: String,
        limit: usize,
    },
    Tally {
        claim: Claim,
    },
}

#[derive(Debug, Default)]
pub struct Server {
    store: Store,
    epochs: HashMap<String, u64>,
    /// With the number of its opening.
    scopes: HashMap<String, (u64, Scope)>,
    opened: u64,
}

/// One more closes the oldest of the project that holds the most, so a caller that
/// never closes takes room from its own project and not from the others.
pub const MAX_SCOPES: usize = 64;

fn language(path: &str) -> Result<Language> {
    if path.is_empty()
        || path.len() > 4096
        || path.starts_with('/')
        || path.split('/').any(|p| p.is_empty() || p == "." || p == "..")
    {
        return Err(Refused("invalid-path"));
    }
    Language::of(path).ok_or(Refused("unsupported-language"))
}
fn bounded(limit: usize) -> Result<usize> {
    if (1..=5000).contains(&limit) { Ok(limit) } else { Err(Refused("invalid-limit")) }
}

impl Server {
    /// An epoch that rises removes everything that was made under the one before.
    fn epoch(&mut self, project: &str, epoch: u64) -> Result<()> {
        match self.epochs.get(project) {
            Some(held) if epoch < *held => Err(Refused("stale-epoch")),
            Some(held) if epoch == *held => Ok(()),
            _ => {
                self.epochs.insert(project.to_owned(), epoch);
                self.store.forget(project);
                self.scopes.retain(|_, (_, s)| s.project != project);
                Ok(())
            }
        }
    }
    fn room(&mut self) {
        if self.scopes.len() < MAX_SCOPES {
            return;
        }
        let mut held: HashMap<&str, usize> = HashMap::new();
        for (_, s) in self.scopes.values() {
            *held.entry(&s.project).or_default() += 1;
        }
        let oldest = self.scopes.iter().max_by_key(|(_, (n, s))| (held[s.project.as_str()], std::cmp::Reverse(*n)));
        if let Some(name) = oldest.map(|(name, _)| name.clone()) {
            self.scopes.remove(&name);
        }
    }
    fn scope(&self, claim: &Claim) -> Result<&Scope> {
        // One answer for all of these: which part was wrong is nobody's business.
        self.scopes
            .get(&claim.scope)
            .map(|(_, s)| s)
            .filter(|s| {
                s.project == claim.project
                    && s.principal == claim.principal
                    && s.commit == claim.commit
                    && s.epoch == claim.epoch
                    && self.epochs.get(&s.project) == Some(&claim.epoch)
            })
            .ok_or(Refused("no-such-scope"))
    }

    fn answer(&mut self, request: Request, input: &mut impl Read) -> Result<Value> {
        Ok(match request {
            Request::Hello {} => {
                json!({ "contract": CONTRACT, "parsers": Language::ALL.iter().map(|l| (serde_json::to_value(l).unwrap_or_default().as_str().unwrap_or("").to_owned(), l.parser())).collect::<BTreeMap<_, _>>() })
            }
            Request::Need { project, epoch, files } => {
                if files.len() > MAX_FILES {
                    return Err(Refused("too-many-files"));
                }
                self.epoch(&project, epoch)?;
                let mut need = vec![];
                for (i, f) in files.iter().enumerate() {
                    if self.store.get(&project, &f.blob, language(&f.path)?).is_none() {
                        need.push(i);
                    }
                }
                json!({ "need": need })
            }
            Request::Put { project, epoch, path, blob, bytes } => {
                // The bytes are read whatever happens next, or they would be taken for the next request.
                if bytes > MAX_FILE_BYTES {
                    return Err(Refused("fatal-too-many-bytes"));
                }
                let mut content = vec![0; bytes];
                input.read_exact(&mut content).map_err(|_| Refused("fatal-short-read"))?;
                self.epoch(&project, epoch)?;
                let language = language(&path)?;
                if language == Language::Script {
                    return Err(Refused("unsupported-language"));
                }
                let made = self.store.put(&project, &blob, language, &content)?;
                json!({ "state": made.state, "symbols": made.symbols.len() })
            }
            Request::PutFound { project, epoch, path, blob, found, partial, bytes } => {
                if bytes > MAX_FILE_BYTES {
                    return Err(Refused("fatal-too-many-bytes"));
                }
                let mut content = vec![0; bytes];
                input.read_exact(&mut content).map_err(|_| Refused("fatal-short-read"))?;
                self.epoch(&project, epoch)?;
                if language(&path)? != Language::Script {
                    return Err(Refused("unsupported-language"));
                }
                let made = self.store.put_found(&project, &blob, &content, &found, partial)?;
                json!({ "state": made.state, "relations": made.relations.len() })
            }
            Request::Skip { project, epoch, path, blob, size } => {
                self.epoch(&project, epoch)?;
                if !is_oid(&blob) {
                    return Err(Refused("invalid-blob"));
                }
                self.store.put_too_large(&project, &blob, language(&path)?, size)?;
                json!({})
            }
            Request::Open { claim, files } => {
                if files.len() > MAX_FILES {
                    return Err(Refused("too-many-files"));
                }
                if !is_oid(&claim.commit) || claim.scope.is_empty() || claim.principal.is_empty() {
                    return Err(Refused("invalid-scope"));
                }
                self.epoch(&claim.project, claim.epoch)?;
                if self.scopes.contains_key(&claim.scope) {
                    return Err(Refused("scope-not-free"));
                }
                let files = files
                    .into_iter()
                    .map(|f| {
                        let extract = self
                            .store
                            .get(&claim.project, &f.blob, language(&f.path)?)
                            .ok_or(Refused("blob-not-sent"))?;
                        Ok(File { path: f.path, blob: f.blob, extract })
                    })
                    .collect::<Result<Vec<_>>>()?;
                let scope = Scope::new(claim.project, claim.principal, claim.commit, claim.epoch, files)?;
                let tally = scope.tally();
                self.room();
                self.opened += 1;
                self.scopes.insert(claim.scope, (self.opened, scope));
                json!({ "languages": tally, "parsed": self.store.parsed() })
            }
            Request::Close { scope } => {
                self.scopes.remove(&scope);
                json!({})
            }
            Request::Revoke { project, epoch } => {
                if self.epochs.get(&project).is_some_and(|held| epoch <= *held) {
                    return Err(Refused("stale-epoch"));
                }
                self.epoch(&project, epoch)?;
                json!({ "held": self.store.len() })
            }
            Request::Lookup { claim, name, path, kind, limit } => {
                let (symbols, truncated) =
                    self.scope(&claim)?.lookup(&name, path.as_deref(), kind.as_deref(), bounded(limit)?);
                json!({ "symbols": symbols, "truncated": truncated })
            }
            Request::List { claim, from, limit } => {
                let (symbols, next) = self.scope(&claim)?.list(from, bounded(limit)?);
                json!({ "symbols": symbols, "next": next })
            }
            Request::At { claim, path, line } => json!({ "symbol": self.scope(&claim)?.at(&path, line) }),
            Request::References { claim, id, limit } => {
                let (references, truncated) = self.scope(&claim)?.references(&id, bounded(limit)?)?;
                json!({ "references": references, "truncated": truncated })
            }
            Request::Tests { claim, id, limit } => json!(self.scope(&claim)?.tests(&id, bounded(limit)?)?),
            Request::Outgoing { claim, path, limit } => {
                let (relations, truncated) = self.scope(&claim)?.outgoing(&path, bounded(limit)?)?;
                json!({ "relations": relations, "truncated": truncated })
            }
            Request::Tally { claim } => json!({ "languages": self.scope(&claim)?.tally() }),
        })
    }

    /// Serves until the input ends. A line that cannot be read ends it too: after that nothing can be trusted to be a request.
    pub fn serve(&mut self, input: &mut impl BufRead, output: &mut impl Write) -> std::io::Result<()> {
        loop {
            let mut line = vec![];
            input.take(MAX_LINE_BYTES as u64 + 1).read_until(b'\n', &mut line)?;
            if line.is_empty() {
                return Ok(());
            }
            let (reply, fatal) = if line.len() > MAX_LINE_BYTES {
                (Err(Refused("line-too-long")), true)
            } else {
                // Without its end, the line may be a part of a longer one.
                match serde_json::from_slice::<Request>(if line.ends_with(b"\n") { &line } else { b"" }) {
                    Err(_) => (Err(Refused("invalid-request")), true),
                    Ok(request) => {
                        let reply = self.answer(request, input);
                        let fatal = matches!(reply, Err(Refused(c)) if c.starts_with("fatal-"));
                        (reply, fatal)
                    }
                }
            };
            let value = match reply {
                Ok(mut v) => {
                    v["ok"] = json!(true);
                    v
                }
                Err(Refused(code)) => json!({ "ok": false, "code": code }),
            };
            serde_json::to_writer(&mut *output, &value)?;
            output.write_all(b"\n")?;
            output.flush()?;
            if fatal {
                return Ok(());
            }
        }
    }
}
