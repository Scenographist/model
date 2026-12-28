//! Questions about layouts as JSON, in the form of `Problem` in `src/spatial/alternatives/contract.ts`.
//!
//! JSON because Python writes these questions too, and because they are small. Every field that is not known is
//! refused: a limit that was misspelt must not be a limit that is missing. See docs/native/interface.md.

use crate::frame::{Frame, Section};
use sceno_constraints as c;
use sceno_constraints::{Freedom, GoalKind, LimitKind, Move, Name, Of, Plan};
use sceno_geometry::Polygon;
use sceno_types::*;
use serde_json::{Map, Value, json};
use std::collections::HashSet;

const QUESTION: u32 = 1;
const ORDER: u32 = 2;
/// Bytes of JSON in one section. A parsed value takes a multiple of this in memory.
const MAX_JSON: usize = 16 << 20;
const SCENE_SCHEMA: &str = "sceno.model.route-scene/v1";
const KEEP: u64 = 100;

pub(crate) fn parse(s: &Section) -> Result<Value> {
    Limits::check("bytes of JSON", s.bytes.len(), MAX_JSON)?;
    let text = s.as_text()?;
    let bad = |e| Error::malformed(format!("section {} is no JSON: {e}", s.tag));
    let value = serde_json::from_str(text).map_err(bad)?;
    match twice(text).map_err(bad)? {
        Some(key) => Err(Error::malformed(format!("the field {key:?} is there twice"))),
        None => Ok(value),
    }
}
/// A key that one object of this JSON has twice. The parser keeps the last one, so a second `"limits": []` at the end
/// would take all limits away.
fn twice(json: &str) -> serde_json::Result<Option<String>> {
    let (b, mut open, mut i) = (json.as_bytes(), Vec::new(), 0);
    while i < b.len() {
        match b[i] {
            b'{' => open.push(HashSet::new()),
            b'}' => drop(open.pop()),
            b'"' => {
                let from = i;
                i += 1;
                while b[i] != b'"' {
                    i += if b[i] == b'\\' { 2 } else { 1 };
                }
                let after = b[i + 1..].iter().find(|c| !c.is_ascii_whitespace());
                if after == Some(&b':')
                    && let Some(seen) = open.last_mut()
                {
                    let key: String = serde_json::from_str(&json[from..=i])?;
                    if !seen.insert(key.clone()) {
                        return Ok(Some(key));
                    }
                }
            }
            _ => {}
        }
        i += 1;
    }
    Ok(None)
}

/// A value and where it stands, for the sentence of a refusal.
#[derive(Clone, Copy)]
pub(crate) struct At<'a> {
    pub(crate) v: &'a Value,
    pub(crate) what: &'a str,
}
impl<'a> At<'a> {
    pub(crate) fn bad(&self, why: &str) -> Error {
        Error::malformed(format!("{} {why}", self.what))
    }
    /// An object with no other fields than these.
    pub(crate) fn object(&self, known: &[&str]) -> Result<Fields<'a>> {
        let map = self.v.as_object().ok_or_else(|| self.bad("is no object"))?;
        if let Some(k) = map.keys().find(|k| !known.contains(&k.as_str())) {
            return Err(self.bad(&format!("has a field {k:?} that is not known here")));
        }
        Ok(Fields { map, what: self.what })
    }
    pub(crate) fn list(&self) -> Result<impl Iterator<Item = At<'a>> + use<'a>> {
        let (list, what) = (self.v.as_array().ok_or_else(|| self.bad("is no list"))?, self.what);
        Ok(list.iter().map(move |v| At { v, what }))
    }
    pub(crate) fn text(&self) -> Result<&'a str> {
        self.v.as_str().ok_or_else(|| self.bad("is no text"))
    }
    fn number(&self) -> Result<f64> {
        self.v.as_f64().ok_or_else(|| self.bad("is no number"))
    }
    fn whole(&self) -> Result<u64> {
        self.v.as_u64().ok_or_else(|| self.bad("is no whole number from zero"))
    }
    fn flag(&self) -> Result<bool> {
        self.v.as_bool().ok_or_else(|| self.bad("is neither true nor false"))
    }
    fn or_null<T>(&self, read: impl Fn(&Self) -> Result<T>) -> Result<Option<T>> {
        if self.v.is_null() { Ok(None) } else { read(self).map(Some) }
    }
    pub(crate) fn numbers<const N: usize>(&self) -> Result<[f64; N]> {
        let mut out = [0.0; N];
        let list = self
            .v
            .as_array()
            .filter(|l| l.len() == N)
            .ok_or_else(|| self.bad("has the wrong number of coordinates"))?;
        for (o, v) in out.iter_mut().zip(list) {
            *o = At { v, what: self.what }.number()?;
        }
        Ok(out)
    }
    fn points<const N: usize>(&self) -> Result<Vec<[f64; N]>> {
        self.list()?.map(|p| p.numbers()).collect()
    }
}
pub(crate) struct Fields<'a> {
    map: &'a Map<String, Value>,
    what: &'a str,
}
impl<'a> Fields<'a> {
    pub(crate) fn at(&self, key: &'a str) -> Result<At<'a>> {
        self.find(key).ok_or_else(|| Error::malformed(format!("{} has no {key}", self.what)))
    }
    fn find(&self, key: &'a str) -> Option<At<'a>> {
        self.map.get(key).map(|v| At { v, what: key })
    }
}

fn body(at: At) -> Result<c::Footprint> {
    let f = at.object(&["diameterM", "marginM", "heightM"])?;
    Ok(c::Footprint {
        diameter: f.at("diameterM")?.number()?,
        margin: f.at("marginM")?.number()?,
        height: f.at("heightM")?.or_null(At::number)?,
    })
}
fn target<'a>(at: At<'a>) -> Result<(At<'a>, Vec<P3>)> {
    let f = at.object(&["id", "points"])?;
    Ok((f.at("id")?, f.at("points")?.points()?))
}

enum Question {
    Ready {
        problem: Box<c::Problem>,
        keep: usize,
    },
    /// Another revision than the asker is looking at.
    Stale,
    /// Drawn without a scale.
    NoScale,
}
fn ids(at: At) -> Result<String> {
    at.text().map(str::to_owned)
}
enum Read {
    Plan(Box<Plan>),
    Stale,
    NoScale,
}
/// The scene of a question. `asked` is the revision that the asker is looking at, `digest` names the question.
fn plan_of(at: At, asked: u64, digest: Digest, limits: &Limits) -> Result<Read> {
    let scene = at.object(&[
        "schema",
        "id",
        "revision",
        "units",
        "scaleSource",
        "rooms",
        "solids",
        "portals",
        "routes",
        "cues",
    ])?;
    if scene.at("schema")?.text()? != SCENE_SCHEMA {
        return Err(Error::new(Code::UnsupportedVersion, format!("this reads scenes of {SCENE_SCHEMA}")));
    }
    let revision = scene.at("revision")?.whole()?;
    if asked != revision {
        return Ok(Read::Stale);
    }
    let source = scene.at("scaleSource")?;
    let scaled = provenance(source)?;
    let unit = scene.at("units")?.or_null(|u| {
        LengthUnit::parse(u.text()?).ok_or_else(|| Error::new(Code::UnitMismatch, "a unit is m, cm, mm, in or ft"))
    })?;
    let rooms = scene.at("rooms")?.list()?.map(|r| {
        let f = r.object(&["id", "outline"])?;
        Ok(c::Room { id: ids(f.at("id")?)?, outline: f.at("outline")?.points()? })
    });
    let solids = scene.at("solids")?.list()?.map(|s| {
        let f = s.object(&["id", "role", "outline", "base", "top", "opaque", "locked", "measured"])?;
        let role = f.at("role")?;
        Ok(c::Solid {
            id: ids(f.at("id")?)?,
            wall: match role.text()? {
                "wall" => true,
                "object" => false,
                _ => return Err(role.bad("is neither wall nor object")),
            },
            outline: f.at("outline")?.points()?,
            base: f.at("base")?.or_null(At::number)?,
            top: f.at("top")?.or_null(At::number)?,
            opaque: f.at("opaque")?.or_null(At::flag)?,
            locked: f.at("locked")?.flag()?,
            measured: f.find("measured").map_or(Ok(true), |m| m.flag())?,
        })
    });
    let portals = scene.at("portals")?.list()?.map(|p| {
        let f = p.object(&["id", "rooms", "jambs", "provenance"])?;
        let (rooms, jambs) = (f.at("rooms")?, f.at("jambs")?);
        let two = <[String; 2]>::try_from(rooms.list()?.map(ids).collect::<Result<Vec<_>>>()?);
        let sides = <[P2; 2]>::try_from(jambs.points()?);
        Ok(c::Portal {
            id: ids(f.at("id")?)?,
            rooms: two.map_err(|_| rooms.bad("are not two"))?,
            jambs: sides.map_err(|_| jambs.bad("are not two"))?,
            measured: provenance(f.at("provenance")?)?,
        })
    });
    let routes = scene.at("routes")?.list()?.map(|r| {
        let f = r.object(&["id", "name", "points"])?;
        Ok(c::Route { id: ids(f.at("id")?)?, points: f.at("points")?.points()? })
    });
    let cues = scene.find("cues").map(|a| a.list()).transpose()?.into_iter().flatten().map(|q| {
        let f = q.object(&["id", "startTick", "ticks", "tracks"])?;
        let tracks = f.at("tracks")?.list()?.map(ids).collect::<Result<Vec<_>>>()?;
        Ok(c::Cue {
            id: ids(f.at("id")?)?,
            start: f.at("startTick")?.or_null(At::whole)?,
            ticks: f.at("ticks")?.whole()?,
            tracks,
        })
    });
    let input = c::PlanInput {
        key: SceneKey { project: String::new(), scene: ids(scene.at("id")?)?, revision, digest },
        unit: unit.filter(|_| scaled),
        rooms: rooms.collect::<Result<_>>()?,
        solids: solids.collect::<Result<_>>()?,
        portals: portals.collect::<Result<_>>()?,
        routes: routes.collect::<Result<_>>()?,
        cues: cues.collect::<Result<_>>()?,
    };
    Ok(Plan::build(input, limits)?.map_or(Read::NoScale, |p| Read::Plan(Box::new(p))))
}
fn question(s: &Section, limits: &Limits) -> Result<(Digest, Question)> {
    let digest = Digest::of(&s.bytes);
    let v = parse(s)?;
    let top = At { v: &v, what: "the question" }
        .object(&["scene", "revision", "freedoms", "limits", "goals", "outputs", "seed", "budget", "grid", "keep"])?;
    let plan = match plan_of(top.at("scene")?, top.at("revision")?.whole()?, digest, limits)? {
        Read::Plan(plan) => *plan,
        Read::Stale => return Ok((digest, Question::Stale)),
        Read::NoScale => return Ok((digest, Question::NoScale)),
    };

    let solid = |a: At| plan.solid(a.text()?).ok_or_else(|| a.bad(&format!("{} is not there", a.v)));
    let cue = |a: At| plan.cue(a.text()?).ok_or_else(|| a.bad(&format!("{} is not there", a.v)));
    let mut freedoms = Vec::new();
    for f in top.at("freedoms")?.list()? {
        freedoms.push(if f.v.get("cue").is_some() {
            let f = f.object(&["cue", "earliestTick", "latestTick"])?;
            Freedom::Shift {
                cue: cue(f.at("cue")?)?,
                earliest: f.at("earliestTick")?.whole()?,
                latest: f.at("latestTick")?.whole()?,
            }
        } else {
            let f = f.object(&["object", "zone", "maxMoveM"])?;
            let zone = Polygon::new(f.at("zone")?.points()?, "a zone")?;
            Freedom::Slide { object: solid(f.at("object")?)?, zone, max_move: f.at("maxMoveM")?.number()? }
        });
    }
    let kind_of = |a: &At<'_>| a.v.get("kind").and_then(Value::as_str).unwrap_or("").to_owned();
    let mut list = Vec::new();
    for l in top.at("limits")?.list()? {
        let kind = kind_of(&l);
        let read = |known: &[&str]| l.object(&[&["id", "kind"], known].concat());
        let (f, kind) = match kind.as_str() {
            "passage" => {
                let f = read(&["from", "to", "footprint"])?;
                let kind = LimitKind::Passage {
                    from: f.at("from")?.numbers()?,
                    to: f.at("to")?.numbers()?,
                    body: body(f.at("footprint")?)?,
                };
                (f, kind)
            }
            "route" => {
                let f = read(&["routeId", "footprint"])?;
                let r = f.at("routeId")?;
                let route = plan.route(r.text()?).ok_or_else(|| r.bad("is not there"))?;
                let kind = LimitKind::Route { route, body: body(f.at("footprint")?)? };
                (f, kind)
            }
            "visible" => {
                let f = read(&["eye", "target"])?;
                let (id, points) = target(f.at("target")?)?;
                let kind = LimitKind::Visible { eye: f.at("eye")?.numbers()?, target: solid(id)?, points };
                (f, kind)
            }
            "separation" => {
                let f = read(&["objects", "minM"])?;
                let o = f.at("objects")?;
                let two = o.list()?.map(solid).collect::<Result<Vec<_>>>()?;
                let objects = <[u32; 2]>::try_from(two).map_err(|_| o.bad("are not two"))?;
                let kind = LimitKind::Separation { objects, min: f.at("minM")?.number()? };
                (f, kind)
            }
            "zone" => {
                let f = read(&["object", "zone"])?;
                let kind = LimitKind::Zone {
                    object: solid(f.at("object")?)?,
                    zone: Polygon::new(f.at("zone")?.points()?, "a zone")?,
                };
                (f, kind)
            }
            "window" => {
                let f = read(&["cue", "fromTick", "toTick"])?;
                let kind = LimitKind::Window {
                    cue: cue(f.at("cue")?)?,
                    from: f.at("fromTick")?.whole()?,
                    to: f.at("toTick")?.whole()?,
                };
                (f, kind)
            }
            "after" => {
                let f = read(&["first", "then", "gapTicks"])?;
                let kind = LimitKind::After {
                    first: cue(f.at("first")?)?,
                    then: cue(f.at("then")?)?,
                    gap: f.at("gapTicks")?.whole()?,
                };
                (f, kind)
            }
            "no-clash" => {
                let f = read(&["cues"])?;
                let kind = LimitKind::NoClash { cues: f.at("cues")?.list()?.map(cue).collect::<Result<_>>()? };
                (f, kind)
            }
            _ => return Err(l.bad(&format!("have a kind {kind:?} that is not known here"))),
        };
        list.push(c::Limit { id: ids(f.at("id")?)?, kind });
    }
    let mut goals = Vec::new();
    for g in top.at("goals")?.list()? {
        let kind = kind_of(&g);
        let read = |known: &[&str]| g.object(&[&["id", "kind", "weight", "scale"], known].concat());
        let (f, kind) = match kind.as_str() {
            "path-length" => {
                let f = read(&["from", "to", "footprint"])?;
                let kind = GoalKind::PathLength {
                    from: f.at("from")?.numbers()?,
                    to: f.at("to")?.numbers()?,
                    body: body(f.at("footprint")?)?,
                };
                (f, kind)
            }
            "visible-share" => {
                let f = read(&["eyes", "target"])?;
                let (id, points) = target(f.at("target")?)?;
                let kind = GoalKind::VisibleShare { eyes: f.at("eyes")?.points()?, target: solid(id)?, points };
                (f, kind)
            }
            "viewing-distance" => {
                let f = read(&["object", "eye", "preferredM"])?;
                let kind = GoalKind::ViewingDistance {
                    object: solid(f.at("object")?)?,
                    eye: f.at("eye")?.numbers()?,
                    preferred: f.at("preferredM")?.number()?,
                };
                (f, kind)
            }
            "placement" => {
                let f = read(&["object", "at"])?;
                let kind = GoalKind::Placement { object: solid(f.at("object")?)?, at: f.at("at")?.numbers()? };
                (f, kind)
            }
            "movement" => (read(&[])?, GoalKind::Movement),
            "retiming" => (read(&[])?, GoalKind::Retiming),
            _ => return Err(g.bad(&format!("have a kind {kind:?} that is not known here"))),
        };
        goals.push(c::Goal {
            id: ids(f.at("id")?)?,
            weight: f.at("weight")?.number()?,
            scale: f.at("scale")?.number()?,
            kind,
        });
    }
    let small = |a: At| u32::try_from(a.whole()?).map_err(|_| a.bad("is larger than 32 bits"));
    let search = c::Search {
        seed: small(top.at("seed")?)?,
        budget: small(top.at("budget")?)?,
        grid: top.find("grid").map_or(Ok(c::Search::default().grid), small)?,
    };
    let keep = top.find("keep").map_or(Ok(KEEP), |k| k.whole())?.min(limits.results as u64) as usize;
    let problem = Box::new(c::Problem { plan, freedoms, limits: list, goals, search, digest });
    Ok((digest, Question::Ready { problem, keep }))
}
/// Whether somebody measured or stated it.
fn provenance(at: At) -> Result<bool> {
    match at.text()? {
        "measured" | "authored" => Ok(true),
        "unknown" => Ok(false),
        _ => Err(at.bad("is not measured, authored or unknown")),
    }
}

fn witnesses(plan: &Plan, ws: &[c::Witness]) -> Value {
    let one = |w: &c::Witness| json!({ "kind": w.kind.as_str(), "ids": w.names.iter().map(|n| plan.name(*n)).collect::<Vec<_>>(), "at": if w.at.is_empty() { Value::Null } else { json!(w.at) }, "clearanceM": w.spare });
    ws.iter().map(one).collect()
}
fn unknowns(plan: &Plan, us: &[c::Unknown]) -> Value {
    us.iter().map(|u| json!({ "code": u.code.as_str(), "subject": u.about.map(|n| plan.name(n)) })).collect()
}
struct Say<'a>(&'a c::Problem);
impl Say<'_> {
    fn name(&self, n: &Name) -> Value {
        json!(self.0.plan.name(*n))
    }
    fn of(&self, of: &Of) -> String {
        self.0.rule(of)
    }
    fn witnesses(&self, ws: &[c::Witness]) -> Value {
        witnesses(&self.0.plan, ws)
    }
    fn moves(&self, ms: &[Move]) -> Value {
        ms.iter()
            .map(|m| match m {
                Move::Slide { object, by } => json!({ "object": self.name(&Name::Solid(*object)), "by": by }),
                Move::Shift { cue, by } => json!({ "cue": self.name(&Name::Cue(*cue)), "ticks": by }),
            })
            .collect()
    }
    fn values(&self, xs: &[Option<f64>]) -> Value {
        // A goal without a value is left out, as in TypeScript. Its failure says why.
        let pairs = self.0.goals.iter().zip(xs).filter_map(|(g, x)| x.map(|x| (g.id.clone(), json!(x))));
        Value::Object(pairs.collect())
    }
    fn checked(&self, c: &c::Checked) -> Value {
        let failures: Vec<Value> = (c.failures.iter())
            .map(|f| {
                let unknowns = unknowns(&self.0.plan, &f.unknowns);
                json!({ "limit": self.of(&f.of), "answer": f.answer().as_str(), "why": f.why.as_str(), "gotAndNeed": f.got_and_need, "witnesses": self.witnesses(&f.witnesses), "unknowns": unknowns })
            })
            .collect();
        json!({ "id": c.id, "moves": self.moves(&c.moves), "failures": failures, "values": self.values(&c.values), "witnesses": self.witnesses(&c.witnesses) })
    }
    fn effort(&self, e: &c::Effort) -> Value {
        let rate = (e.tried > 0).then(|| f64::from(e.permitted) / f64::from(e.tried));
        json!({ "tried": e.tried, "feasible": e.permitted, "rate": rate, "bestLoss": e.best_loss, "complete": e.complete })
    }
    fn alternative(&self, a: &c::Alternative) -> Value {
        let gain: Map<String, Value> =
            self.0.goals.iter().zip(&a.gain).map(|(g, x)| (g.id.clone(), json!(x))).collect();
        let mut names: Vec<&str> =
            a.layout.witnesses.iter().flat_map(|w| w.names.iter().map(|n| self.0.plan.name(*n))).collect();
        names.sort_unstable();
        names.dedup();
        json!({ "id": a.layout.id, "moves": self.moves(&a.layout.moves), "values": self.values(&a.layout.values), "loss": a.loss, "gain": gain, "witnesses": names })
    }
}
const ANSWER: &str = "sceno.native.layouts/v1";
const NOTICE: &str = "Advice from geometry of supplied dimensions and times only. Nothing was applied, and nothing here says that a place is safe, accessible or permitted.";

pub fn solve(f: &Frame, limits: &Limits, work: &mut Work) -> Result<Vec<Section>> {
    let (digest, q) = question(f.section(QUESTION)?, limits)?;
    let (problem, keep) = match q {
        Question::Ready { problem, keep } => (problem, keep),
        Question::Stale | Question::NoScale => {
            let status = if matches!(q, Question::Stale) { "stale" } else { "cannot-measure" };
            return Ok(vec![Section::text(
                1,
                &json!({ "contract": ANSWER, "status": status, "problem": digest.to_string(), "notice": NOTICE })
                    .to_string(),
            )]);
        }
    };
    let out = c::solve(&problem, keep, work)?;
    let say = Say(&problem);
    let conflicts: Vec<Value> = (out.conflicts.iter())
        .map(|x| json!({ "limit": say.of(&x.of), "why": x.why.as_str(), "ids": x.names.iter().map(|n| say.name(n)).collect::<Vec<_>>(), "bestAndNeed": x.best_and_need, "witnesses": say.witnesses(&x.witnesses) }))
        .collect();
    let failing: Map<String, Value> = out.failing.iter().map(|(of, n)| (say.of(of), json!(n))).collect();
    let answer = json!({
        "contract": ANSWER, "status": out.status.as_str(), "problem": digest.to_string(), "unchanged": say.checked(&out.unchanged),
        "alternatives": out.alternatives.iter().map(|a| say.alternative(a)).collect::<Vec<_>>(), "leftOut": out.left_out,
        "conflicts": conflicts, "open": out.open.map(c::Open::as_str), "failing": failing, "effort": { "baseline": say.effort(&out.baseline), "search": say.effort(&out.search) }, "notice": NOTICE,
    });
    Ok(vec![Section::text(1, &answer.to_string())])
}

/// The second section is `{ problem, order: [{ id, moves }] }`, the layouts as a planner or a model prefers them.
pub fn confirm(f: &Frame, limits: &Limits, work: &mut Work) -> Result<Vec<Section>> {
    let (_, q) = question(f.section(QUESTION)?, limits)?;
    let problem = match q {
        Question::Ready { problem, .. } => problem,
        Question::Stale => return Err(Error::new(Code::Stale, "the scene has another revision")),
        Question::NoScale => return Err(Error::new(Code::UnitMismatch, "the scene has no scale")),
    };
    let v = parse(f.section(ORDER)?)?;
    let top = At { v: &v, what: "the ranking" }.object(&["problem", "order"])?;
    let asked = Digest::parse(top.at("problem")?.text()?)?;
    let gone = |a: &At| Error::new(Code::NotFound, format!("{} is not in this question", a.v));
    let mut chosen = Vec::new();
    for l in top.at("order")?.list()? {
        let f = l.object(&["id", "moves"])?;
        let mut moves = Vec::new();
        for m in f.at("moves")?.list()? {
            moves.push(if m.v.get("cue").is_some() {
                let m = m.object(&["cue", "ticks"])?;
                let (cue, ticks) = (m.at("cue")?, m.at("ticks")?);
                let by = ticks.v.as_i64().ok_or_else(|| ticks.bad("is no whole number"))?;
                Move::Shift { cue: problem.plan.cue(cue.text()?).ok_or_else(|| gone(&cue))?, by }
            } else {
                let m = m.object(&["object", "by"])?;
                let object = m.at("object")?;
                Move::Slide {
                    object: problem.plan.solid(object.text()?).ok_or_else(|| gone(&object))?,
                    by: m.at("by")?.numbers()?,
                }
            });
        }
        chosen.push((f.at("id")?.text()?.to_owned(), moves));
    }
    let say = Say(&problem);
    let order: Vec<Value> = c::confirm(&problem, &asked, &chosen, work)?.iter().map(|c| say.checked(c)).collect();
    Ok(vec![Section::text(
        1,
        &json!({ "contract": ANSWER, "problem": problem.digest.to_string(), "order": order, "notice": NOTICE })
            .to_string(),
    )])
}

const FACTS: &str = "sceno.native.plan-facts/v1";
/// The question is `{ scene, revision, body }`. `body` is null if only the plan itself is wanted.
pub fn facts(f: &Frame, limits: &Limits, work: &mut Work) -> Result<Vec<Section>> {
    let s = f.section(QUESTION)?;
    let digest = Digest::of(&s.bytes);
    let v = parse(s)?;
    let top = At { v: &v, what: "the question" }.object(&["scene", "revision", "body"])?;
    let body = top.at("body")?.or_null(|b| body(*b))?;
    let asked = top.at("revision")?.whole()?;
    let plan = match plan_of(top.at("scene")?, asked, digest, limits)? {
        Read::Plan(plan) => plan,
        other => {
            let status = if matches!(other, Read::Stale) { "stale" } else { "cannot-measure" };
            let answer =
                json!({ "contract": FACTS, "status": status, "question": digest.to_string(), "notice": NOTICE });
            return Ok(vec![Section::text(1, &answer.to_string())]);
        }
    };
    let found = c::facts(&plan, body.as_ref(), work)?;
    let room = |r: &u32| plan.name(Name::Room(*r));
    let numbered = |n: usize| 0..n as u32;
    let rooms: Vec<Value> = (numbered(found.rooms.len()).zip(&found.rooms))
        .map(|(i, r)| json!({ "id": room(&i), "min": r.min, "max": r.max, "areaM2": r.area, "portals": r.doors.iter().map(|d| plan.name(Name::Portal(*d))).collect::<Vec<_>>() }))
        .collect();
    let portals: Vec<Value> = (numbered(found.doors.len()).zip(&found.doors))
        .map(|(i, d)| json!({ "id": plan.name(Name::Portal(i)), "centre": d.centre, "widthM": d.width }))
        .collect();
    let solids: Vec<Value> = (numbered(found.solids.len()).zip(&found.solids))
        .map(|(i, s)| json!({ "id": plan.name(Name::Solid(i)), "min": s.min, "max": s.max, "rooms": s.rooms.iter().map(room).collect::<Vec<_>>(), "inside": s.inside }))
        .collect();
    let routes: Vec<Value> = (numbered(found.routes.len()).zip(&found.routes))
        .map(|(i, r)| {
            let clearance = r.clearance.as_ref().map(|c| json!({ "answer": c.answer.as_str(), "witnesses": witnesses(&plan, &c.witnesses), "unknowns": unknowns(&plan, &c.unknowns) }));
            json!({ "id": plan.name(Name::Route(i)), "lengthM": r.length, "rooms": r.rooms.iter().map(|x| x.iter().map(room).collect::<Vec<_>>()).collect::<Vec<_>>(), "joined": r.joined, "clearance": clearance })
        })
        .collect();
    let answer = json!({
        "contract": FACTS, "status": "facts", "question": digest.to_string(), "scene": plan.key().scene, "revision": plan.key().revision, "units": "m",
        "rooms": rooms, "portals": portals, "solids": solids, "routes": routes, "notice": NOTICE,
    });
    Ok(vec![Section::text(1, &answer.to_string())])
}
