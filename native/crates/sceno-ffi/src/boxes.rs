//! Boxes and questions about them as columns. See docs/native/interface.md.

use crate::frame::{Frame, Section, f64s, rows, u32_section, u32s};
use crate::ops::twice;
use sceno_geometry::{Aabb, Sweep};
use sceno_spatial::*;
use sceno_types::*;

const BOXES: u32 = 1;
const LAYERS: u32 = 2;
const KINDS: u32 = 3;
const NUMBERS: u32 = 4;
const NONE: u32 = u32::MAX;

fn three(x: &[f64], i: usize) -> P3 {
    [x[i], x[i + 1], x[i + 2]]
}
/// The index over the boxes in this frame.
pub fn index(f: &Frame, limits: &Limits, work: &mut Work) -> Result<BoxIndex> {
    let (numbers, layers) = (f64s(f.section(BOXES)?)?, u32s(f.section(LAYERS)?)?);
    let boxes = rows::<_, 6>(&numbers, BOXES)?.iter().map(|b| Aabb { min: three(b, 0), max: three(b, 3) }).collect();
    // One request is one content, so there is nothing that could be stale.
    let none = Digest([0; 32]);
    let key = SceneKey { project: String::new(), scene: String::new(), revision: 0, digest: none };
    BoxIndex::build(boxes, layers, Stamp { key, view: none }, limits, work)
}
/// The questions in this frame, asked about its own boxes or about an index that is already there.
pub fn ask(f: &Frame, held: Option<&BoxIndex>, limits: &Limits, work: &mut Work) -> Result<Vec<Section>> {
    let own;
    let index = match held {
        Some(_) if f.find(BOXES).is_some() || f.find(LAYERS).is_some() => return Err(twice()),
        Some(held) => held,
        None => {
            own = index(f, limits, work)?;
            &own
        }
    };
    let (kinds, numbers) = (u32s(f.section(KINDS)?)?, f64s(f.section(NUMBERS)?)?);
    let (kinds, numbers) = (rows::<_, 4>(&kinds, KINDS)?, rows::<_, 10>(&numbers, NUMBERS)?);
    if kinds.len() != numbers.len() {
        return Err(Error::malformed(format!("{} kinds and {} rows of numbers", kinds.len(), numbers.len())));
    }
    let mut questions = reserve(kinds.len(), "questions")?;
    for (&[kind, layers, except, k], n) in kinds.iter().zip(numbers) {
        let filter = Filter { layers, except: (except != NONE).then_some(except) };
        let (own, k) = (Aabb { min: three(n, 0), max: three(n, 3) }, k as usize);
        questions.push(match kind {
            1 => Question::Overlap { with: own, filter },
            2 => Question::Nearest { to: own, k, far: n[9], filter },
            3 => Question::First { by: Sweep::new(own, three(n, 6), n[9])?, k, filter },
            n => return Err(Error::new(Code::Unsupported, format!("there is no question {n}"))),
        });
    }
    let (found, ends) = index.ask(index.stamp(), &questions, limits, work)?;
    let items: Vec<u32> = found.iter().flat_map(|f| [f.item, u32::from(f.touching)]).collect();
    let values: Vec<f64> = found.iter().map(|f| f.value).collect();
    Ok(vec![u32_section(1, &ends), u32_section(2, &items), Section::f64s(3, &values)])
}
