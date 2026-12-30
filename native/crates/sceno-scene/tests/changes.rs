//! What two revisions have different, with answers worked out on paper.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]
use sceno_geometry::Placement;
use sceno_scene::*;
use sceno_types::*;

fn key(revision: u64) -> SceneKey {
    SceneKey { project: "p".into(), scene: "s".into(), revision, digest: Digest([revision as u8; 32]) }
}
fn thing(id: &str, position: P3) -> Object {
    Object {
        id: id.into(),
        parent: Link::None,
        kind: "box".into(),
        placement: Some(Placement { position, rotation: [0.0; 3], scale: [1.0; 3] }),
        size: Some([1.0; 3]),
        material: Link::None,
        visible: true,
        locked: false,
        measured: true,
    }
}
fn under(id: &str, parent: &str, position: P3) -> Object {
    Object { parent: Link::To(parent.into()), ..thing(id, position) }
}
fn scene(revision: u64) -> SceneInput {
    let to = |id: &str| Link::To(id.into());
    SceneInput {
        key: key(revision),
        view: Digest([100 + revision as u8; 32]),
        partial: false,
        space: Space::World,
        objects: vec![
            thing("a", [0.0; 3]),
            thing("b", [5.0, 0.0, 0.0]),
            thing("cam", [0.0, 2.0, 9.0]),
            thing("lamp", [0.0, 4.0, 0.0]),
        ],
        lights: vec![Light { object: "lamp".into(), mounted_on: Link::None, beam_degrees: 20.0, focus: [0.0; 3] }],
        cameras: vec![Camera { object: "cam".into(), sensor_mm: [36.0, 24.0], focal_mm: 35.0 }],
        cues: vec![Cue { id: "q".into(), order: 1, trigger: Trigger::Time(100), targets: vec![to("a"), to("b")] }],
        rules: vec![Rule { id: "r".into(), need: Need::CentreDistance([to("a"), to("b")]), metres: 2.0 }],
    }
}
fn within(a: SceneInput, b: SceneInput, limits: &Limits, work: &mut Work) -> Result<Changes> {
    let [a, b] = [a, b].map(|i| Scene::build(i, &Limits::MAX, &mut Work::unbounded()).unwrap());
    a.changes(&b, [(a.key(), a.view()), (b.key(), b.view())], limits, work)
}
fn compare(a: SceneInput, b: SceneInput) -> Result<Changes> {
    within(a, b, &Limits::MAX, &mut Work::unbounded())
}
/// The changes from `scene(1)` after `edit`.
fn after(edit: impl Fn(&mut SceneInput)) -> Vec<Change> {
    let mut b = scene(2);
    edit(&mut b);
    compare(scene(1), b).unwrap().list
}
fn one(edit: impl Fn(&mut SceneInput)) -> Change {
    let mut all = after(edit);
    assert_eq!(all.len(), 1, "{all:?}");
    all.remove(0)
}

#[test]
fn every_part_of_every_record_is_compared() {
    assert_eq!(after(|_| ()), vec![]);
    let to = |id: &str| Link::To(id.into());
    type Edit = Box<dyn Fn(&mut SceneInput)>;
    let place = |f: fn(&mut Placement)| -> Edit { Box::new(move |s| f(s.objects[0].placement.as_mut().unwrap())) };
    let cases: Vec<(What, &str, &str, Edit)> = vec![
        (What::Object, "a", "parent", Box::new(|s| s.objects[0].parent = Link::To("b".into()))),
        (What::Object, "a", "kind", Box::new(|s| s.objects[0].kind = "wall".into())),
        (What::Object, "a", "position", place(|p| p.position[2] = 0.5)),
        (What::Object, "a", "rotation", place(|p| p.rotation[1] = 30.0)),
        (What::Object, "a", "scale", place(|p| p.scale[0] = -1.0)),
        (What::Object, "a", "size", Box::new(|s| s.objects[0].size = Some([1.0, 1.0, 2.0]))),
        (What::Object, "a", "material", Box::new(|s| s.objects[0].material = Link::To("oak".into()))),
        (What::Object, "a", "visible", Box::new(|s| s.objects[0].visible = false)),
        (What::Object, "a", "locked", Box::new(|s| s.objects[0].locked = true)),
        (What::Object, "a", "measured", Box::new(|s| s.objects[0].measured = false)),
        (What::Light, "lamp", "mounted-on", Box::new(|s| s.lights[0].mounted_on = Link::To("b".into()))),
        (What::Light, "lamp", "beam", Box::new(|s| s.lights[0].beam_degrees = 21.0)),
        (What::Light, "lamp", "focus", Box::new(|s| s.lights[0].focus[0] = 1.0)),
        (What::Camera, "cam", "sensor", Box::new(|s| s.cameras[0].sensor_mm[1] = 20.0)),
        (What::Camera, "cam", "focal-length", Box::new(|s| s.cameras[0].focal_mm = 50.0)),
        (What::Cue, "q", "order", Box::new(|s| s.cues[0].order = 2)),
        (What::Cue, "q", "start", Box::new(|s| s.cues[0].trigger = Trigger::Waits)),
        (What::Cue, "q", "targets", Box::new(|s| drop(s.cues[0].targets.pop()))),
        (What::Rule, "r", "objects", Box::new(move |s| s.rules[0].need = Need::CentreDistance([to("b"), to("a")]))),
        (What::Rule, "r", "metres", Box::new(|s| s.rules[0].metres = 3.0)),
    ];
    for (what, id, field, edit) in cases {
        let c = one(edit);
        assert_eq!((c.what, &*c.id, c.how, &c.fields[..]), (what, id, How::Changed, &[field][..]), "{c:?}");
        assert!(c.unknown.is_empty());
    }
    // The targets of a cue have no order, and one that is there twice is there.
    assert_eq!(after(|s| s.cues[0].targets = ["b", "a", "b"].map(|i| Link::To(i.into())).to_vec()), vec![]);
    let c = one(|s| s.rules[0].need = Need::Width(Link::To("a".into())));
    assert_eq!(c.fields, ["kind", "objects"]);
}

#[test]
fn lengths_and_angles_are_those_on_paper() {
    let c = one(|s| {
        let p = s.objects[0].placement.as_mut().unwrap();
        (p.position, p.rotation) = ([2.0, 3.0, 6.0], [0.0, -90.0, 0.0]);
    });
    assert_eq!(c.moved, Some(7.0));
    assert!((c.turned.unwrap() - 90.0).abs() < 1e-9);
    let [before, after] = c.boxes.map(Option::unwrap);
    assert!(before.min.iter().all(|x| (x + 0.5).abs() < 1e-9) && (after.max[2] - 6.5).abs() < 1e-9);
    assert_eq!((c.cues, c.rules, c.children), (vec!["q".to_owned()], vec!["r".to_owned()], vec![]));
    // A turn of 120 degrees about (1, 1, 1) takes x to y, y to z and z to x. It is two quarter turns.
    for (rotation, want, within) in [
        ([1e-7, 0.0, 0.0], 1e-7, 1e-13),
        ([0.0, 0.0, 180.0], 180.0, 1e-5),
        ([0.0, 179.0, 0.0], 179.0, 1e-9),
        ([90.0, 0.0, 90.0], 120.0, 1e-9),
        // Written in another way, and the same orientation.
        ([180.0, 180.0, 180.0], 0.0, 1e-9),
    ] {
        let c = one(|s| s.objects[0].placement.as_mut().unwrap().rotation = rotation);
        assert!((c.turned.unwrap() - want).abs() <= within, "{rotation:?}: {:?}", c.turned);
        assert_eq!(c.fields, ["rotation"]);
    }
    let c = one(|s| s.lights[0].focus = [3.0, 0.0, 4.0]);
    assert_eq!(c.moved, Some(5.0));
    let c = one(|s| s.cues[0].trigger = Trigger::Time(40));
    assert_eq!(c.ticks, Some(-60));
    // 2^53 is where numbers in JavaScript stop being whole.
    for (t, ok) in [((1 << 53) + 99, true), ((1 << 53) + 100, false)] {
        let mut b = scene(2);
        b.cues[0].trigger = Trigger::Time(t);
        assert_eq!(compare(scene(1), b).map(|c| c.list[0].ticks).ok(), ok.then_some(Some((1 << 53) - 1)));
    }
}

#[test]
fn what_hangs_on_a_parent_goes_along_only_where_the_format_says_so() {
    for space in [Space::World, Space::Parent] {
        let make = |revision: u64, x: f64| SceneInput {
            space,
            objects: vec![thing("a", [x, 0.0, 0.0]), under("b", "a", [0.0, 1.0, 0.0])],
            lights: vec![],
            cameras: vec![],
            cues: vec![],
            rules: vec![],
            ..scene(revision)
        };
        let all = compare(make(1, 0.0), make(2, 3.0)).unwrap().list;
        assert_eq!((all[0].moved, &all[0].children[..]), (Some(3.0), &["b".to_owned()][..]));
        if space == Space::World {
            assert_eq!(all.len(), 1);
        } else {
            assert_eq!((&all[1].fields[..], all[1].moved), (&["carried"][..], Some(3.0)));
        }
    }
    let mut other = scene(2);
    other.space = Space::Parent;
    assert_eq!(compare(scene(1), other).unwrap_err().code, Code::MalformedInput);
}

#[test]
fn a_view_that_leaves_something_out_never_says_removed_or_added() {
    let gone = |partial: bool| {
        let mut b = scene(2);
        b.partial = partial;
        b.objects.remove(1);
        compare(scene(1), b).unwrap()
    };
    let (all, some) = (gone(false), gone(true));
    assert_eq!((all.list.len(), all.complete, all.list[0].how), (1, true, How::Removed));
    assert_eq!((some.complete, some.list[0].how), (false, How::Unseen));
    // What still names it in the later revision.
    assert_eq!((&all.list[0].cues[..], &all.list[0].rules[..]), (&["q".to_owned()][..], &["r".to_owned()][..]));
    assert!(all.list[0].boxes[0].is_some() && all.list[0].boxes[1].is_none());
    let new = |partial: bool| {
        let mut a = scene(1);
        a.partial = partial;
        a.cues.clear();
        compare(a, scene(2)).unwrap().list.remove(0)
    };
    assert_eq!((new(false).what, new(false).how, new(true).how), (What::Cue, How::Added, How::Unseen));

    // A name that may not be seen is not compared, on either side, and nothing says that it changed.
    for flip in [false, true] {
        let hide = |i: &mut SceneInput| {
            i.objects[0].material = Link::Withheld;
            i.lights[0].mounted_on = Link::Withheld;
            i.cues[0].targets[0] = Link::Withheld;
            i.rules[0].need = Need::CentreDistance([Link::Withheld, Link::To("b".into())]);
        };
        let (mut a, mut b) = (scene(1), scene(2));
        hide(if flip { &mut a } else { &mut b });
        let all = compare(a, b).unwrap().list;
        let said: Vec<_> = all.iter().map(|c| (c.how, c.unknown.clone(), c.fields.is_empty())).collect();
        let want = ["material", "mounted-on", "targets", "objects"].map(|u| (How::Unknown, vec![u], true));
        assert_eq!(said, want);
    }
    // A place that may be seen in one of the two only.
    let c = one(|s| s.objects[0].placement = None);
    assert_eq!((c.how, &c.unknown[..], c.moved), (How::Unknown, &["place"][..], None));
}

#[test]
fn other_scenes_revisions_and_rights_are_refused() {
    let with = |edit: &dyn Fn(&mut SceneInput)| {
        let mut b = scene(2);
        edit(&mut b);
        compare(scene(1), b).unwrap_err().code
    };
    assert_eq!(with(&|b| b.key.project = "q".into()), Code::NotFound);
    assert_eq!(with(&|b| b.key.scene = "t".into()), Code::NotFound);
    assert_eq!(with(&|b| b.key.revision = 0), Code::MalformedInput);
    assert_eq!(with(&|b| b.key.revision = 1), Code::MalformedInput);
    // One document, seen with other rights.
    let mut same = scene(2);
    same.key = key(1);
    assert!(compare(scene(1), same).unwrap().list.is_empty());

    let [a, b] = [1, 2].map(|r| Scene::build(scene(r), &Limits::MAX, &mut Work::unbounded()).unwrap());
    let ask = |x: (&SceneKey, &Digest), y: (&SceneKey, &Digest)| {
        a.changes(&b, [x, y], &Limits::MAX, &mut Work::unbounded()).map_err(|e| e.code)
    };
    let (x, y) = ((a.key(), a.view()), (b.key(), b.view()));
    assert!(ask(x, y).is_ok());
    assert_eq!(ask((x.0, y.1), y).unwrap_err(), Code::Stale);
    assert_eq!(ask(x, (y.0, x.1)).unwrap_err(), Code::Stale);
    assert_eq!(ask((&key(9), x.1), y).unwrap_err(), Code::Stale);
    assert_eq!(ask(x, (&key(9), y.1)).unwrap_err(), Code::Stale);
}

#[test]
fn the_order_of_the_input_changes_nothing_and_large_answers_are_refused() {
    let edit = |b: &mut SceneInput| {
        b.objects.push(thing("new", [1.0; 3]));
        b.objects[1].locked = true;
        b.objects.remove(0);
    };
    let (mut b, mut c) = (scene(2), scene(2));
    edit(&mut b);
    edit(&mut c);
    c.objects.reverse();
    c.cues[0].targets.reverse();
    let mut a = scene(1);
    a.objects.reverse();
    let want = compare(scene(1), b.clone()).unwrap();
    assert_eq!(compare(a, c).unwrap(), want);
    let ids: Vec<_> = want.list.iter().map(|c| (&*c.id, c.how)).collect();
    assert_eq!(ids, [("a", How::Removed), ("b", How::Changed), ("new", How::Added)]);

    // Three things, and the cue and the rule beside two of them: 7 names of 1 or 3 letters.
    let limit = |results: usize, bytes: usize| {
        let limits = Limits { results, bytes, ..Limits::MAX };
        within(scene(1), b.clone(), &limits, &mut Work::unbounded()).map(|_| ()).map_err(|e| e.code)
    };
    assert_eq!((limit(7, 9), limit(6, 9), limit(7, 8)), (Ok(()), Err(Code::LimitExceeded), Err(Code::LimitExceeded)));
    let few = within(scene(1), b.clone(), &Limits::MAX, &mut Work::steps(5));
    assert_eq!(few.unwrap_err().code, Code::WorkBudget);
}
