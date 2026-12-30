//! The native scene against the hand-worked cases that the Python chain of frames is tested on:
//! `ml/tests/dimensions/projection`.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing)]
use sceno_geometry::Placement;
use sceno_scene::*;
use sceno_types::*;
use serde_json::Value;

fn cases() -> Value {
    let path =
        concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/experience/dimensions/projection/cases.v1.json");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}
fn number(v: &Value) -> f64 {
    v.as_f64().unwrap_or_else(|| panic!("{v} is no number"))
}
fn point(v: &Value) -> P3 {
    [number(&v[0]), number(&v[1]), number(&v[2])]
}
fn object(id: &str, parent: Link, position: P3, rotation: P3, scale: f64) -> Object {
    Object {
        id: id.into(),
        parent,
        kind: "box".into(),
        placement: Some(Placement { position, rotation, scale: [scale; 3] }),
        size: Some([0.1; 3]),
        material: Link::None,
        visible: true,
        locked: false,
        measured: true,
    }
}
fn scene(space: Space, objects: Vec<Object>, cameras: Vec<Camera>) -> Scene {
    let key = SceneKey { project: "p".into(), scene: "s".into(), revision: 1, digest: Digest::of(b"p") };
    let (lights, cues, rules) = (vec![], vec![], vec![]);
    let input =
        SceneInput { key, view: Digest::of(b"reader"), partial: false, space, objects, lights, cameras, cues, rules };
    Scene::build(input, &Limits::MAX, &mut Work::unbounded()).unwrap()
}
fn fact(s: &Scene, q: Query<'_>) -> Fact {
    s.ask(s.key(), s.view(), &[q], &Limits::MAX, &mut Work::unbounded()).unwrap().remove(0).unwrap().fact
}
fn close(a: P3, b: P3) {
    assert!(a.iter().zip(b).all(|(a, b)| (a - b).abs() < 1e-12), "{a:?} is not {b:?}");
}

#[test]
fn nested_nodes_stand_where_the_cases_say() {
    let n = &cases()["nested"];
    let turn = [0.0, number(&n["outer"]["degreesY"]), 0.0];
    let objects = |inside: P3| {
        vec![
            object("outer", Link::None, point(&n["outer"]["translation"]), turn, number(&n["outer"]["scale"])),
            object("inner", Link::To("outer".into()), point(&n["inner"]["translation"]), [0.0; 3], 1.0),
            object("point", Link::To("inner".into()), inside, [0.0; 3], 1.0),
        ]
    };
    for (inside, want) in [(point(&n["inside"]), &n["room"]), ([0.0; 3], &n["innerZero"])] {
        let Fact::Transform(t) = fact(&scene(Space::Parent, objects(inside), vec![]), Query::World("point")) else {
            panic!()
        };
        close(t.origin, point(want));
        // In a scene of the product the same numbers are a place in the world already, and no parent moves them.
        let Fact::Transform(t) = fact(&scene(Space::World, objects(inside), vec![]), Query::World("point")) else {
            panic!()
        };
        close(t.origin, inside);
    }
}

#[test]
fn places_are_as_far_ahead_of_the_lens_as_the_cases_say() {
    let all = cases();
    for c in all["ahead"]["cases"].as_array().unwrap() {
        // A camera of the cases tilts down with a positive pitch. An object of the scene turns about X the other way.
        let turn = [-number(&c["pitch"]), number(&c["yaw"]), 0.0];
        let objects = vec![
            object("camera", Link::None, point(&c["position"]), turn, 1.0),
            object("place", Link::None, point(&c["place"]), [0.0; 3], 1.0),
        ];
        let lens = Camera { object: "camera".into(), sensor_mm: [36.0, 24.0], focal_mm: 24.0 };
        let Fact::Frame { depth, .. } =
            fact(&scene(Space::World, objects, vec![lens]), Query::InFrame("camera", "place"))
        else {
            panic!()
        };
        assert!((depth - number(&c["metres"])).abs() < 1e-12, "{c}: {depth}");
    }
}
