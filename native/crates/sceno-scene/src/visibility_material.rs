//! Is a straight line free to see along? Boxes say what the line meets, and statements say what light does there.
//!
//! Two questions that are easily mixed up stay apart. What light does with a thing comes from a statement about it or
//! its material, with a source. That a thing is in the way of a body follows from its box alone: nothing here is read
//! by a gap, a sweep or a route, so a pane that is seen through still stops whoever walks into it.
//!
//! Without a statement that counts, the answer is unknown. A name, a picture or the opacity it is drawn with is none.

use crate::query::{Crossing, LINE, crossing, inside};
use crate::scene::{Link, Scene};
use sceno_geometry::{Aabb, Obb};
use sceno_types::{Code, Digest, Error, Limits, P3, Result, SceneKey, Work, check_point};
use std::collections::BTreeMap;

/// Cosine of 80 degrees. Flatter to a pane than this, light is mostly thrown back: near 40 % at each side of plain
/// glass, and all of it in the end.
const FLAT: f64 = 0.173_648_177_666_930_33;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Optics {
    Clear,
    Opaque,
    /// Lets light through, and no picture.
    Frosted,
    /// A mirror, or a pane that is one from one side.
    Reflective,
    /// Somebody looked, and could not say.
    Unknown,
}
/// Where a statement comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Basis {
    /// Somebody who is responsible for the scene wrote it down as a property.
    Authored,
    Measured,
    /// Read out of a name.
    Name,
    /// Seen in a reference picture.
    Picture,
    /// The opacity that it is drawn with.
    Drawn,
}
impl Basis {
    pub const fn counts(self) -> bool {
        matches!(self, Basis::Authored | Basis::Measured)
    }
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum About {
    Object(String),
    /// Every object that has this material in this revision.
    Material(String),
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Statement {
    pub about: About,
    pub optics: Optics,
    pub basis: Basis,
    /// The record that says so.
    pub record: String,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Line {
    pub from: P3,
    pub to: P3,
    /// Who looks and what is looked at. Their own boxes hide nothing.
    pub ends: Vec<String>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// This one line is free. It says nothing about the rest of an object.
    Visible,
    Occluded,
    Unknown,
}
/// Why a box on the line leaves the answer open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// Something was left out for this reader.
    Withheld,
    /// Its box is no measurement, or it is sheared.
    Shape,
    /// The line passes within 10 nm of its surface.
    Grazes,
    NoStatement,
    /// There are only statements that count for nothing.
    Weak,
    /// Two statements that count say different things.
    Contradicted,
    /// Frosted, a mirror, or said to be unknown.
    NotClear,
    /// Clear, and an angle of more than 80 degrees to the pane.
    Flat,
    /// Clear, and inside or against another clear thing. Two panes that stand apart are not this.
    Layered,
    /// It is said to be opaque, and one end of the line is in it. So its box is not what it is.
    EndInside,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Occupies {
    /// It stops a body, whatever light does.
    Solid,
    Unknown,
}
/// A box that the line meets.
#[derive(Clone, Debug, PartialEq)]
pub struct Met {
    pub id: String,
    /// Metres from the start of the line. Both are 0 and the whole length where the shape is not known.
    pub enter: f64,
    pub leave: f64,
    /// What the statements that count say, if they agree.
    pub optics: Option<Optics>,
    pub occupies: Occupies,
    pub why: Option<Why>,
    /// Places in the list of statements, of all that are about it.
    pub statements: Vec<u32>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Sight {
    pub verdict: Verdict,
    /// Nearest first, and up to the first one that surely hides what is behind it.
    pub met: Vec<Met>,
    /// Whether nothing was left out for this reader.
    pub complete: bool,
}

/// Where a line is in a box, and how square it stands to the sides it goes through.
struct Span {
    sure: Crossing,
    enter: f64,
    leave: f64,
    /// The least cosine between the line and a side that it goes through.
    square: f64,
    /// One end of the line is inside.
    ends_inside: bool,
}
fn span(from: &P3, way: &P3, length: f64, b: &Obb) -> Option<Span> {
    let (sure, enter) = crossing(from, way, b)?;
    let to = [0, 1, 2].map(|k| from[k] + way[k]);
    let within = |p: &P3| {
        let q = inside(b, p);
        (0..3).all(|k| q[k].abs() < b.half[k] - LINE)
    };
    let (starts, stops) = (within(from), within(&to));
    let start = inside(b, from);
    let along = [0, 1, 2].map(|k| (0..3).map(|r| b.rotation[r][k] * way[r]).sum::<f64>());
    // Metres from the start to where it comes in and goes out, for each pair of sides that it is not along.
    let sides = [0, 1, 2].map(|k| {
        let side = b.half[k] * along[k].signum();
        let at = |x: f64| (x - start[k]) / along[k] * length;
        (along[k].abs() > LINE).then(|| (at(-side), at(side), along[k].abs() / length))
    });
    let sides = sides.iter().flatten();
    // It is in the box after the last side that it comes in by, and until the first that it goes out by.
    let last = sides.clone().map(|s| s.0).fold(f64::NEG_INFINITY, f64::max);
    let first = sides.clone().map(|s| s.1).fold(f64::INFINITY, f64::min);
    // Through an edge it goes through two sides at once. A side that an end lies on counts as gone through.
    let passed = sides.flat_map(|(a, z, square)| {
        let through = (*a >= last - LINE && last >= -LINE, *z <= first + LINE && first <= length + LINE);
        (through.0 || through.1).then_some(*square)
    });
    let square = passed.fold(1.0, f64::min);
    let leave = first.min(length).max(enter);
    Some(Span { sure, enter, leave, square, ends_inside: starts || stops })
}

/// What all statements about one thing come to.
fn agreed(all: &[Statement], about: &[u32]) -> std::result::Result<Optics, Why> {
    let mut said = None;
    for s in about.iter().map(|i| &all[*i as usize]).filter(|s| s.basis.counts()) {
        if said.is_some_and(|o| o != s.optics) {
            return Err(Why::Contradicted);
        }
        said = Some(s.optics);
    }
    said.ok_or(if about.is_empty() { Why::NoStatement } else { Why::Weak })
}

impl Scene {
    /// Answers every line, or refuses all of them. The statements are about this revision, as the reader may see it.
    pub fn sight(
        &self,
        key: &SceneKey,
        view: &Digest,
        statements: &[Statement],
        lines: &[Line],
        limits: &Limits,
        work: &mut Work,
    ) -> Result<Vec<Sight>> {
        self.key().require(key)?;
        if self.view() != view {
            return Err(Error::new(Code::Stale, "the rights of this reader have changed"));
        }
        Limits::check("statements", statements.len(), limits.objects)?;
        Limits::check("lines", lines.len(), limits.objects)?;
        work.take((statements.len() + self.len()) as u64)?;
        let (mut objects, mut materials) = (BTreeMap::<u32, Vec<u32>>::new(), BTreeMap::<&str, Vec<u32>>::new());
        for (i, s) in statements.iter().enumerate() {
            let i = i as u32;
            match &s.about {
                About::Object(id) => objects.entry(self.number(id)?).or_default().push(i),
                About::Material(id) => materials.entry(id).or_default().push(i),
            }
        }
        let mut names = (0, 0);
        lines
            .iter()
            .enumerate()
            .map(|(n, line)| {
                check_point(&line.from, 2 * n)?;
                check_point(&line.to, 2 * n + 1)?;
                let ends = line.ends.iter().map(|id| self.number(id)).collect::<Result<Vec<_>>>()?;
                let sight = self.along(line, &ends, statements, &objects, &materials, work)?;
                names.0 += sight.met.iter().map(|m| 1 + m.statements.len()).sum::<usize>();
                names.1 += sight.met.iter().map(|m| m.id.len()).sum::<usize>();
                Limits::check("boxes on the lines", names.0, limits.results)?;
                Limits::check("bytes in the answers", names.1, limits.bytes)?;
                Ok(sight)
            })
            .collect()
    }

    fn along(
        &self,
        line: &Line,
        ends: &[u32],
        statements: &[Statement],
        objects: &BTreeMap<u32, Vec<u32>>,
        materials: &BTreeMap<&str, Vec<u32>>,
        work: &mut Work,
    ) -> Result<Sight> {
        let way = [0, 1, 2].map(|k| line.to[k] - line.from[k]);
        let length = way.iter().map(|x| x * x).sum::<f64>().sqrt();
        if length <= LINE {
            return Err(Error::malformed("both ends of a line are the same point"));
        }
        work.take(self.len() as u64)?;
        let reach = Aabb::of([&line.from, &line.to]).grow(LINE);
        let mut found: Vec<Met> = vec![];
        for (i, (o, bounds)) in self.objects().iter().zip(self.bounds()).enumerate() {
            let i = i as u32;
            if ends.contains(&i) || !o.visible || !bounds.is_some_and(|b| b.meets(&reach)) {
                continue;
            }
            work.tick()?;
            let shape = self.obb(i).ok().filter(|_| o.measured);
            let span = match &shape {
                Some(b) => match span(&line.from, &way, length, b) {
                    Some(s) => Some(s),
                    None => continue,
                },
                None => None,
            };
            let own = objects.get(&i).into_iter();
            let of = match &o.material {
                Link::To(m) => materials.get(m.as_str()),
                _ => None,
            };
            let about: Vec<u32> = own.chain(of).flatten().copied().collect();
            let said = if o.material == Link::Withheld { Err(Why::Withheld) } else { agreed(statements, &about) };
            let why = match (&span, said) {
                (None, _) => Some(Why::Shape),
                (Some(s), _) if s.sure == Crossing::Undecided => Some(Why::Grazes),
                (_, Err(why)) => Some(why),
                (Some(s), Ok(Optics::Opaque)) => s.ends_inside.then_some(Why::EndInside),
                (Some(s), Ok(Optics::Clear)) => (s.square < FLAT).then_some(Why::Flat),
                (_, Ok(_)) => Some(Why::NotClear),
            };
            let (enter, leave) = span.map_or((0.0, length), |s| (s.enter, s.leave));
            let occupies = if shape.is_some() { Occupies::Solid } else { Occupies::Unknown };
            found.push(Met { id: o.id.clone(), enter, leave, optics: said.ok(), occupies, why, statements: about });
        }
        // Objects are in the order of their ids, and this keeps the order of equals.
        found.sort_by(|a, b| a.enter.total_cmp(&b.enter));
        if let Some(wall) = found.iter().position(|m| m.optics == Some(Optics::Opaque) && m.why.is_none()) {
            found.truncate(wall + 1);
            return Ok(Sight { verdict: Verdict::Occluded, met: found, complete: !self.partial() });
        }
        let clear = |m: &Met| m.optics == Some(Optics::Clear) && m.why.is_none();
        // The one that reaches farthest so far: a small one inside a large one is not next to it in the list.
        let (mut far, mut layered) = (None::<usize>, vec![]);
        for i in (0..found.len()).filter(|i| clear(&found[*i])) {
            if let Some(f) = far.filter(|f| found[i].enter <= found[*f].leave + LINE) {
                layered.extend([f, i]);
            }
            if far.is_none_or(|f| found[i].leave > found[f].leave) {
                far = Some(i);
            }
        }
        for i in layered {
            found[i].why = Some(Why::Layered);
        }
        let open = self.partial() || found.iter().any(|m| m.why.is_some());
        let verdict = if open { Verdict::Unknown } else { Verdict::Visible };
        Ok(Sight { verdict, met: found, complete: !self.partial() })
    }
}
