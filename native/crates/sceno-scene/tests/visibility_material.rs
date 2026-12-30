//! Expected values are counted by hand, or by whole numbers without rounding, or are the same scene seen another way.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_geometry::Placement;
use sceno_geometry::transform::{apply, rotation_xyz};
use sceno_scene::*;
use sceno_types::*;

fn key(revision: u64) -> SceneKey {
    SceneKey { project: "p".into(), scene: "s".into(), revision, digest: Digest::of(&revision.to_le_bytes()) }
}
fn sized(id: &str, position: P3, size: P3, material: &str) -> Object {
    Object {
        id: id.into(),
        parent: Link::None,
        kind: "box".into(),
        placement: Some(Placement { position, rotation: [0.0; 3], scale: [1.0; 3] }),
        size: Some(size),
        material: if material.is_empty() { Link::None } else { Link::To(material.into()) },
        visible: true,
        locked: false,
        measured: true,
    }
}
/// A sheet of 1 cm across the x axis.
fn pane(id: &str, x: f64, material: &str) -> Object {
    sized(id, [x, 0.0, 0.0], [0.01, 2.0, 2.0], material)
}
fn input(objects: Vec<Object>) -> SceneInput {
    SceneInput {
        key: key(1),
        view: Digest::of(b"reader"),
        partial: false,
        space: Space::World,
        objects,
        lights: vec![],
        cameras: vec![],
        cues: vec![],
        rules: vec![],
    }
}
fn build(i: SceneInput) -> Scene {
    Scene::build(i, &Limits::MAX, &mut Work::unbounded()).unwrap()
}
fn of(material: &str, optics: Optics, basis: Basis) -> Statement {
    Statement { about: About::Material(material.into()), optics, basis, record: format!("{material} record") }
}
fn on(object: &str, optics: Optics, basis: Basis) -> Statement {
    Statement { about: About::Object(object.into()), optics, basis, record: format!("{object} record") }
}
fn known() -> Vec<Statement> {
    vec![
        of("glass", Optics::Clear, Basis::Authored),
        of("steel", Optics::Opaque, Basis::Measured),
        of("milk", Optics::Frosted, Basis::Authored),
        of("mirror", Optics::Reflective, Basis::Authored),
    ]
}
fn line(from: P3, to: P3) -> Line {
    Line { from, to, ends: vec![] }
}
const FROM: P3 = [-5.0, 0.0, 0.0];
const TO: P3 = [5.0, 0.0, 0.0];
fn try_see(s: &Scene, st: &[Statement], l: Line) -> Result<Sight> {
    let (k, v) = (s.key().clone(), *s.view());
    s.sight(&k, &v, st, &[l], &Limits::MAX, &mut Work::unbounded()).map(|mut x| x.remove(0))
}
fn see(objects: Vec<Object>, st: &[Statement]) -> Sight {
    try_see(&build(input(objects)), st, line(FROM, TO)).unwrap()
}
fn told(s: &Sight) -> Vec<(&str, Option<Why>)> {
    s.met.iter().map(|m| (m.id.as_str(), m.why)).collect()
}

#[test]
fn a_clear_pane_is_seen_through_and_what_stands_behind_it_is_not() {
    let s = see(vec![pane("pane", 0.0, "glass")], &known());
    assert_eq!((s.verdict, told(&s)), (Verdict::Visible, vec![("pane", None)]));
    let m = &s.met[0];
    assert!((m.enter - 4.995).abs() < 1e-12 && (m.leave - 5.005).abs() < 1e-12);
    assert_eq!((m.optics, m.occupies, &m.statements[..]), (Some(Optics::Clear), Occupies::Solid, &[0][..]));
    // Two panes that stand apart, then a wall, then a third pane that nobody gets to see.
    let all = || {
        vec![
            pane("c", 3.0, "glass"),
            pane("wall", 2.0, "steel"),
            pane("b", 1.0, "glass"),
            pane("a", -1.0, "glass"),
            sized("beside", [0.0, 0.0, 9.0], [1.0; 3], "steel"),
        ]
    };
    let s = see(all(), &known());
    assert_eq!((s.verdict, told(&s)), (Verdict::Occluded, vec![("a", None), ("b", None), ("wall", None)]));
    let without = all().into_iter().filter(|o| o.id != "wall").collect();
    assert_eq!(see(without, &known()).verdict, Verdict::Visible);
}
#[test]
fn nothing_but_a_statement_that_counts_makes_a_thing_clear() {
    let one = |material: &str, st: &[Statement]| {
        let s = see(vec![pane("x", 0.0, material)], st);
        (s.verdict, s.met[0].why)
    };
    let unknown = |why| (Verdict::Unknown, Some(why));
    assert_eq!(one("glass", &[]), unknown(Why::NoStatement));
    assert_eq!(one("", &known()), unknown(Why::NoStatement));
    // The product's name of a material, a picture and the opacity in the drawing.
    for basis in [Basis::Name, Basis::Picture, Basis::Drawn] {
        assert_eq!(one("clear glass", &[of("clear glass", Optics::Clear, basis)]), unknown(Why::Weak));
        assert_eq!(one("steel", &[of("steel", Optics::Opaque, basis)]), unknown(Why::Weak));
        // It doesn't disturb one that counts either.
        assert_eq!(one("glass", &[known(), vec![of("glass", Optics::Opaque, basis)]].concat()).0, Verdict::Visible);
    }
    assert_eq!(one("milk", &known()), unknown(Why::NotClear));
    assert_eq!(one("mirror", &known()), unknown(Why::NotClear));
    assert_eq!(one("x", &[of("x", Optics::Unknown, Basis::Authored)]), unknown(Why::NotClear));
    let against = [known(), vec![on("x", Optics::Opaque, Basis::Measured)]].concat();
    assert_eq!(one("glass", &against), unknown(Why::Contradicted));
    assert_eq!(see(vec![pane("x", 0.0, "glass")], &against).met[0].statements, [4, 0], "both are named");
    assert_eq!(one("glass", &[known(), vec![on("x", Optics::Clear, Basis::Measured)]].concat()).0, Verdict::Visible);
    assert_eq!(one("", &[on("x", Optics::Clear, Basis::Authored)]).0, Verdict::Visible);
}
#[test]
fn a_wall_that_is_known_hides_whatever_else_is_not_known() {
    let doubtful = Object { measured: false, ..pane("drawn", -3.0, "glass") };
    let s = see(vec![doubtful, pane("wall", 2.0, "steel"), pane("later", 3.0, "")], &known());
    assert_eq!((s.verdict, told(&s)), (Verdict::Occluded, vec![("drawn", Some(Why::Shape)), ("wall", None)]));
    assert_eq!(s.met[0].occupies, Occupies::Unknown);
    let s = see(vec![pane("milk", -3.0, "milk"), pane("glass", 2.0, "glass")], &known());
    assert_eq!((s.verdict, told(&s)), (Verdict::Unknown, vec![("milk", Some(Why::NotClear)), ("glass", None)]));
}
#[test]
fn what_nearly_touches_what_is_layered_and_what_is_flat_stays_open() {
    // 1 nm above, in and below the edge of the pane, which ends at y = 1.
    let at = |y: f64, material: &str| {
        let s = build(input(vec![pane("x", 0.0, material)]));
        try_see(&s, &known(), line([-5.0, y, 0.0], [5.0, y, 0.0])).unwrap()
    };
    for material in ["glass", "steel"] {
        for y in [1.0 - 1e-9, 1.0, 1.0 + 1e-9] {
            assert_eq!(
                (at(y, material).verdict, told(&at(y, material))),
                (Verdict::Unknown, vec![("x", Some(Why::Grazes))])
            );
        }
        assert!(at(1.0 + 1e-7, material).met.is_empty());
    }
    assert_eq!(
        (at(1.0 - 1e-7, "glass").verdict, at(1.0 - 1e-7, "steel").verdict),
        (Verdict::Visible, Verdict::Occluded)
    );
    // Two panes against each other, and one in a clear block. A gap of 1 mm is a gap.
    for (x, open) in [(0.01, true), (0.005, true), (0.011, false)] {
        let s = see(vec![pane("a", 0.0, "glass"), pane("b", x, "glass")], &known());
        let why = open.then_some(Why::Layered);
        assert_eq!(told(&s), [("a", why), ("b", why)], "{x}");
        assert_eq!(s.verdict == Verdict::Visible, !open);
    }
    let block = sized("block", [0.0; 3], [4.0; 3], "glass");
    let s = see(vec![block, pane("a", -1.0, "glass"), pane("b", 1.0, "glass")], &known());
    assert_eq!(told(&s), ["block", "a", "b"].map(|n| (n, Some(Why::Layered))));
    // 79 and 81 degrees to the pane.
    for (degrees, free) in [(79.0f64, true), (81.0, false)] {
        let s = build(input(vec![sized("x", [0.0; 3], [0.01, 9.0, 9.0], "glass")]));
        let y = degrees.to_radians().tan() * 0.3;
        let s = try_see(&s, &known(), line([-0.3, -y, 0.0], [0.3, y, 0.0])).unwrap();
        assert_eq!((s.verdict == Verdict::Visible, s.met[0].why), (free, (!free).then_some(Why::Flat)));
    }
}
#[test]
fn an_end_in_a_box() {
    // A thing in a glass case, and a camera in one.
    let case = |material| build(input(vec![sized("case", TO, [2.0; 3], material)]));
    for l in [line(FROM, TO), line(TO, FROM)] {
        assert_eq!(try_see(&case("glass"), &known(), l.clone()).unwrap().verdict, Verdict::Visible);
        // What is said to be solid cannot have somebody in it, so its box is not what it is.
        let s = try_see(&case("steel"), &known(), l.clone()).unwrap();
        assert_eq!((s.verdict, told(&s)), (Verdict::Unknown, vec![("case", Some(Why::EndInside))]));
        // Whoever looks, or is looked at, hides nothing.
        let s = try_see(&case("steel"), &known(), Line { ends: vec!["case".into()], ..l }).unwrap();
        assert_eq!((s.verdict, s.met.len()), (Verdict::Visible, 0));
    }
}
#[test]
fn what_a_reader_may_not_see_is_never_called_free() {
    let partial = SceneInput { partial: true, ..input(vec![pane("a", 0.0, "glass")]) };
    let s = try_see(&build(partial), &known(), line(FROM, TO)).unwrap();
    assert_eq!((s.verdict, s.complete, told(&s)), (Verdict::Unknown, false, vec![("a", None)]));
    let partial = SceneInput { partial: true, ..input(vec![pane("a", 0.0, "steel")]) };
    assert_eq!(try_see(&build(partial), &known(), line(FROM, TO)).unwrap().verdict, Verdict::Occluded);
    let hidden = Object { material: Link::Withheld, ..pane("a", 0.0, "") };
    let st = [on("a", Optics::Clear, Basis::Authored)];
    assert_eq!(told(&see(vec![hidden], &st)), [("a", Some(Why::Withheld))]);
    // Not drawn, and without a size.
    let none =
        vec![Object { visible: false, ..pane("a", 0.0, "steel") }, Object { size: None, ..pane("b", 0.0, "steel") }];
    assert_eq!(see(none, &known()).verdict, Verdict::Visible);
}
#[test]
fn another_revision_other_rights_and_wrong_input_are_refused() {
    let s = build(input(vec![pane("a", 0.0, "glass")]));
    let ask = |k: &SceneKey, v: Digest, st: &[Statement], l: Line, limits: &Limits, work: &mut Work| {
        s.sight(k, &v, st, &[l], limits, work).unwrap_err().code
    };
    let (view, free, max) = (*s.view(), || line(FROM, TO), Limits::MAX);
    let any = &mut Work::unbounded();
    assert_eq!(ask(&key(2), view, &known(), free(), &max, any), Code::Stale);
    assert_eq!(ask(&key(1), Digest::of(b"other"), &known(), free(), &max, any), Code::Stale);
    let nobody = Line { ends: vec!["nobody".into()], ..free() };
    assert_eq!(ask(&key(1), view, &known(), nobody, &max, any), Code::NotFound);
    assert_eq!(ask(&key(1), view, &[on("nobody", Optics::Clear, Basis::Authored)], free(), &max, any), Code::NotFound);
    assert_eq!(ask(&key(1), view, &[], line(FROM, FROM), &max, any), Code::MalformedInput);
    assert_eq!(ask(&key(1), view, &[], line(FROM, [f64::NAN; 3]), &max, any), Code::NonFinite);
    assert_eq!(ask(&key(1), view, &[], line(FROM, [2e4; 3]), &max, any), Code::OutOfBounds);
    assert_eq!(ask(&key(1), view, &known(), free(), &Limits { objects: 3, ..max }, any), Code::LimitExceeded);
    assert_eq!(ask(&key(1), view, &known(), free(), &Limits { results: 1, ..max }, any), Code::LimitExceeded);
    assert_eq!(ask(&key(1), view, &known(), free(), &max, &mut Work::new(5, Cancel::default())), Code::WorkBudget);
}
#[test]
fn only_the_material_changed_and_the_answer_with_it() {
    let before = build(input(vec![pane("a", 0.0, "glass")]));
    let after = build(SceneInput { key: key(2), ..input(vec![pane("a", 0.0, "steel")]) });
    assert_eq!(try_see(&before, &known(), line(FROM, TO)).unwrap().verdict, Verdict::Visible);
    assert_eq!(try_see(&after, &known(), line(FROM, TO)).unwrap().verdict, Verdict::Occluded);
    // Who still looks at the first revision gets nothing from the second, also from a store of scenes.
    let mut kept = SceneCache::new(4, usize::MAX);
    kept.put(std::sync::Arc::new(after));
    assert!(kept.get(&key(1), before.view()).is_none());
    assert!(kept.get(&key(2), before.view()).is_some());
}

struct Rng(u64);
impl Rng {
    fn below(&mut self, n: u64) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        (z ^ (z >> 31)) % n
    }
    fn within(&mut self, r: i64) -> i64 {
        self.below(2 * r as u64 + 1) as i64 - r
    }
}
/// Fractions of the way from start to end, as whole numbers over one denominator.
type Part = (i128, i128);
/// The boxes have whole corners, so nothing is rounded. A box is (low, high, material).
fn by_whole_numbers(from: [i64; 3], to: [i64; 3], boxes: &[([i64; 3], [i64; 3], &str)]) -> Verdict {
    let d = [0, 1, 2].map(|k| i128::from(to[k] - from[k]));
    // All sides at once: each distance along an axis times the product of the other two.
    let whole: i128 = d.iter().filter(|x| **x != 0).map(|x| x.abs()).product();
    let square: i128 = d.iter().map(|x| x * x).sum();
    let (mut open, mut clear) = (false, Vec::<Part>::new());
    for (low, high, material) in boxes {
        let (mut enter, mut leave, mut outside, mut touches) = (0, whole, false, false);
        // Along which axes it comes in and goes out. None: that end is inside.
        let (mut ins, mut outs) = (vec![], vec![]);
        for k in 0..3 {
            let (l, h, f) = (i128::from(low[k]), i128::from(high[k]), i128::from(from[k]));
            if d[k] == 0 {
                outside |= f < l || f > h;
                touches |= f == l || f == h;
                continue;
            }
            let at = |side: i128| (side - f) * (whole / d[k].abs()) * d[k].signum();
            let (a, z) = (at(l).min(at(h)), at(l).max(at(h)));
            if a >= enter {
                if a > enter {
                    ins.clear();
                }
                ins.push(k);
            }
            enter = enter.max(a);
            if z <= leave {
                if z < leave {
                    outs.clear();
                }
                outs.push(k);
            }
            leave = leave.min(z);
        }
        if outside || enter > leave {
            continue;
        }
        if touches || enter == leave {
            open = true;
            continue;
        }
        let strictly = |p: [i64; 3]| (0..3).all(|k| p[k] > low[k] && p[k] < high[k]);
        match *material {
            "steel" if !strictly(from) && !strictly(to) => return Verdict::Occluded,
            "glass" => {
                // Flatter than 80 degrees at a side that it goes through: cos² 80° is 0.0301537.
                let flat = |k: &usize| d[*k] * d[*k] * 10_000_000 < square * 301_537;
                open |= ins.iter().chain(&outs).any(flat);
                open |= clear.iter().any(|(a, z)| enter <= *z && *a <= leave);
                clear.push((enter, leave));
            }
            _ => open = true,
        }
    }
    if open { Verdict::Unknown } else { Verdict::Visible }
}
#[test]
fn whole_numbers_say_the_same_and_so_does_the_scene_turned_moved_mirrored_and_reversed() {
    let mut r = Rng(388);
    let mut counts = [0; 3];
    for round in 0..30_000 {
        let small = if round % 2 == 0 { 3 } else { 12 };
        let mut any = |n: i64| [0, 1, 2].map(|_| r.within(n));
        let (from, to) = (any(small), any(small));
        if from == to {
            continue;
        }
        let boxes: Vec<_> = (0..1 + round % 5)
            .map(|_| {
                let (a, b) = (any(small), any(small));
                let low = [0, 1, 2].map(|k| a[k].min(b[k]));
                (low, [0, 1, 2].map(|k| a[k].max(b[k]).max(low[k] + 1)))
            })
            .collect();
        let boxes: Vec<_> = boxes
            .into_iter()
            .map(|(l, h)| (l, h, ["glass", "glass", "glass", "steel", "milk", ""][r.below(6) as usize]))
            .collect();
        let want = by_whole_numbers(from, to, &boxes);
        let f = |p: [i64; 3]| p.map(|x| x as f64);
        let shift = f([0, 1, 2].map(|_| r.within(4000)));
        let turn = [0, 1, 2].map(|_| r.within(1800) as f64 / 10.0);
        let quarter = turn.map(|x| (x / 90.0).round() * 90.0);
        for (way, rotation, by, mirror) in [
            ("as it is", [0.0; 3], [0.0; 3], false),
            ("moved", [0.0; 3], shift, false),
            ("turned by quarters", quarter, [0.0; 3], false),
            ("turned", turn, [0.0; 3], false),
            ("turned, moved and mirrored", turn, shift, true),
        ] {
            let turned = rotation_xyz(rotation).unwrap();
            // A mirror across x of the whole scene: each box has the turn of the scene and a negative scale.
            let flip = |p: P3| if mirror { [-p[0], p[1], p[2]] } else { p };
            let put = |p: P3| {
                let q = apply(&turned, &flip(p));
                [0, 1, 2].map(|k| q[k] + by[k])
            };
            let objects = boxes.iter().enumerate().map(|(i, (l, h, m))| {
                let (l, h) = (f(*l), f(*h));
                let mut o = sized(
                    &format!("b{i}"),
                    put([0, 1, 2].map(|k| (l[k] + h[k]) / 2.0)),
                    [0, 1, 2].map(|k| h[k] - l[k]),
                    m,
                );
                let scale = if mirror { [-1.0, 1.0, 1.0] } else { [1.0; 3] };
                o.placement = o.placement.map(|p| Placement { rotation, scale, ..p });
                o
            });
            let mut objects: Vec<_> = objects.collect();
            if mirror {
                objects.reverse();
            }
            let s = build(input(objects));
            let there = try_see(&s, &known(), line(put(f(from)), put(f(to)))).unwrap();
            assert_eq!(there.verdict, want, "{way}: {from:?} {to:?} {boxes:?} {there:?}");
            let back = try_see(&s, &known(), line(put(f(to)), put(f(from)))).unwrap();
            assert_eq!(back.verdict, want, "{way}, from the other end: {from:?} {to:?} {boxes:?}");
            assert!(there.met.is_sorted_by(|a, b| a.enter <= b.enter) && there.met.iter().all(|m| m.enter <= m.leave));
        }
        counts[want as usize] += 1;
    }
    assert!(counts.iter().all(|n| *n > 1500), "{counts:?}");
}
