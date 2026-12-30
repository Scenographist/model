use crate::check::{Checked, Checker, Failure, Of, TOLERANCE_M, Why};
use crate::plan::{Name, Plan};
use crate::problem::{Freedom, Goal, GoalKind, LimitKind, Move, Problem, id_of, round, tidy};
use crate::prove::{Conflict, conflicts};
use sceno_geometry::polygon::distance;
use sceno_types::{Code, Digest, Error, Limits, P2, Result, Work};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    /// At least one permitted layout was found.
    Alternatives,
    /// Proved: nothing that may change can meet the limits.
    Infeasible,
    /// The tries ran out. A layout may still exist.
    Exhausted,
}
impl Status {
    pub const fn as_str(self) -> &'static str {
        match self {
            Status::Alternatives => "alternatives",
            Status::Infeasible => "infeasible",
            Status::Exhausted => "exhausted",
        }
    }
}
/// Why a search ended without a layout and without a proof. None of these says that there is no layout.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Open {
    /// At least one layout broke no rule for sure, but something in it cannot be measured. To measure it can decide.
    Unmeasured,
    /// Every place of the grid surely breaks a rule. Between those places nothing was proved. More tries on this grid
    /// change nothing; a finer grid or a wider freedom can.
    GridTried,
    /// The tries ran out before the grid did.
    Budget,
}
impl Open {
    pub const fn as_str(self) -> &'static str {
        match self {
            Open::Unmeasured => "unmeasured",
            Open::GridTried => "grid-tried",
            Open::Budget => "budget",
        }
    }
}
#[derive(Clone, Debug, PartialEq)]
pub struct Alternative {
    pub layout: Checked,
    /// Weighted loss, lower is better. It orders layouts and means nothing by itself.
    pub loss: f64,
    /// Against leaving all as it is, by goal. `None` if that cannot be measured. Above zero is better.
    pub gain: Vec<Option<f64>>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Effort {
    pub tried: u32,
    pub permitted: u32,
    pub best_loss: Option<f64>,
    /// Every place of the grid was tried, so `best_loss` is the best on that grid.
    pub complete: bool,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Outcome {
    pub status: Status,
    pub problem: Digest,
    pub unchanged: Checked,
    /// Those that no other one beats on every goal, best loss first, then by id.
    pub alternatives: Vec<Alternative>,
    /// How many more there were than the caller wanted.
    pub left_out: usize,
    pub conflicts: Vec<Conflict>,
    /// For [`Status::Exhausted`] only.
    pub open: Option<Open>,
    /// For a search that ran out: how many layouts failed each rule.
    pub failing: BTreeMap<Of, u32>,
    pub baseline: Effort,
    pub search: Effort,
    /// Contact proposals consume unused grid allowance. They do not form part of the lattice evidence.
    pub contacts: Effort,
}

fn loss_of(g: &Goal, v: f64) -> f64 {
    if matches!(g.kind, GoalKind::VisibleShare { .. }) { 1.0 - v } else { v }
}
fn loss(goals: &[Goal], c: &Checked) -> f64 {
    let value = |v: &Option<f64>| v.unwrap_or(f64::INFINITY);
    goals
        .iter()
        .zip(&c.values)
        .fold(0.0, |s, (g, v)| if g.weight == 0.0 { s } else { s + g.weight * loss_of(g, value(v)) / g.scale })
}
fn better(g: &Goal, from: f64, to: f64) -> f64 {
    loss_of(g, from) - loss_of(g, to)
}
const TIE: f64 = 1e-9;
const MAX_CONTACT_BODIES: usize = 64;
const MAX_CONTACT_AXIS: usize = 8;
const MAX_CONTACT_TRIES: u32 = 16;
/// `a` is as good as `b` on every goal and better by more than the tie tolerance on one.
pub fn dominates(goals: &[Goal], a: &[Option<f64>], b: &[Option<f64>]) -> bool {
    let mut more = false;
    for ((g, a), b) in goals.iter().zip(a).zip(b) {
        let (Some(a), Some(b)) = (a, b) else { return false };
        let d = better(g, *b, *a);
        if d < 0.0 {
            return false;
        }
        more |= d > TIE;
    }
    more
}

/// SplitMix32, as in `src/spatial/alternatives`.
struct Stream(u32);
impl Stream {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9);
        let mut z = self.0;
        z = (z ^ (z >> 16)).wrapping_mul(0x21f0_aaad);
        z = (z ^ (z >> 15)).wrapping_mul(0x735a_2d97);
        f64::from(z ^ (z >> 15)) / 4_294_967_296.0
    }
}

/// How far one thing may go, as changes. The exact zone is checked later.
#[derive(Clone, Copy, Debug)]
enum Range {
    Slide { object: u32, lo: P2, hi: P2, reach: f64, from: P2 },
    Shift { cue: u32, start: u64, lo: u64, hi: u64 },
}
impl Range {
    fn of(problem: &Problem, f: &Freedom, clip_limits: bool) -> Option<Range> {
        match f {
            Freedom::Slide { object, zone, max_move } => {
                let o = &problem.plan.bodies[*object as usize].outline;
                let c = o.centre();
                let half = [0, 1].map(|k| o.points().iter().fold(0.0f64, |m, p| m.max((p[k] - c[k]).abs())));
                let mut lo = [0, 1].map(|k| (zone.min[k] + half[k]).max(c[k] - max_move));
                let mut hi = [0, 1].map(|k| (zone.max[k] - half[k]).min(c[k] + max_move));
                // A place outside the box around a zone that is asked for is never permitted, so no try is spent there.
                for l in &problem.limits {
                    let LimitKind::Zone { object: o2, zone } = &l.kind else { continue };
                    let [a, b] = [0, 1].map(|k| (zone.min[k] - (o.min[k] - c[k]), zone.max[k] - (o.max[k] - c[k])));
                    let (l2, h2) = ([lo[0].max(a.0), lo[1].max(b.0)], [hi[0].min(a.1), hi[1].min(b.1)]);
                    if clip_limits && o2 == object && l2[0] <= h2[0] && l2[1] <= h2[1] {
                        (lo, hi) = (l2, h2);
                    }
                }
                Some(Range::Slide { object: *object, lo, hi, reach: *max_move, from: c })
            }
            Freedom::Shift { cue, earliest, latest } => {
                let start = problem.plan.input.cues[*cue as usize].start?;
                Some(Range::Shift { cue: *cue, start, lo: *earliest, hi: *latest })
            }
        }
    }
    fn stay(&self) -> Move {
        match *self {
            Range::Slide { object, .. } => Move::Slide { object, by: [0.0; 2] },
            Range::Shift { cue, .. } => Move::Shift { cue, by: 0 },
        }
    }
    /// No change first, then a grid of places, the smallest changes first.
    fn grid(&self, n: u32) -> Vec<Move> {
        let mut out = vec![self.stay()];
        let at = |lo: f64, hi: f64, i: u32| lo + (hi - lo) * f64::from(i) / f64::from(n - 1);
        match *self {
            Range::Slide { object, lo, hi, reach, from } => {
                let place = |i: u32| [at(lo[0], hi[0], i % n) - from[0], at(lo[1], hi[1], i / n) - from[1]];
                let mut all: Vec<(f64, P2)> = (0..n * n)
                    .map(place)
                    .map(|by| (distance(by, [0.0; 2]), by))
                    .filter(|m| m.0 <= reach + TOLERANCE_M && m.0 > 1e-9)
                    .collect();
                all.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1[0].total_cmp(&b.1[0])).then(a.1[1].total_cmp(&b.1[1])));
                out.extend(all.into_iter().map(|(_, by)| Move::Slide { object, by }));
            }
            Range::Shift { cue, start, lo, hi } => {
                let tick = |i: u32| lo + ((u128::from(hi - lo) * u128::from(i)) / u128::from(n - 1)) as u64;
                let mut all: Vec<i64> = (0..n).map(|i| tick(i) as i64 - start as i64).filter(|b| *b != 0).collect();
                all.sort_by_key(|b| (b.unsigned_abs(), *b));
                all.dedup();
                out.extend(all.into_iter().map(|by| Move::Shift { cue, by }));
            }
        }
        out
    }
    /// Somewhere: anywhere it may go, or near `now`.
    fn pick(&self, near: Option<(&[Move], f64)>, next: &mut Stream) -> Move {
        let place = |lo: f64, hi: f64, now: Option<f64>, u: f64| match (near, now) {
            (Some((_, spread)), now) => (now.unwrap_or(0.0) + (u * 2.0 - 1.0) * spread * (hi - lo)).max(lo).min(hi),
            _ => lo + u * (hi - lo),
        };
        match *self {
            Range::Slide { object, lo, hi, from, .. } => {
                let now = near.and_then(|(b, _)| {
                    b.iter().find_map(|m| {
                        if let Move::Slide { object: o, by } = m { (*o == object).then_some(*by) } else { None }
                    })
                });
                Move::Slide {
                    object,
                    by: [0, 1].map(|k| place(lo[k] - from[k], hi[k] - from[k], now.map(|n| n[k]), next.next())),
                }
            }
            Range::Shift { cue, start, lo, hi } => {
                let now = near.and_then(|(b, _)| {
                    b.iter().find_map(|m| {
                        if let Move::Shift { cue: c, by } = m { (*c == cue).then_some(*by as f64) } else { None }
                    })
                });
                let (a, b) = (lo as i64 - start as i64, hi as i64 - start as i64);
                Move::Shift { cue, by: (round(place(a as f64, b as f64, now, next.next())) as i64).clamp(a, b) }
            }
        }
    }

    /// Points on the clipped zone boundary and against fixed bodies. These are proposals for the checker.
    fn contacts(&self, plan: &Plan, work: &mut Work) -> Result<Vec<Move>> {
        let Self::Slide { object, lo, hi, from, reach } = *self else { return Ok(Vec::new()) };
        let outline = &plan.bodies[object as usize].outline;
        work.take((plan.bodies.len() * 4 + MAX_CONTACT_AXIS * MAX_CONTACT_AXIS) as u64)?;
        let along = |axis: usize| {
            let near = lo[axis] - from[axis];
            let far = hi[axis] - from[axis];
            let mut values = vec![near, far];
            if near <= 0.0 && 0.0 <= far {
                values.push(0.0);
            }
            let mut edges = plan
                .bodies
                .iter()
                .enumerate()
                .filter(|(index, _)| *index != object as usize)
                .flat_map(|(_, body)| {
                    [body.outline.min[axis] - outline.max[axis], body.outline.max[axis] - outline.min[axis]]
                })
                .filter(|value| near - TOLERANCE_M <= *value && *value <= far + TOLERANCE_M)
                .collect::<Vec<_>>();
            edges.sort_by(|a, b| a.abs().total_cmp(&b.abs()).then(a.total_cmp(b)));
            edges.dedup();
            values.extend(
                edges
                    .into_iter()
                    .filter(|value| ![near, far, 0.0].contains(value))
                    .take(MAX_CONTACT_AXIS - values.len()),
            );
            values
        };
        let (xs, zs) = (along(0), along(1));
        let mut points = xs
            .iter()
            .flat_map(|x| zs.iter().map(|z| [*x, *z]))
            .filter_map(|by| {
                let d = distance(by, [0.0; 2]);
                (d > TIE && d <= reach + TOLERANCE_M).then_some((d, by))
            })
            .collect::<Vec<_>>();
        points.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1[0].total_cmp(&b.1[0])).then(a.1[1].total_cmp(&b.1[1])));
        Ok(points.into_iter().map(|(_, by)| Move::Slide { object, by }).collect())
    }
}
/// All combinations of the lists, those with small numbers first.
struct Grid {
    lists: Vec<Vec<Move>>,
    at: Vec<usize>,
    sum: usize,
}
impl Grid {
    fn next(&mut self) -> Option<Vec<Move>> {
        let k = self.lists.len();
        let most: usize = self.lists.iter().map(|l| l.len() - 1).sum();
        // The next combination with the same sum: one place up as far right as it goes, and the least that then fits.
        let up = (0..k - 1).rev().find(|i| {
            let used: usize = self.at[..=*i].iter().sum();
            self.at[*i] + 1 < self.lists[*i].len() && used < self.sum
        });
        let from = match up {
            Some(i) => {
                self.at[i] += 1;
                i + 1
            }
            None => {
                self.sum += 1;
                if self.sum > most {
                    return None;
                }
                0
            }
        };
        let mut rest = self.sum - self.at[..from].iter().sum::<usize>();
        for i in from..k {
            // The lists behind it take what they can.
            let behind: usize = self.lists[i + 1..].iter().map(|l| l.len() - 1).sum();
            self.at[i] = rest.saturating_sub(behind);
            rest -= self.at[i];
        }
        Some(self.at.iter().zip(&self.lists).map(|(i, l)| l[*i]).collect())
    }
}

/// Values of goals that a search keeps, 16 bytes each.
const MAX_VALUES: usize = 20_000_000;
struct Tried {
    layouts: Vec<Checked>,
    /// By id: the place in `layouts` of a permitted one, or how many rules another one broke.
    ids: BTreeMap<String, std::result::Result<usize, u32>>,
    failing: BTreeMap<Of, u32>,
    /// One layout broke no rule for sure.
    unmeasured: bool,
}
impl Tried {
    /// The witnesses of a permitted layout are dropped. Those that the answer gives are checked again for theirs.
    fn add(&mut self, mut c: Checked) -> Result<()> {
        if c.permitted() {
            Limits::check("values of all layouts", (self.layouts.len() + 1) * c.values.len(), MAX_VALUES)?;
            c.witnesses = vec![];
            self.ids.insert(c.id.clone(), Ok(self.layouts.len()));
            self.layouts.push(c);
            return Ok(());
        }
        self.unmeasured |= c.failures.iter().all(|f| f.why == Why::Unknown);
        self.ids.insert(c.id, Err(c.failures.len() as u32));
        let mut of: Vec<Of> = c.failures.iter().map(|f| f.of).collect();
        of.sort_unstable();
        of.dedup();
        of.into_iter().for_each(|o| *self.failing.entry(o).or_default() += 1);
        Ok(())
    }
}
/// The best so far: fewest broken rules, then least loss, then lowest id.
struct Best {
    broken: u32,
    loss: f64,
    id: String,
    moves: Vec<Move>,
}

/// Searches for permitted layouts. It gives at most `keep` of them. It proposes and never applies anything.
pub fn solve(problem: &Problem, keep: usize, work: &mut Work) -> Result<Outcome> {
    let mut checker = Checker::new(problem)?;
    let (goals, plan) = (&problem.goals, &problem.plan);
    let unchanged = checker.check(&[], work)?;
    let found = conflicts(problem, &mut checker, work)?;
    let mut out = Outcome {
        status: Status::Infeasible,
        problem: problem.digest,
        unchanged,
        alternatives: vec![],
        left_out: 0,
        conflicts: found,
        open: None,
        failing: BTreeMap::new(),
        baseline: Effort::default(),
        search: Effort::default(),
        contacts: Effort::default(),
    };
    if !out.conflicts.is_empty() {
        return Ok(out);
    }
    let ranges: Vec<Range> = problem.freedoms.iter().filter_map(|f| Range::of(problem, f, false)).collect();
    let mut tried = Tried { layouts: vec![], ids: BTreeMap::new(), failing: BTreeMap::new(), unmeasured: false };
    tried.add(out.unchanged.clone())?;
    let budget = problem.search.budget;
    let start = || {
        let loss = if out.unchanged.permitted() { loss(goals, &out.unchanged) } else { f64::INFINITY };
        Best { broken: out.unchanged.failures.len() as u32, loss, id: out.unchanged.id.clone(), moves: vec![] }
    };
    // The places of the grid are listed and sorted.
    for r in &ranges {
        let n = u64::from(problem.search.grid);
        work.take(if matches!(r, Range::Slide { .. }) { n * n } else { n })?;
    }
    // Each method pays for its own tries, though a layout that both propose is checked once.
    let mut run = |tried: &mut Tried,
                   allowance: u32,
                   propose: &mut dyn FnMut(u32, &Best) -> Option<Vec<Move>>,
                   work: &mut Work|
     -> Result<Effort> {
        let (mut e, mut best, mut misses) = (Effort::default(), start(), 0);
        let mut own = HashSet::new();
        while e.tried < allowance && misses < 200 {
            work.tick()?;
            let Some(moves) = propose(e.tried, &best) else {
                e.complete = true;
                break;
            };
            let moves = tidy(plan, &moves);
            let id = id_of(plan, &moves);
            if moves.is_empty() || !own.insert(id.clone()) {
                misses += 1;
                continue;
            }
            misses = 0;
            if !tried.ids.contains_key(&id) {
                tried.add(checker.check(&moves, work)?)?;
            }
            e.tried += 1;
            let (broken, l) = match tried.ids.get(&id) {
                Some(Ok(i)) => (0, loss(goals, &tried.layouts[*i])),
                Some(Err(n)) => (*n, f64::INFINITY),
                None => continue,
            };
            if broken == 0 {
                e.permitted += 1;
                e.best_loss = Some(e.best_loss.map_or(l, |b: f64| if l < b { l } else { b }));
            }
            if (broken, l, &id) < (best.broken, best.loss, &best.id) {
                best = Best { broken, loss: l, id, moves };
            }
        }
        Ok(e)
    };
    if !ranges.is_empty() {
        // Four long lists have more places than the budget can reach, so the ends of the lists are not needed.
        let lists: Vec<Vec<Move>> = ranges.iter().map(|r| r.grid(problem.search.grid)).collect();
        let mut grid = Grid { at: vec![0; lists.len()], lists, sum: 0 };
        out.baseline = run(&mut tried, budget, &mut |_, _| grid.next(), work)?;
        // Keep the original lattice and the original search when it already found a permitted layout.
        // If neither the unchanged layout nor the lattice works, focus the same random-search budget on the requested zones.
        let search_ranges: Vec<Range> = if out.baseline.permitted == 0 && !out.unchanged.permitted() {
            problem.freedoms.iter().filter_map(|f| Range::of(problem, f, true)).collect()
        } else {
            ranges
        };
        let mut next = Stream(problem.search.seed);
        out.search = run(
            &mut tried,
            budget,
            &mut |tried, best| {
                // Half looks anywhere. Half looks near the best so far, closer and closer.
                let spread = 0.5 * libm::pow(0.05, f64::from(tried) / f64::from(budget));
                let near = (tried % 2 == 1).then_some((best.moves.as_slice(), spread));
                Some(search_ranges.iter().map(|r| r.pick(near, &mut next)).collect())
            },
            work,
        )?;

        // After an exhausted one-object search, spend unused grid checks on bounded contact proposals.
        // This leaves every previously feasible answer and the random-search budget intact.
        let remaining = (budget - out.baseline.tried).min(MAX_CONTACT_TRIES);
        if tried.layouts.is_empty()
            && out.baseline.complete
            && remaining != 0
            && plan.bodies.len() <= MAX_CONTACT_BODIES
            && let [r @ Range::Slide { object, .. }] = search_ranges.as_slice()
            && problem
                .limits
                .iter()
                .any(|limit| matches!(limit.kind, LimitKind::Zone { object: id, .. } if id == *object))
        {
            let mut proposals = r
                .contacts(plan, work)?
                .into_iter()
                .map(|m| vec![m])
                .filter(|moves| !tried.ids.contains_key(&id_of(plan, &tidy(plan, moves))))
                .collect::<Vec<_>>()
                .into_iter();
            out.contacts = run(&mut tried, remaining, &mut |_, _| proposals.next(), work)?;
        }
    }
    if tried.layouts.is_empty() {
        (out.status, out.failing) = (Status::Exhausted, tried.failing);
        out.open = Some(if tried.unmeasured {
            Open::Unmeasured
            // If nothing may change, a sure no is a proof, so there is always a grid here.
        } else if out.baseline.complete {
            Open::GridTried
        } else {
            Open::Budget
        });
        return Ok(out);
    }
    out.status = Status::Alternatives;
    let stays = out.unchanged.permitted();
    let gain = |c: &Checked| -> Vec<Option<f64>> {
        goals
            .iter()
            .zip(out.unchanged.values.iter().zip(&c.values))
            .map(|(g, (a, b))| a.zip(*b).map(|(a, b)| better(g, a, b)))
            .collect()
    };
    // A change that changes no goal is not worth making.
    let worth = |c: &Checked| c.moves.is_empty() || !stays || gain(c).iter().any(|g| g.is_some_and(|g| g.abs() > TIE));
    let mut all: Vec<(f64, Checked)> = tried.layouts.into_iter().filter(worth).map(|c| (loss(goals, &c), c)).collect();
    all.sort_by(|a, b| round(a.0 / TIE).total_cmp(&round(b.0 / TIE)).then_with(|| a.1.id.cmp(&b.1.id)));
    // One that beats another on every goal has no greater loss, so it stands before it, but for ties.
    let mut front: Vec<(f64, Checked)> = Vec::new();
    for c in all {
        work.take(front.len() as u64)?;
        if !front.iter().any(|o| dominates(goals, &o.1.values, &c.1.values)) {
            front.push(c);
        }
    }
    let beaten: Vec<bool> = (0..front.len())
        .map(|i| {
            let ties = front[i + 1..].iter().take_while(|o| o.0 - front[i].0 <= 4.0 * TIE * (1.0 + front[i].0.abs()));
            ties.into_iter().any(|o| dominates(goals, &o.1.values, &front[i].1.values))
        })
        .collect();
    let mut kept: Vec<Alternative> = Vec::new();
    for ((l, c), _) in front.into_iter().zip(beaten).filter(|(_, b)| !b) {
        if kept.len() < keep {
            kept.push(Alternative { loss: l, gain: gain(&c), layout: checker.check(&c.moves, work)? });
        } else {
            out.left_out += 1;
        }
    }
    out.alternatives = kept;
    Ok(out)
}

/// For a planner or a model that ranks: takes back layouts in the order that it prefers, and checks each one again.
///
/// A ranking may leave layouts out. It may not bring in one that is not permitted, name one twice, or give an id
/// that does not belong to its moves. One such entry refuses the whole ranking.
pub fn confirm(
    problem: &Problem,
    asked: &Digest,
    chosen: &[(String, Vec<Move>)],
    work: &mut Work,
) -> Result<Vec<Checked>> {
    if *asked != problem.digest {
        return Err(Error::new(Code::Stale, "the ranking is about another question"));
    }
    if chosen.len() > Problem::MAX_BUDGET as usize {
        return Err(Error::new(Code::LimitExceeded, "more layouts than a search can give"));
    }
    let mut checker = Checker::new(problem)?;
    let (mut seen, mut out) = (HashSet::new(), Vec::with_capacity(chosen.len()));
    for (id, moves) in chosen {
        let known = |m: &Move| {
            let n = match m {
                Move::Slide { object, .. } => Name::Solid(*object),
                Move::Shift { cue, .. } => Name::Cue(*cue),
            };
            problem.freedoms.iter().any(|f| f.name() == n)
        };
        let twice = |m: &[Move]| {
            (0..m.len()).any(|i| {
                m[..i]
                    .iter()
                    .any(|o| std::mem::discriminant(o) == std::mem::discriminant(&m[i]) && same_thing(o, &m[i]))
            })
        };
        if twice(moves) || !moves.iter().all(known) || id_of(&problem.plan, &tidy(&problem.plan, moves)) != *id {
            return Err(Error::new(Code::NotFound, format!("{id:?} is no layout of this question")));
        }
        if !seen.insert(id) {
            return Err(Error::malformed(format!("{id} is there twice")));
        }
        let c = checker.check(moves, work)?;
        if !c.permitted() {
            let why = |f: &Failure| format!("{} ({})", problem.rule(&f.of), f.why.as_str());
            let why = c.failures.iter().map(why).collect::<Vec<_>>().join(", ");
            return Err(Error::new(Code::NotFound, format!("{id} is not permitted: {why}")));
        }
        out.push(c);
    }
    Ok(out)
}
fn same_thing(a: &Move, b: &Move) -> bool {
    match (a, b) {
        (Move::Slide { object: a, .. }, Move::Slide { object: b, .. }) => a == b,
        (Move::Shift { cue: a, .. }, Move::Shift { cue: b, .. }) => a == b,
        _ => false,
    }
}
