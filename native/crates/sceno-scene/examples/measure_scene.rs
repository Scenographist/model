//! Time and memory of a synthetic scene. `cargo run --release --example measure_scene -- 100000`
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_geometry::Placement;
use sceno_scene::*;
use sceno_types::*;
use std::time::Instant;

fn main() {
    let n: usize = std::env::args().nth(1).and_then(|s| s.parse().ok()).unwrap_or(10_000);
    let name = |i: usize| format!("object-{i:06}");
    let objects = (0..n).map(|i| Object {
        id: name(i),
        parent: if i % 8 == 0 { Link::None } else { Link::To(name(i - i % 8)) },
        kind: "box".into(),
        placement: Some(Placement {
            position: [(i % 317) as f64, (i % 7) as f64, (i / 317) as f64],
            rotation: [0.0, (i % 360) as f64, (i % 5) as f64],
            scale: [1.0; 3],
        }),
        size: Some([0.5, 1.0, 0.25]),
        material: Link::None,
        visible: true,
        locked: false,
        measured: true,
    });
    let digest = Digest::of(b"scene");
    let input = SceneInput {
        key: SceneKey { project: "p".into(), scene: "s".into(), revision: 1, digest },
        view: digest,
        partial: false,
        space: Space::World,
        objects: objects.collect(),
        lights: vec![],
        cameras: vec![],
        cues: vec![],
        rules: vec![],
    };
    let ids: Vec<(String, String)> = (0..100_000).map(|k| (name(k * 7919 % n), name(k * 104_729 % n))).collect();
    let mut times = vec![vec![]; 6];
    for _ in 0..15 {
        let copy = input.clone();
        let t = Instant::now();
        let s = Scene::build(copy, &Limits::MAX, &mut Work::unbounded()).unwrap();
        times[0].push(t.elapsed().as_secs_f64() * 1e3);
        type Make = for<'a> fn(&'a (String, String)) -> Query<'a>;
        let kinds: [Make; 5] = [
            |p| Query::World(&p.0),
            |p| Query::Relative(&p.0, &p.1),
            |p| Query::ClearGap(&p.0, &p.1),
            |p| Query::Ancestors(&p.0),
            |p| Query::OnLine(&p.0, &p.1),
        ];
        for (k, make) in kinds.iter().enumerate() {
            // Each line looks at every object.
            let few = if k == 4 { 100 } else { ids.len() };
            let qs: Vec<_> = ids.iter().take(few).map(make).collect();
            let t = Instant::now();
            let a = s.ask(&input.key, &input.view, &qs, &Limits::MAX, &mut Work::unbounded()).unwrap();
            times[k + 1].push(t.elapsed().as_secs_f64() * 1e3);
            assert!(a.iter().all(|a| a.is_ok()));
        }
    }
    let s = Scene::build(input.clone(), &Limits::MAX, &mut Work::unbounded()).unwrap();
    let about = |i: usize| Statement {
        about: About::Object(name(i)),
        optics: Optics::Clear,
        basis: Basis::Authored,
        record: String::new(),
    };
    let statements: Vec<_> = (0..n).map(about).collect();
    let lines: Vec<_> = ids
        .iter()
        .take(100)
        .map(|(a, b)| {
            let middle = |id: &str| s.worlds()[s.number(id).unwrap() as usize].origin;
            Line { from: middle(a), to: middle(b), ends: vec![a.clone(), b.clone()] }
        })
        .filter(|l| l.from != l.to)
        .collect();
    let mut sight = vec![];
    for _ in 0..15 {
        let t = Instant::now();
        s.sight(&input.key, &input.view, &statements, &lines, &Limits::MAX, &mut Work::unbounded()).unwrap();
        sight.push(t.elapsed().as_secs_f64() * 1e3);
    }
    times.push(sight);
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let peak = status.lines().find(|l| l.starts_with("VmHWM")).unwrap_or("");
    println!("{n} objects, 15 runs, ms; questions in batches of 100,000. {peak}");
    for (what, t) in
        ["build", "world", "relative", "clear gap", "ancestors", "100 lines", "100 sights"].iter().zip(&mut times)
    {
        t.sort_by(f64::total_cmp);
        println!("{what:10} p50 {:9.2}  p95 {:9.2}", t[7], t[14]);
    }
}
