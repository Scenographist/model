#![allow(clippy::unwrap_used, clippy::expect_used, clippy::indexing_slicing)]
use sceno_geometry::{Aabb, Tree};
use sceno_spatial::{BoxIndex, Filter, Question, Stamp};
use sceno_types::{Code, Digest, Limits, SceneKey, Work};

#[test]
fn equally_near_boxes_and_equal_time_hits_fit_a_small_work_budget() {
    let count = 65_536;
    let box_at_origin = Aabb::new([0.0; 3], [1.0; 3]).unwrap();
    let stamp = Stamp {
        key: SceneKey { project: "p".into(), scene: "s".into(), revision: 1, digest: Digest::of(b"s") },
        view: Digest::of(b"view"),
    };
    let layers = (0..count).map(|i| if i % 2 == 0 { 1 } else { 2 }).collect();
    let index =
        BoxIndex::build(vec![box_at_origin; count], layers, stamp.clone(), &Limits::MAX, &mut Work::unbounded())
            .unwrap();
    let filter = Filter { layers: 1, except: Some(0) };
    // These boxes all sit in [0,1]³. The point is 2 m away, and the segment enters halfway along its length.
    // The filter leaves the positive even IDs. The other boxes cannot change either answer.
    let point = Aabb::new([-2.0, 0.5, 0.5], [-2.0, 0.5, 0.5]).unwrap();
    let nearest = Question::Nearest { to: point, k: 3, far: 2.0, filter };
    let first = Question::along([-2.0, 0.5, 0.5], [2.0, 0.5, 0.5], 3, filter).unwrap();
    let (hits, ends) = index.ask(&stamp, &[nearest, first], &Limits::MAX, &mut Work::steps(192)).unwrap();
    assert_eq!(ends, [3, 6]);
    assert!(hits.iter().map(|h| h.item).eq([2, 4, 6, 2, 4, 6]));
    assert!(hits[..3].iter().all(|h| h.value == 2.0));
    assert!(hits[3..].iter().all(|h| (h.value - 0.5).abs() <= 1e-14 && !h.touching));
}

#[test]
fn an_exhausted_rebuild_leaves_the_original_index_queryable() {
    let row: Vec<Aabb> = (0..128)
        .map(|i| Aabb::new([3.0 * f64::from(i), 0.0, 0.0], [3.0 * f64::from(i) + 1.0, 1.0, 1.0]).unwrap())
        .collect();
    // Adjacent old leaves now spread across the row. The rebuild needs more than the 128 refit steps.
    let mixed = (0..row.len()).map(|i| row[i * 63 % row.len()]).collect::<Vec<_>>();
    let mut tree = Tree::build(row.clone(), &mut Work::unbounded()).unwrap();
    assert!(tree.clone().refit(mixed.clone(), &mut Work::unbounded()).unwrap(), "the fixture needs a rebuild");
    let err = tree.refit(mixed, &mut Work::steps(row.len() as u64)).unwrap_err();
    assert_eq!(err.code, Code::WorkBudget);
    assert!(tree.boxes() == row, "the failed rebuild must retain the original boxes");
    let mut found = vec![];
    tree.meeting(&row[71], &mut Work::unbounded(), &mut found).unwrap();
    assert_eq!(found, [71]);
}

#[test]
fn numeric_zero_lower_bounds_do_not_discard_negative_zero() {
    let b = Aabb::new([0.0; 3], [1.0; 3]).unwrap();
    let tree = Tree::build(vec![b; 32], &mut Work::unbounded()).unwrap();
    let mut found = vec![];
    tree.best(
        1,
        |_| Some(0.0),
        |i, _, _| Ok(Some((if i == 31 { -0.0 } else { 0.0 }, ()))),
        &mut Work::unbounded(),
        &mut found,
    )
    .unwrap();
    assert_eq!(found[0].0, 31);
    assert!(found[0].1.is_sign_negative());
}
