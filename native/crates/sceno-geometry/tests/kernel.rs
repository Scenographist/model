//! Expected values come from elsewhere: hand counts, Python's rational numbers and the exact TypeScript reference.
//! `scripts/native-fixtures.ts` and `scripts/native-exact.py` write the files.
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]
use sceno_geometry::bounds::Overlap;
use sceno_geometry::solid::self_intersection;
use sceno_geometry::*;
use sceno_types::*;
use serde_json::Value;

fn file(name: &str) -> Value {
    let path = format!("{}/../../../contracts/native-compute/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}
fn list(v: &Value) -> &Vec<Value> {
    v.as_array().unwrap()
}
fn p3(v: &Value) -> P3 {
    [0, 1, 2].map(|k| v[k].as_f64().unwrap())
}
type Parts = (Vec<P3>, Vec<Tri>);
fn parts(m: &Value) -> Parts {
    let tri = |t: &Value| [0, 1, 2].map(|k| t[k].as_u64().unwrap() as u32);
    (list(&m["vertices"]).iter().map(p3).collect(), list(&m["triangles"]).iter().map(tri).collect())
}
fn hex(s: &Value) -> Vec<f64> {
    let b = s.as_str().unwrap().as_bytes();
    b.chunks(16).map(|c| f64::from_bits(u64::from_str_radix(std::str::from_utf8(c).unwrap(), 16).unwrap())).collect()
}
fn mesh(p: &Parts) -> Mesh<'_> {
    Mesh::new(&p.0, &p.1, &Limits::MAX).unwrap()
}
fn free() -> Work {
    Work::unbounded()
}
fn code<T: std::fmt::Debug>(r: Result<T>) -> Code {
    r.unwrap_err().code
}
/// Compares every field that the file states.
fn same_counts(id: &str, t: &Topology, want: &Value) {
    let all = serde_json::json!({
        "vertices": t.vertices, "edges": t.edges, "faces": t.faces, "components": t.components, "boundaryEdges": t.boundary_edges,
        "nonManifoldEdges": t.non_manifold_edges, "nonManifoldVertices": t.non_manifold_vertices, "inconsistentEdges": t.inconsistent_edges,
        "degenerateFaces": t.degenerate_faces, "duplicateFaces": t.duplicate_faces, "unusedVertices": t.unused_vertices,
        "coincidentVertices": t.coincident_vertices, "eulerCharacteristic": t.euler_characteristic, "watertight": t.watertight, "genus": t.genus,
    });
    let want = want.as_object().unwrap();
    assert!(want.len() >= 13);
    for (k, v) in want {
        assert_eq!(&all[k], v, "{id}: {k}");
    }
}

#[test]
fn the_thirty_cases_counted_by_hand() {
    let f = file("topology-cases.v1.json");
    let cases = list(&f["cases"]);
    assert_eq!(cases.len(), 30);
    for c in cases {
        let p = parts(&c["mesh"]);
        same_counts(c["id"].as_str().unwrap(), &topology(&mesh(&p), &mut free()).unwrap(), &c["expected"]);
    }
}

/// The case of issue #61 and product pull request 1053.
#[test]
fn a_triangle_and_its_reverse_are_no_solid() {
    let p: Parts = (vec![[0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]], vec![[0, 1, 2], [2, 1, 0]]);
    let t = topology(&mesh(&p), &mut free()).unwrap();
    // Every edge has two faces in opposite directions. Only the repeated face shows that nothing is enclosed.
    assert_eq!((t.boundary_edges, t.non_manifold_edges, t.inconsistent_edges, t.duplicate_faces), (0, 0, 0, 1));
    assert_eq!((t.watertight, t.genus, t.first.duplicate_face), (false, None, Some(1)));
    assert_eq!(Solid::check(mesh(&p), &mut free()).unwrap().unwrap_err().1, Defect::DuplicateFace);
}

#[test]
fn random_meshes_get_the_verdicts_of_the_exact_reference() {
    let f = file("mesh-reference.v1.json");
    let (mut solids, mut crossings) = (0, 0);
    for c in list(&f["meshes"]) {
        let (id, p) = (c["id"].as_str().unwrap(), parts(&c["mesh"]));
        let m = mesh(&p);
        same_counts(id, &topology(&m, &mut free()).unwrap(), &c["topology"]);
        let got = Solid::check(m, &mut free()).unwrap();
        assert_eq!(got.as_ref().err().map(|(_, d)| d.as_str()), c["defect"].as_str(), "{id}");
        solids += u32::from(got.is_ok());
        if let Some(want) = c.get("crossing") {
            let want = want.as_array().map(|a| [0, 1].map(|k| a[k].as_u64().unwrap() as u32));
            assert_eq!(self_intersection(&m, &mut free()).unwrap(), want, "{id}");
            crossings += u32::from(want.is_some());
        }
    }
    assert!(solids > 20 && crossings > 50, "{solids} solids, {crossings} crossings");
}

#[test]
fn points_are_located_as_by_the_exact_reference() {
    for c in list(&file("mesh-reference.v1.json")["places"]) {
        let p = parts(&c["mesh"]);
        let s = Solid::check(mesh(&p), &mut free()).unwrap().unwrap();
        for q in list(&c["points"]) {
            let got = match s.locate(p3(&q["p"]), &mut free()).unwrap() {
                Place::Inside => "inside",
                Place::Boundary => "boundary",
                Place::Outside => "outside",
            };
            assert_eq!(got, q["place"].as_str().unwrap(), "{} {}", c["id"], q["p"]);
        }
    }
}

/// Swapping two points turns the sign around. Turning all of them round does not, for an odd number.
#[test]
fn signs_are_those_of_rational_numbers() {
    let f = file("exact.v1.json");
    let (mut zero, mut naive_wrong) = (0, 0);
    for c in list(&f["orient2d"]) {
        let (x, want) = (hex(&c[0]), c[1].as_i64().unwrap() as i8);
        let [a, b, c] = [0, 1, 2].map(|i| [x[2 * i], x[2 * i + 1]]);
        let s = |a, b, c| orient2d(a, b, c).unwrap() as i8;
        assert_eq!([s(a, b, c), s(b, c, a), s(c, a, b)], [want; 3], "{x:?}");
        assert_eq!([s(b, a, c), s(a, c, b), s(c, b, a)], [-want; 3], "{x:?}");
        zero += u32::from(want == 0);
    }
    for c in list(&f["orient3d"]) {
        let (x, want) = (hex(&c[0]), c[1].as_i64().unwrap() as i8);
        let [a, b, c, d] = [0, 1, 2, 3].map(|i| [x[3 * i], x[3 * i + 1], x[3 * i + 2]]);
        let s = |a, b, c, d| orient3d(a, b, c, d).unwrap() as i8;
        assert_eq!([s(a, b, c, d), s(b, c, a, d), s(b, a, d, c)], [want; 3], "{x:?}");
        assert_eq!([s(b, a, c, d), s(a, b, d, c), s(d, b, c, a)], [-want; 3], "{x:?}");
        let (u, v, w) = (sub(b, a), sub(c, a), sub(d, a));
        let plain = w[0] * (u[1] * v[2] - u[2] * v[1])
            + w[1] * (u[2] * v[0] - u[0] * v[2])
            + w[2] * (u[0] * v[1] - u[1] * v[0]);
        naive_wrong += u32::from(plain.partial_cmp(&0.0).unwrap() as i8 != want);
        zero += u32::from(want == 0);
    }
    assert!(zero > 200, "{zero}");
    // Otherwise the cases are too easy to show anything.
    assert!(naive_wrong > 100, "plain arithmetic is wrong in {naive_wrong} cases only");
    assert_eq!(code(orient2d([f64::NAN, 0.0], [0.0; 2], [1.0; 2])), Code::NonFinite);
    assert_eq!(code(orient3d([0.0; 3], [0.0; 3], [1.0; 3], [0.0, 0.0, f64::INFINITY])), Code::NonFinite);
    // Far outside the range of a scene the answer is still exact.
    let h = f64::MAX;
    assert_eq!(orient2d([-h, -h], [h, h], [h, h.next_down()]).unwrap(), Sign::Negative);
    assert_eq!(orient2d([0.0, 0.0], [5e-324, 0.0], [0.0, 5e-324]).unwrap(), Sign::Positive);
}
/// 10⁴ · 1.5e-162² is 2.25e-320, and taking away 1e-320 leaves more than zero. In `f64` the square is already zero.
#[test]
fn products_below_the_smallest_number_still_count() {
    let (a, b, c, d) = ([0.0; 3], [1.0, 1.5e-162, 0.0], [0.0, 1e-320, 1.5e-162], [1e4, 0.0, -1.0]);
    assert_eq!(1.5e-162 * 1.5e-162, 0.0);
    assert_eq!(orient3d(a, b, c, d).unwrap(), Sign::Positive);
    assert_eq!(orient3d(a, c, b, d).unwrap(), Sign::Negative);
}
#[test]
fn negative_zero_is_the_same_place_as_zero() {
    let p: Parts = (vec![[0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [-0.0, 0.0, -0.0]], vec![[0, 1, 2], [3, 2, 1]]);
    assert_eq!(topology(&mesh(&p), &mut free()).unwrap().coincident_vertices, 1);
}
fn sub(a: P3, b: P3) -> P3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

#[test]
fn volumes_are_within_their_own_bound() {
    for (i, c) in list(&file("exact.v1.json")["volumes"]).iter().enumerate() {
        let points = hex(&c["vertices"]).chunks(3).map(|c| [c[0], c[1], c[2]]).collect();
        let p = (points, parts(&serde_json::json!({ "vertices": [], "triangles": c["triangles"] })).1);
        let (v, want) = (signed_volume(&mesh(&p), &mut free()).unwrap(), hex(&c["volume"])[0]);
        assert!((v.value - want).abs() <= v.error, "{i}: {v:?} is not {want}");
        // The numbers are as large as 1e12 m³ when they cancel, so 1e-16 is still 28 digits.
        assert!(
            v.error <= 4.0 * f64::EPSILON * want.abs() + 1e-16,
            "{i}: {v:?} has a needlessly wide bound for {want}"
        );
    }
}

#[test]
fn volumes_known_from_formulas() {
    // Tetrahedron 1/6. Box 0.1 × 0.2 × 0.3 far from the origin. A cavity takes away its own volume.
    let tet: Parts = (
        vec![[0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
        vec![[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]],
    );
    assert_eq!(Solid::check(mesh(&tet), &mut free()).unwrap().unwrap().volume().value, 1.0 / 6.0);
    let hollow = join(&cuboid([0.0; 3], [4.0; 3]), &flipped(&cuboid([1.0; 3], [3.0; 3])));
    let s = Solid::check(mesh(&hollow), &mut free()).unwrap();
    assert_eq!(s.unwrap().volume().value, 56.0);
    // Two boxes that touch in a corner without sharing a vertex number are two solids.
    let two = join(&cuboid([0.0; 3], [1.0; 3]), &cuboid([1.0; 3], [2.0; 3]));
    assert_eq!(Solid::check(mesh(&two), &mut free()).unwrap().unwrap().volume().value, 2.0);
}
fn cuboid(a: P3, b: P3) -> Parts {
    let v = (0..8).map(|i| [0, 1, 2].map(|k| if i >> k & 1 == 1 { b[k] } else { a[k] })).collect();
    let t = vec![
        [0, 2, 1],
        [1, 2, 3],
        [4, 5, 6],
        [5, 7, 6],
        [0, 1, 4],
        [1, 5, 4],
        [2, 6, 3],
        [3, 6, 7],
        [0, 4, 2],
        [2, 4, 6],
        [1, 3, 5],
        [3, 7, 5],
    ];
    (v, t)
}
fn join(a: &Parts, b: &Parts) -> Parts {
    let n = a.0.len() as u32;
    ([&a.0[..], &b.0].concat(), a.1.iter().copied().chain(b.1.iter().map(|t| t.map(|i| i + n))).collect())
}
fn flipped(m: &Parts) -> Parts {
    (m.0.clone(), m.1.iter().map(|[a, b, c]| [*a, *c, *b]).collect())
}
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
}
/// A closed surface with `holes` holes: a flat grid of blocks with some blocks taken out.
fn blocks(n: usize, holes: &[(usize, usize)]) -> Parts {
    let at = |i: usize, j: usize, k: usize| ((i * (n + 1) + j) * 2 + k) as u32;
    let v = (0..=n).flat_map(|i| (0..=n).flat_map(move |j| [0.0, 1.0].map(|z| [i as f64, j as f64, z]))).collect();
    let there = |i: isize, j: isize| {
        (0..n as isize).contains(&i) && (0..n as isize).contains(&j) && !holes.contains(&(i as usize, j as usize))
    };
    let mut t = vec![];
    for i in 0..n {
        for j in 0..n {
            if !there(i as isize, j as isize) {
                continue;
            }
            let mut quad = |a: u32, b: u32, c: u32, d: u32| t.extend([[a, b, c], [a, c, d]]);
            quad(at(i, j, 1), at(i + 1, j, 1), at(i + 1, j + 1, 1), at(i, j + 1, 1));
            quad(at(i, j, 0), at(i, j + 1, 0), at(i + 1, j + 1, 0), at(i + 1, j, 0));
            for (di, dj, p, q) in
                [(-1, 0, (0, 1), (0, 0)), (1, 0, (1, 0), (1, 1)), (0, -1, (0, 0), (1, 0)), (0, 1, (1, 1), (0, 1))]
            {
                if !there(i as isize + di, j as isize + dj) {
                    let (p, q) = ((i + p.0, j + p.1), (i + q.0, j + q.1));
                    quad(at(p.0, p.1, 0), at(q.0, q.1, 0), at(q.0, q.1, 1), at(p.0, p.1, 1));
                }
            }
        }
    }
    (v, t)
}

#[test]
fn genus_counts_the_holes_and_volume_the_blocks() {
    for holes in [&[][..], &[(1, 1)], &[(1, 1), (3, 3)], &[(1, 1), (1, 3), (3, 1), (3, 3)]] {
        let p = blocks(5, holes);
        let s = Solid::check(mesh(&p), &mut free()).unwrap().unwrap();
        assert_eq!(s.topology().genus, Some(holes.len() as i64));
        assert_eq!(s.volume().value, 25.0 - holes.len() as f64);
        assert_eq!(s.topology().unused_vertices, 0);
    }
    // Two holes that touch in a corner leave a vertex with two fans.
    let p = blocks(5, &[(1, 1), (2, 2)]);
    let (t, d) = Solid::check(mesh(&p), &mut free()).unwrap().unwrap_err();
    assert_eq!((d, t.non_manifold_edges, t.non_manifold_vertices), (Defect::NonManifold, 1, 2));
}

/// Changes that must not change an answer, and changes that must.
#[test]
fn order_and_place_do_not_matter_and_damage_does() {
    let mut r = Rng(61);
    for round in 0..60 {
        let mut p = blocks(4, [&[][..], &[(1, 1)], &[(1, 1), (2, 2)], &[(1, 2)]][round % 4]);
        if round % 3 == 0 {
            p.1.remove(r.below(p.1.len()));
        }
        let plain = topology(&mesh(&p), &mut free()).unwrap();
        // New numbers for the vertices, another order of faces, and another first corner of each.
        let mut order: Vec<u32> = (0..p.0.len() as u32).collect();
        (1..order.len()).rev().for_each(|i| order.swap(i, r.below(i + 1)));
        let mut v = vec![[0.0; 3]; p.0.len()];
        p.0.iter().zip(&order).for_each(|(x, i)| v[*i as usize] = [x[1] + 7.0, x[2] - 3.0, x[0]]);
        let mut t: Vec<Tri> = p.1.iter().map(|t| t.map(|i| order[i as usize])).collect();
        (1..t.len()).rev().for_each(|i| t.swap(i, r.below(i + 1)));
        t.iter_mut().for_each(|t| t.rotate_left(r.below(3)));
        let q = (v, t);
        let moved = topology(&mesh(&q), &mut free()).unwrap();
        assert_eq!(Topology { first: plain.first, ..moved }, plain);
        // All faces reversed: the same surface, seen from inside.
        let back = topology(&mesh(&flipped(&p)), &mut free()).unwrap();
        assert_eq!(back, plain);
        // One face reversed.
        if plain.watertight {
            assert_eq!(
                Solid::check(mesh(&flipped(&p)), &mut free()).unwrap().unwrap_err().1,
                Defect::InwardOrientation(0)
            );
            let mut bad = p.clone();
            let f = r.below(bad.1.len());
            bad.1[f].swap(0, 1);
            let t = topology(&mesh(&bad), &mut free()).unwrap();
            assert_eq!((t.inconsistent_edges, t.watertight), (3, false));
        }
    }
}

#[test]
fn a_mesh_with_impossible_numbers_is_refused() {
    let v = [[0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
    let new = |v: &[P3], t: &[Tri], l: Limits| Mesh::new(v, t, &l).map(|_| ());
    assert_eq!(code(new(&v, &[[0, 1, 3]], Limits::MAX)), Code::MalformedInput);
    assert_eq!(code(new(&[[f64::NAN; 3]], &[], Limits::MAX)), Code::NonFinite);
    assert_eq!(code(new(&[[1e5; 3]], &[], Limits::MAX)), Code::OutOfBounds);
    assert_eq!(code(new(&v, &[], Limits { vertices: 2, ..Limits::MAX })), Code::LimitExceeded);
    assert_eq!(code(new(&v, &[[0, 1, 2]; 2], Limits { triangles: 1, ..Limits::MAX })), Code::LimitExceeded);
    let empty: Parts = (vec![], vec![]);
    let t = topology(&mesh(&empty), &mut free()).unwrap();
    assert_eq!((t.watertight, t.genus, t.euler_characteristic), (false, None, 0));
    assert_eq!(Solid::check(mesh(&empty), &mut free()).unwrap().unwrap_err().1, Defect::Empty);
}

#[test]
fn work_is_bounded_and_can_be_cancelled() {
    let p = blocks(20, &[]);
    let mut w = Work::steps(1 << 40);
    assert!(Solid::check(mesh(&p), &mut w).unwrap().is_ok());
    let taken = (1 << 40) - w.left();
    for steps in [0, 100, taken / 2, taken - 1] {
        assert_eq!(code(Solid::check(mesh(&p), &mut Work::steps(steps))), Code::WorkBudget, "{steps}");
    }
    assert!(Solid::check(mesh(&p), &mut Work::steps(taken)).unwrap().is_ok());
    let cancel = Cancel::default();
    cancel.cancel();
    assert_eq!(code(topology(&mesh(&p), &mut Work::new(1 << 40, cancel))), Code::Cancelled);
}

/// Node and this crate use different code for sine and cosine, which can differ in the last digit.
#[test]
fn rotations_agree_with_the_reference_to_the_last_digits() {
    let (mut other, mut most) = (0, 0.0f64);
    for c in list(&file("rotations.v1.json")["turns"]) {
        let deg = p3(&c["deg"]);
        let m = transform::rotation_xyz(deg).unwrap();
        for (i, x) in m.iter().flatten().enumerate() {
            let d = (x - c["matrix"][i].as_f64().unwrap()).abs();
            assert!(d == 0.0 || deg.iter().any(|a| a % 90.0 != 0.0), "a quarter turn has to be exact: {deg:?}");
            other += u32::from(d != 0.0);
            most = most.max(d);
        }
    }
    println!("{other} of 3600 entries differ, by {most:e} at most");
    // An entry is a sum of two products of sines and cosines, each off by at most one unit in the last place.
    assert!(most <= 2.0 * f64::EPSILON, "{most:e}");
}

#[test]
fn transforms_compose_invert_and_mirror() {
    let quarter =
        Placement { position: [1.0, 2.0, 3.0], rotation: [0.0, 90.0, 0.0], scale: [2.0, 1.0, 1.0] }.affine().unwrap();
    // Scale, then turn about Y (z goes to x, x to −z), then move.
    assert_eq!(quarter.point(&[1.0, 5.0, 4.0]), [5.0, 7.0, 1.0]);
    let child =
        Placement { position: [0.0, 0.0, 10.0], rotation: [90.0, 0.0, 0.0], scale: [1.0, -1.0, 1.0] }.affine().unwrap();
    let world = quarter.after(&child).unwrap();
    for p in [[0.0; 3], [1.0, 2.0, 3.0], [-4.0, 0.5, 8.0]] {
        assert_eq!(world.point(&p), quarter.point(&child.point(&p)));
        assert_eq!(world.inverse().unwrap().point(&world.point(&p)), p);
    }
    assert!(world.mirrors() && child.mirrors() && !quarter.mirrors());
    let flat = Placement { position: [0.0; 3], rotation: [0.0; 3], scale: [1.0, 0.0, 1.0] };
    assert_eq!(code(flat.affine()), Code::MalformedInput);
    assert_eq!(code(transform::rotation_xyz([0.0, f64::INFINITY, 0.0])), Code::NonFinite);
    assert_eq!(code(Affine::new(transform::IDENTITY, [f64::NAN, 0.0, 0.0])), Code::NonFinite);
}

#[test]
fn a_placed_box_contains_every_placed_corner() {
    let mut r = Rng(224);
    for _ in 0..5000 {
        let mut p = |s: f64| [0; 3].map(|_| (r.unit() - 0.5) * s);
        let (a, size, position, rotation, scale) = (p(20.0), p(20.0).map(f64::abs), p(9e3), p(720.0), p(4.0));
        let t = Placement { position, rotation, scale }.affine().unwrap();
        let b = Aabb::new(a, [0, 1, 2].map(|k| a[k] + size[k])).unwrap();
        let around = t.bounds(&b);
        let corners: Vec<P3> = cuboid(b.min, b.max).0.iter().map(|c| t.point(c)).collect();
        assert!(corners.iter().all(|c| around.contains(c)));
        let tight = Aabb::of(&corners);
        assert!((0..3).all(|k| around.max[k] - tight.max[k] < 1e-10 && tight.min[k] - around.min[k] < 1e-10));
    }
}

#[test]
fn boxes_touch_or_overlap() {
    let b = |a: P3, c: P3| Aabb::new(a, c).unwrap();
    let one = b([0.0; 3], [1.0; 3]);
    assert_eq!(one.relation(&b([1.0, 0.0, 0.0], [2.0, 1.0, 1.0])), Overlap::Touch);
    assert_eq!(one.relation(&b([1.0f64.next_up(), 0.0, 0.0], [2.0, 1.0, 1.0])), Overlap::Disjoint);
    assert_eq!(one.relation(&b([1.0f64.next_down(), 0.0, 0.0], [2.0, 1.0, 1.0])), Overlap::Overlap);
    assert_eq!(one.relation(&b([0.5; 3], [0.5; 3])), Overlap::Touch);
    assert_eq!(code(Aabb::new([1.0; 3], [0.0; 3])), Code::MalformedInput);
}

#[test]
fn the_tree_finds_what_a_loop_finds() {
    let mut r = Rng(223);
    for n in [0, 1, 4, 5, 9, 300] {
        for flat in [false, true] {
            let mut one = |s: f64| {
                let a = [0; 3].map(|_| (r.below(40) as f64 - 20.0) / 2.0);
                Aabb { min: a, max: [0, 1, 2].map(|k| a[k] + if flat && k == 1 { 0.0 } else { r.below(4) as f64 * s }) }
            };
            let boxes: Vec<Aabb> = (0..n).map(|_| one(0.5)).collect();
            let t = Tree::build(boxes.clone(), &mut free()).unwrap();
            assert_eq!(t, Tree::build(boxes.clone(), &mut free()).unwrap());
            for _ in 0..200 {
                let (q, mut got) = (one(1.0), vec![]);
                t.meeting(&q, &mut free(), &mut got).unwrap();
                let want: Vec<u32> = (0..n as u32).filter(|i| boxes[*i as usize].meets(&q)).collect();
                assert_eq!(got, want);
            }
        }
    }
    assert_eq!(code(Tree::build(vec![Aabb::EMPTY], &mut free())), Code::MalformedInput);
}

/// Triangles with random corners, also with impossible numbers: an answer or a refusal, never a stop.
#[test]
fn random_meshes_never_stop_the_program() {
    let mut r = Rng(9);
    let odd = [0.0, -0.0, 1.0, 1e-308, 5e-324, 1e4, -1e4, 1e300, f64::NAN, f64::INFINITY, 0.1, 1.0 + f64::EPSILON];
    let (mut refused, mut judged) = (0, 0);
    for _ in 0..30_000 {
        let n = 1 + r.below(6);
        let few = if r.below(3) == 0 { odd.len() } else { 7 };
        let v: Vec<P3> = (0..n).map(|_| [0; 3].map(|_| odd[r.below(few)])).collect();
        let t: Vec<Tri> = (0..r.below(9)).map(|_| [0; 3].map(|_| r.below(n + usize::from(few > 7)) as u32)).collect();
        match Mesh::new(&v, &t, &Limits::MAX) {
            Err(_) => refused += 1,
            Ok(m) => {
                judged += 1;
                Solid::check(m, &mut free()).unwrap().ok();
                self_intersection(&m, &mut free()).unwrap();
                assert!(signed_volume(&m, &mut free()).unwrap().value.is_finite());
            }
        }
    }
    assert!(refused > 3000 && judged > 3000, "{refused} refused, {judged} judged");
}

/// Faces from a triangle to a point above or below it, twice: closed, and the space between two heights over one ring.
fn crescent(low: f64, high: f64, turn: usize) -> Parts {
    let at = |p: P3| [p[turn % 3], p[(turn + 1) % 3], p[(turn + 2) % 3]];
    let points = [[0.0, 0.0, 0.0], [3.0, 0.0, 0.0], [0.0, 3.0, 0.0], [1.0, 1.0, high], [1.0, 1.0, low]].map(at);
    (points.to_vec(), vec![[0, 1, 3], [1, 2, 3], [2, 0, 3], [1, 0, 4], [2, 1, 4], [0, 2, 4]])
}
/// Two or three of them have the ring in common, by position and not by number. Whether they are apart, one in the
/// other or through each other is seen from their heights alone.
#[test]
fn surfaces_that_cross_along_equal_sides_are_no_solid() {
    let mut next = 1u64;
    let mut random = |n: usize| {
        next = next.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (next >> 33) as usize % n
    };
    let mut seen = [0; 4];
    for round in 0..3000 {
        let mut heights: Vec<f64> = vec![];
        let n = 2 + random(2);
        while heights.len() < 2 * n {
            let h = (random(33) as f64 - 16.0) / 4.0;
            if !heights.contains(&h) {
                heights.push(h);
            }
        }
        let spans: Vec<[f64; 2]> = heights.chunks(2).map(|h| [h[0].min(h[1]), h[0].max(h[1])]).collect();
        let hollow = random(3) == 0;
        let mut all = (vec![], vec![]);
        for (i, s) in spans.iter().enumerate() {
            let c = crescent(s[0], s[1], round);
            all = join(&all, &if hollow && i == 0 { flipped(&c) } else { c });
        }
        for i in (1..all.1.len()).rev() {
            all.1.swap(i, random(i + 1));
        }
        let pairs = || (0..n).flat_map(|i| (0..n).filter(move |j| *j != i).map(move |j| (i, j)));
        let inside = |(i, j): (usize, usize)| spans[j][0] < spans[i][0] && spans[i][1] < spans[j][1];
        let crossed =
            pairs().any(|(i, j)| spans[i][0] < spans[j][0] && spans[j][0] < spans[i][1] && spans[i][1] < spans[j][1]);
        // How often the solid is counted between two neighbouring heights.
        let mut sorted = heights.clone();
        sorted.sort_by(f64::total_cmp);
        let counted = sorted.windows(2).map(|w| {
            let on = |s: &[f64; 2]| i32::from(s[0] <= w[0] && w[1] <= s[1]);
            spans.iter().enumerate().map(|(i, s)| if hollow && i == 0 { -on(s) } else { on(s) }).sum::<i32>()
        });
        let good = counted.clone().all(|c| c == 0 || c == 1);
        let m = mesh(&all);
        assert_eq!(self_intersection(&m, &mut free()).unwrap(), None);
        match Solid::check(m, &mut free()).unwrap() {
            Ok(s) => {
                assert!(good && !crossed, "{spans:?} {hollow}");
                // The ring has the area 4.5, and a cone a third of area times height.
                let want: f64 = spans
                    .iter()
                    .enumerate()
                    .map(|(i, s)| if hollow && i == 0 { s[0] - s[1] } else { s[1] - s[0] })
                    .sum();
                assert!((s.volume().value - 1.5 * want).abs() < 1e-12);
                seen[usize::from(hollow)] += 1;
            }
            Err((_, Defect::SelfIntersection([f, g]))) => {
                assert!(crossed, "{spans:?}");
                // The two faces belong to two that cross.
                let who = |f: u32| all.1[f as usize][0] as usize / 5;
                let (i, j) = (spans[who(f)], spans[who(g)]);
                assert!((i[0] < j[0]) == (i[1] < j[1]) && i[0].max(j[0]) < i[1].min(j[1]) && f < g, "{i:?} {j:?}");
                seen[2] += 1;
            }
            Err((_, d)) => {
                assert!(matches!(d, Defect::NestedShell(_) | Defect::InwardOrientation(_)), "{d:?}");
                assert!(!crossed && !good && (hollow || pairs().any(inside)), "{spans:?}");
                seen[3] += 1;
            }
        }
    }
    assert!(seen.iter().all(|n| *n > 50), "{seen:?}");
}

/// One surface that is its own neighbour: a tube outside joins the top of one crescent to the bottom of the other.
#[test]
fn a_tube_does_not_hide_that_two_parts_cross() {
    let joined = |a: [f64; 2], b: [f64; 2]| {
        let (mut p, mut f) = join(&crescent(a[0], a[1], 0), &crescent(b[0], b[1], 0));
        // Holes in the lowest face over the side 0, 1 and in the highest one. They lie over the same place.
        let (top, bottom) = ([5usize, 6, 8], [0usize, 1, 4]);
        f.retain(|t| *t != [5, 6, 8] && *t != [1, 0, 4]);
        let inner = |p: &[P3], c: [usize; 3], i: usize| {
            let [a, b, c] = [0, 1, 2].map(|k| p[c[(i + k) % 3]]);
            [0, 1, 2].map(|k| (2.0 * a[k] + b[k] + c[k]) / 4.0)
        };
        let (up, down) = ([0, 1, 2].map(|i| inner(&p, top, i)), [0, 1, 2].map(|i| inner(&p, bottom, i)));
        let bend = |g: fn(P3) -> P3| up.map(g);
        let rings = [
            up,
            bend(|p| [p[0], p[1], 10.0]),
            bend(|p| [p[0], -20.0, 30.0 + p[1]]),
            bend(|p| [p[0], -40.0 - p[1], 10.0]),
            bend(|p| [p[0], -40.0 - p[1], -10.0]),
            bend(|p| [p[0], -20.0, -30.0 - p[1]]),
            bend(|p| [p[0], p[1], -10.0]),
            down,
        ];
        let from = p.len() as u32;
        rings.iter().for_each(|r| p.extend(r));
        for i in 0..3u32 {
            let j = (i + 1) % 3;
            let (a, b) = (top[i as usize] as u32, top[j as usize] as u32);
            f.extend([[a, b, from + j], [a, from + j, from + i]]);
            let (a, b, end) = (bottom[i as usize] as u32, bottom[j as usize] as u32, from + 21);
            f.extend([[b, a, end + j], [a, end + i, end + j]]);
            for r in 0..7 {
                let (x, y) = (from + 3 * r, from + 3 * r + 3);
                f.extend([[x + i, x + j, y + j], [x + i, y + j, y + i]]);
            }
        }
        (p, f)
    };
    let good = joined([-2.0, -1.0], [1.0, 2.0]);
    let s = Solid::check(mesh(&good), &mut free()).unwrap().unwrap();
    assert_eq!((s.topology().components, s.topology().genus), (1, Some(0)));
    let bad = joined([-2.0, 1.0], [-1.0, 2.0]);
    let (t, d) = Solid::check(mesh(&bad), &mut free()).unwrap().unwrap_err();
    assert!(t.watertight && t.components == 1 && self_intersection(&mesh(&bad), &mut free()).unwrap().is_none());
    assert!(matches!(d, Defect::SelfIntersection(_)));
}

/// Moving a power of two from one factor to another changes no sign. In the middle of the range nothing underflows.
#[test]
fn tiny_and_huge_numbers_together_keep_their_sign() {
    let b = [-1.1616802780005244e-162, 2.1510864381393553e-162, -1.1378182358811955e-162];
    let c = [2.6357305928116944e-162, 1.4630527120027263e-162, -5.0296642340984695e-163];
    let d = [-1.4858513863209878e200, -2.949118425217987e200, 2.272307389253079e200];
    // By Python's rational numbers.
    assert_eq!(orient3d([0.0; 3], b, c, d).unwrap(), Sign::Negative);
    let mut next = 5u64;
    let mut random = || {
        next = next.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (next >> 11) as f64 / (1u64 << 52) as f64 - 1.0
    };
    let mut both = [0, 0];
    for _ in 0..20_000 {
        let [b, c, d] = [0; 3].map(|_| [0; 3].map(|_| random()));
        let by = |p: P3, n: i32| p.map(|x| x * 2f64.powi(n));
        // The numbers have 53 bits, so these are exact: 2^-540 is far above the smallest number.
        let want = orient3d([0.0; 3], b, c, d).unwrap();
        assert_eq!(orient3d([0.0; 3], by(b, -540), by(c, -540), by(d, 900)).unwrap(), want);
        both[usize::from(want == Sign::Positive)] += 1;
    }
    assert!(both[0] > 5000 && both[1] > 5000);
}

/// `scripts/mesh-oracle-exact.py`: parts and holes from ranks of matrices, cuts of faces in fractions, and enclosure without
/// rays. The kernel shares none of these ideas, so a wrong definition here would show.
/// Any corner can come first, for all faces or for each one another, and the whole mesh can be turned over.
#[test]
fn no_count_depends_on_how_a_face_is_written() {
    let f = file("mesh-truth.v1.json");
    for c in list(&f["cases"]) {
        let (points, faces) = parts(c);
        let was = topology(&mesh(&(points.clone(), faces.clone())), &mut free()).unwrap();
        for (first, step, over) in [(1, 0, false), (2, 0, false), (0, 1, false), (0, 0, true), (1, 2, true)] {
            let turned = faces.iter().enumerate().map(|(i, t)| {
                let mut t = *t;
                t.rotate_left((first + step * i) % 3);
                if over {
                    t.reverse();
                }
                t
            });
            let now = topology(&mesh(&(points.clone(), turned.collect())), &mut free()).unwrap();
            let counts = |t: &Topology| {
                let edges = (t.edges, t.boundary_edges, t.non_manifold_edges, t.inconsistent_edges);
                let faces = (t.vertices, t.faces, t.components, t.non_manifold_vertices, t.degenerate_faces);
                (edges, faces, t.duplicate_faces, t.watertight, t.genus)
            };
            assert_eq!(counts(&now), counts(&was), "{} {first} {step} {over}", c["id"]);
        }
    }
}

#[test]
fn an_oracle_with_other_mathematics_agrees_at_every_scale() {
    let f = file("mesh-truth.v1.json");
    // Turned about all axes, mirrored, and so small that products fall below the smallest number. All exact.
    type Frame = (&'static str, bool, fn(P3) -> P3);
    let frames: [Frame; 6] = [
        ("as written", false, |p| p),
        ("axes in turn", false, |[x, y, z]| [z, x, y]),
        ("mirrored", true, |[x, y, z]| [-x, y, z]),
        ("2^-30", false, |p| p.map(|x| x * f64::powi(2.0, -30))),
        ("2^-380", false, |p| p.map(|x| x * f64::powi(2.0, -380))),
        ("4 km away", false, |p| p.map(|x| x + 4096.0)),
    ];
    let (mut solids, mut places, mut seen) = (0, [0; 3], 0);
    for c in list(&f["cases"]) {
        let (points, faces) = parts(c);
        for (name, mirrors, to) in frames {
            if name == "4 km away" && points.iter().flatten().any(|x| (x + 4096.0) - 4096.0 != *x) {
                continue;
            }
            let id = format!("{} {name}", c["id"]);
            // A mirror turns the outside in, so the faces are turned back.
            let turn = |[a, b, c]: Tri| if mirrors { [a, c, b] } else { [a, b, c] };
            let p =
                (points.iter().map(|p| to(*p)).collect::<Vec<_>>(), faces.iter().map(|t| turn(*t)).collect::<Vec<_>>());
            let t = topology(&mesh(&p), &mut free()).unwrap();
            let all = serde_json::json!({
                "vertices": t.vertices, "edges": t.edges, "faces": t.faces, "components": t.components, "boundaryEdges": t.boundary_edges,
                "nonManifoldEdges": t.non_manifold_edges, "inconsistentEdges": t.inconsistent_edges, "degenerateFaces": t.degenerate_faces,
                "duplicateFaces": t.duplicate_faces, "watertight": t.watertight, "genus": t.genus,
            });
            for (k, v) in c["expected"].as_object().unwrap() {
                assert_eq!(&all[k], v, "{id}: {k}");
            }
            seen += 1;
            let solid = match (Solid::check(mesh(&p), &mut free()).unwrap(), c["solid"].as_str()) {
                (Ok(s), None) => s,
                (Err((_, d)), Some("inside-out-or-nested")) => {
                    assert!(matches!(d, Defect::InwardOrientation(_) | Defect::NestedShell(_)), "{id}: {d:?}");
                    continue;
                }
                (Err((_, d)), Some(why)) if d.as_str() == why => continue,
                (got, want) => panic!("{id}: {got:?}, and it is {want:?}"),
            };
            solids += 1;
            let six: Vec<f64> = c["volume6"].as_str().unwrap().split('/').map(|x| x.parse().unwrap()).collect();
            let (six, size) = (six[0] / six.get(1).unwrap_or(&1.0), to([1.0; 3])[1] - to([0.0; 3])[1]);
            let (v, want) = (solid.volume(), six / 6.0 * size * size * size);
            assert!((v.value - want).abs() <= v.error + want * 1e-15, "{id}: {v:?} and it is {want}");
            for q in list(&c["points"]) {
                let want = ["inside", "boundary", "outside"].iter().position(|w| q[3] == *w).unwrap();
                let place = [Place::Inside, Place::Boundary, Place::Outside][want];
                assert_eq!(solid.locate(to(p3(q)), &mut free()).unwrap(), place, "{id}: {q}");
                places[want] += 1;
            }
        }
    }
    assert!(seen > 1800 && solids > 200 && places.iter().all(|n| *n > 100), "{seen} {solids} {places:?}");
}

/// The 48 ways to put the axes on the axes: 24 turns and 24 mirrors. They change no digit of a number.
fn axis_maps() -> Vec<([P3; 3], bool)> {
    let mut out = vec![];
    for (order, even) in [
        ([0, 1, 2], true),
        ([1, 2, 0], true),
        ([2, 0, 1], true),
        ([0, 2, 1], false),
        ([1, 0, 2], false),
        ([2, 1, 0], false),
    ] {
        for signs in 0..8u32 {
            let mut m = [[0.0; 3]; 3];
            for (row, k) in order.into_iter().enumerate() {
                m[row][k] = if signs >> row & 1 == 0 { 1.0 } else { -1.0 };
            }
            out.push((m, even == (signs.count_ones() % 2 == 0)));
        }
    }
    out
}
fn placed(p: &Parts, f: impl Fn(&P3) -> P3) -> Parts {
    (p.0.iter().map(f).collect(), p.1.clone())
}
type OnPaper = std::result::Result<(f64, i64), &'static str>;
/// Shapes whose answer is known on paper: volume and holes, or what is wrong with them.
fn known_shapes() -> Vec<(Parts, OnPaper)> {
    let cube = |a: f64, b: f64| cuboid([a; 3], [b; 3]);
    let mut open = cube(0.0, 2.0);
    open.1.pop();
    vec![
        (cuboid([0.0, 1.0, 2.0], [1.0, 3.0, 5.0]), Ok((6.0, 0))),
        (blocks(4, &[(1, 1)]), Ok((15.0, 1))),
        (blocks(5, &[(1, 1), (3, 3)]), Ok((23.0, 2))),
        // Two apart. The holes of all parts are added.
        (join(&cube(0.0, 1.0), &cube(3.0, 5.0)), Ok((9.0, 0))),
        // A hollow one: the inner surface looks inward.
        (join(&cube(0.0, 4.0), &flipped(&cube(1.0, 2.0))), Ok((63.0, 0))),
        (join(&cube(0.0, 4.0), &cube(1.0, 2.0)), Err("nested-shell")),
        (join(&cube(0.0, 2.0), &cube(1.0, 3.0)), Err("self-intersection")),
        (open, Err("open")),
    ]
}

/// Turns, mirrors, moves and sizes that `f64` holds without rounding change an answer in the way that paper says.
#[test]
fn turns_mirrors_and_sizes_do_what_they_do_on_paper() {
    let bits = |v: Volume| (v.value, v.error);
    for (n, (p, want)) in known_shapes().iter().enumerate() {
        let (plain, base) = (topology(&mesh(p), &mut free()).unwrap(), Solid::check(mesh(p), &mut free()).unwrap());
        match (&base, want) {
            (Ok(s), Ok((v, holes))) => {
                assert_eq!((s.volume().value, plain.genus), (*v, Some(*holes)), "{n}");
            }
            (Err((_, d)), Err(e)) => assert_eq!(d.as_str(), *e, "{n}"),
            _ => panic!("{n}"),
        }
        let inside = Solid::check(mesh(p), &mut free()).unwrap().ok().map(|s| {
            [[0.5, 2.0, 3.0], [1.5, 1.5, 0.5], [1.5; 3], [0.0, 1.0, 2.0]]
                .map(|q| (q, s.locate(q, &mut free()).unwrap()))
        });
        for (m, turn) in axis_maps() {
            for k in [-12i32, 0, 9] {
                let size = 2f64.powi(k);
                let to = |v: &P3| transform::apply(&m, v).map(|x| (x + 3.0) * size);
                // A mirror turns every face inside out. Written the other way round it is a solid again.
                let q = placed(&if turn { p.clone() } else { flipped(p) }, to);
                assert_eq!(topology(&mesh(&q), &mut free()).unwrap(), plain, "{n}");
                match (Solid::check(mesh(&q), &mut free()).unwrap(), &base) {
                    (Ok(s), Ok(b)) => {
                        assert_eq!(s.volume().value, b.volume().value * size.powi(3), "{n}");
                        for (at, place) in inside.unwrap() {
                            assert_eq!(s.locate(to(&at), &mut free()).unwrap(), place, "{n} {at:?}");
                        }
                    }
                    (Err((_, a)), Err((_, b))) => assert_eq!(a, *b, "{n}"),
                    _ => panic!("{n}: another verdict"),
                }
                let back = flipped(&q);
                let (v, w) = (signed_volume(&mesh(&q), &mut free()), signed_volume(&mesh(&back), &mut free()));
                let (v, w) = (bits(v.unwrap()), bits(w.unwrap()));
                assert!((v.0 + w.0).abs() <= v.1 + w.1, "{n}: reversed faces give {} and {}", v.0, w.0);
            }
        }
    }
}

/// Any turn, size and place. Rounding moves the corners a little, so counts stay the same and a volume is compared
/// within what that rounding can change: the surface times the largest shift.
#[test]
fn slanting_turns_keep_the_verdict_and_nearly_the_volume() {
    let mut r = Rng(2026);
    for round in 0..150 {
        let shapes = known_shapes();
        let (p, want) = &shapes[round % shapes.len()];
        let (size, wide) = (10f64.powi(r.below(5) as i32 - 2) * (1.0 + r.unit()), 10f64.powi(r.below(4) as i32));
        let rotation = [r.unit(), r.unit(), r.unit()].map(|x| 720.0 * x - 360.0);
        let position = [r.unit(), r.unit(), r.unit()].map(|x| wide * (x - 0.5));
        let place = Placement { position, rotation, scale: [size; 3] }.affine().unwrap();
        let q = placed(p, |v| place.point(v));
        let (t, plain) = (topology(&mesh(&q), &mut free()).unwrap(), topology(&mesh(p), &mut free()).unwrap());
        assert_eq!(t, plain, "{round}");
        match (Solid::check(mesh(&q), &mut free()).unwrap(), want) {
            (Ok(s), Ok((v, _))) => {
                let (got, truth) = (s.volume(), v * size.powi(3));
                let shift = 8.0 * f64::EPSILON * (wide + 10.0 * size);
                assert!(
                    (got.value - truth).abs() <= got.error + 200.0 * size * size * shift + 1e-14 * truth,
                    "{round}: {got:?} {truth}"
                );
            }
            (Err((_, d)), Err(e)) => assert_eq!(d.as_str(), *e, "{round}"),
            (a, _) => panic!("{round}: another verdict, {:?}", a.err().map(|x| x.1)),
        }
    }
}

/// A chain of frames is the same as one frame after the other, and the way back ends where it began.
#[test]
fn a_chain_of_frames_is_one_frame_after_the_other() {
    let mut r = Rng(37);
    for _ in 0..200 {
        let mut chain: Vec<Affine> = vec![];
        for _ in 0..6 {
            let position = [r.unit(), r.unit(), r.unit()].map(|x| 20.0 * x - 10.0);
            let rotation = [r.unit(), r.unit(), r.unit()].map(|x| 360.0 * x);
            let scale = [r.unit(), r.unit(), r.unit()].map(|x| (0.5 + x) * if r.below(4) == 0 { -1.0 } else { 1.0 });
            chain.push(Placement { position, rotation, scale }.affine().unwrap());
        }
        let world = chain[1..].iter().fold(chain[0], |w, c| w.after(c).unwrap());
        // It does not matter which two are put together first.
        let tail = chain[2..].iter().fold(chain[1], |w, c| w.after(c).unwrap());
        let other = chain[0].after(&tail).unwrap();
        let p = [r.unit(), -r.unit(), 3.0 * r.unit()];
        let steps = chain.iter().rev().fold(p, |q, a| a.point(&q));
        let back = world.inverse().unwrap().point(&world.point(&p));
        for k in 0..3 {
            assert!((world.point(&p)[k] - steps[k]).abs() < 1e-11);
            assert!((other.point(&p)[k] - steps[k]).abs() < 1e-11);
            assert!((back[k] - p[k]).abs() < 1e-9, "{back:?} {p:?}");
        }
        assert_eq!(world.mirrors(), chain.iter().filter(|a| a.mirrors()).count() % 2 == 1);
    }
}

/// Two blocks on top of each other, with faces that are nearly in one plane. All corners are whole numbers up to 2^20,
/// so the gap between them is one part in a million, and a whole number says whether there is one.
#[test]
fn faces_that_are_nearly_in_one_plane_are_told_apart() {
    const N: i64 = 1 << 20;
    // The corners below: x is bit 0, z is bit 1, up is bit 2. `lower` lifts the four corners of the upper block's floor.
    let block = |x: [i64; 2], z: [i64; 2], floor: [i64; 4], top: i64| {
        let corner = |i: usize| [x[i & 1], z[i >> 1 & 1], if i >> 2 == 1 { top } else { floor[i & 3] }];
        (0..8).map(corner).collect::<Vec<[i64; 3]>>()
    };
    let faces = cuboid([0.0; 3], [1.0; 3]).1;
    // Whole-number maps: as it is, sheared (its determinant is -2, so it mirrors too), and mirrored. All are exact, and
    // none makes a gap vanish.
    type Map = fn([i64; 3]) -> [i64; 3];
    let maps: [(Map, bool); 3] =
        [(|p| p, false), (|[x, z, y]| [x + y, z + 2 * y, y + x + z], true), (|[x, z, y]| [z, x, y], true)];
    let mut seen = [0, 0];
    // How far each corner of the floor is above the block below, in units of one millionth.
    for floor in [[1, 1, 1, 1], [1, 2, 3, 1], [1, 1, 1, 2], [-1, 1, 1, 1], [1, 1, -1, 1], [-1; 4], [-2, -1, -1, -1]] {
        let below = block([0, N], [0, N], [0; 4], N);
        let above = block([N / 4, N / 2], [N / 4, N / 2], floor.map(|f| N + f), 2 * N);
        // The floor is made of two triangles, and its lowest place is one of its corners.
        let crosses = floor.iter().any(|f| *f < 0);
        for (map, mirrored) in maps {
            for scale in [-60, -20, 0, 7] {
                let size = 2f64.powi(scale - 20);
                let place = |v: &[[i64; 3]]| v.iter().map(|p| map(*p).map(|c| c as f64 * size)).collect::<Vec<P3>>();
                let mut both = join(&(place(&below), faces.clone()), &(place(&above), faces.clone()));
                if mirrored {
                    both = flipped(&both);
                }
                let got = Solid::check(mesh(&both), &mut free()).unwrap();
                match (crosses, got) {
                    (false, Ok(s)) => assert_eq!(s.topology().components, 2),
                    (true, Err((_, Defect::SelfIntersection([a, b])))) => assert!(a < 12 && b >= 12, "{a} {b}"),
                    (_, other) => panic!("{floor:?} at 2^{scale}: {other:?}"),
                }
                seen[usize::from(crosses)] += 1;
            }
        }
    }
    assert_eq!(seen, [36, 48]);
}
