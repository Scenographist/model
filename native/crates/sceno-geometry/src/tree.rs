//! A tree of boxes. It finds the few that can matter among many, and never leaves one out.

use crate::Aabb;
use sceno_types::{Error, P3, Result, Work, reserve};
use std::cmp::Ordering;
use std::collections::BinaryHeap;

const LEAF: usize = 4;

/// An item with its value, in order of the value and then of the number.
struct Kept<T>((u32, f64, T));
impl<T> Ord for Kept<T> {
    fn cmp(&self, o: &Self) -> Ordering {
        self.0.1.total_cmp(&o.0.1).then(self.0.0.cmp(&o.0.0))
    }
}
impl<T> PartialOrd for Kept<T> {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}
impl<T> PartialEq for Kept<T> {
    fn eq(&self, o: &Self) -> bool {
        self.cmp(o).is_eq()
    }
}
impl<T> Eq for Kept<T> {}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Node {
    pub(crate) bounds: Aabb,
    /// For a leaf the first item, else the right child. The left child follows its parent.
    pub(crate) at: u32,
    /// Items of a leaf, or 0.
    pub(crate) count: u32,
}

/// Half of the boxes on each side at every step, so the depth is known: at most 32 for any number of boxes that fits.
/// The same boxes give the same tree.
#[derive(Clone, Debug, PartialEq)]
pub struct Tree {
    pub(crate) nodes: Vec<Node>,
    /// Box numbers, leaf by leaf, followed by the lowest item ID for each node.
    pub(crate) items: Vec<u32>,
    pub(crate) boxes: Vec<Aabb>,
}
fn checked(boxes: &[Aabb]) -> Result<()> {
    if boxes.iter().any(|b| (0..3).any(|k| !(b.min[k] <= b.max[k] && b.min[k].is_finite() && b.max[k].is_finite()))) {
        return Err(Error::malformed("a box is empty or not finite"));
    }
    Ok(())
}
impl Tree {
    /// Memory that it keeps.
    pub fn bytes(&self) -> usize {
        self.nodes.capacity() * size_of::<Node>()
            + self.items.capacity() * size_of::<u32>()
            + self.boxes.capacity() * size_of::<Aabb>()
    }
    /// Every box has to be finite, as [`Aabb::new`] and the points of a mesh are.
    pub fn build(boxes: Vec<Aabb>, work: &mut Work) -> Result<Tree> {
        checked(&boxes)?;
        let n = u32::try_from(boxes.len()).map_err(|_| Error::malformed("too many boxes"))?;
        let entries = boxes.len().checked_mul(2).ok_or_else(|| Error::malformed("too many tree entries"))?;
        let mut items = reserve(entries, "a tree")?;
        items.extend(0..n);
        items.resize(entries, 0);
        let mut t = Tree { nodes: reserve(boxes.len(), "a tree")?, items: vec![], boxes };
        if n > 0 {
            let (order, min_items) = items.split_at_mut(n as usize);
            t.split(order, min_items, 0, work)?;
        }
        items.truncate(n as usize + t.nodes.len());
        t.items = items;
        Ok(t)
    }
    fn split(&mut self, items: &mut [u32], min_items: &mut [u32], first: u32, work: &mut Work) -> Result<()> {
        work.take(items.len() as u64)?;
        let bounds = items.iter().fold(Aabb::EMPTY, |b, i| b.union(&self.boxes[*i as usize]));
        let here = self.nodes.len();
        if items.len() <= LEAF {
            items.sort_unstable();
            self.nodes.push(Node { bounds, at: first, count: items.len() as u32 });
            min_items[here] = items[0];
            return Ok(());
        }
        self.nodes.push(Node { bounds, at: 0, count: 0 });
        let (lo, hi) = items.iter().fold(([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]), |(lo, hi), i| {
            let c = [0, 1, 2].map(|k| self.boxes[*i as usize].twice_middle(k));
            ([0, 1, 2].map(|k| lo[k].min(c[k])), [0, 1, 2].map(|k| hi[k].max(c[k])))
        });
        let wide = |k: usize| hi[k] - lo[k];
        let axis = (1..3).fold(0, |best, k| if wide(k) > wide(best) { k } else { best });
        let half = items.len() / 2;
        // Equal middles are ordered by number, so the halves do not depend on how the selection works.
        items.select_nth_unstable_by(half, |a, b| {
            let c = |i: u32| self.boxes[i as usize].twice_middle(axis);
            c(*a).total_cmp(&c(*b)).then(a.cmp(b))
        });
        let (left, right) = items.split_at_mut(half);
        self.split(left, min_items, first, work)?;
        let right_at = self.nodes.len();
        self.nodes[here].at = right_at as u32;
        self.split(right, min_items, first + half as u32, work)?;
        min_items[here] = min_items[here + 1].min(min_items[right_at]);
        Ok(())
    }
    /// Moves the boxes and keeps the shape of the tree. If that has become a poor fit, the tree is built again, which
    /// the answer says. Nothing is ever left out in either case.
    pub fn refit(&mut self, boxes: Vec<Aabb>, work: &mut Work) -> Result<bool> {
        if boxes.len() != self.boxes.len() {
            return Err(Error::malformed(format!("{} boxes for a tree of {}", boxes.len(), self.boxes.len())));
        }
        checked(&boxes)?;
        work.take(boxes.len() as u64)?;
        let before = self.cost();
        let original = std::mem::replace(&mut self.boxes, boxes);
        self.refit_bounds();
        if self.cost() <= before * 1.5 {
            return Ok(false);
        }
        match Tree::build(std::mem::take(&mut self.boxes), work) {
            Ok(next) => {
                *self = next;
                Ok(true)
            }
            Err(error) => {
                // A failed rebuild must not invalidate the index held by the caller.
                self.boxes = original;
                self.refit_bounds();
                Err(error)
            }
        }
    }

    fn refit_bounds(&mut self) {
        // A child has a higher number than its parent.
        for i in (0..self.nodes.len()).rev() {
            let n = &self.nodes[i];
            self.nodes[i].bounds = if n.count == 0 {
                self.nodes[i + 1].bounds.union(&self.nodes[n.at as usize].bounds)
            } else {
                let own = &self.items[n.at as usize..(n.at + n.count) as usize];
                own.iter().fold(Aabb::EMPTY, |b, i| b.union(&self.boxes[*i as usize]))
            };
        }
    }
    /// How many nodes an average ray meets, relative to the surface of the whole.
    fn cost(&self) -> f64 {
        let half = |b: &Aabb| {
            let s = b.size();
            s[0] * s[1] + s[1] * s[2] + s[2] * s[0]
        };
        let whole = self.nodes.first().map_or(0.0, |n| half(&n.bounds));
        if whole == 0.0 { 1.0 } else { self.nodes.iter().map(|n| half(&n.bounds)).sum::<f64>() / whole }
    }
    /// The best items first, at most `k` of them, by the value and then by the number.
    ///
    /// `low` gives a value that no item inside that box is below, or `None` if none of them counts. `value` is the value
    /// of an item, or `None` if it does not count.
    pub fn best<T: Copy>(
        &self,
        k: usize,
        mut low: impl FnMut(&Aabb) -> Option<f64>,
        mut value: impl FnMut(u32, &Aabb, &mut Work) -> Result<Option<(f64, T)>>,
        work: &mut Work,
        out: &mut Vec<(u32, f64, T)>,
    ) -> Result<()> {
        out.clear();
        let Some(root) = self.nodes.first().and_then(|n| low(&n.bounds)).filter(|_| k > 0) else { return Ok(()) };
        // The worst one is on top, so a new one costs few steps for any `k`.
        let min_items = &self.items[self.boxes.len()..];
        let mut kept = BinaryHeap::<Kept<T>>::new();
        let mut stack = vec![(root, 0u32)];
        while let Some((at_least, i)) = stack.pop() {
            work.tick()?;
            let n = &self.nodes[i as usize];
            if kept.len() == k
                && kept.peek().is_some_and(|w| {
                    let (item, score, _) = w.0;
                    // A numeric zero bound can still contain -0.0, which total_cmp orders before +0.0.
                    let tie_only = at_least == score && (score != 0.0 || score.is_sign_negative());
                    at_least > score || (tie_only && min_items[i as usize] >= item)
                })
            {
                continue;
            }
            if n.count > 0 {
                for item in &self.items[n.at as usize..(n.at + n.count) as usize] {
                    work.tick()?;
                    if let Some((v, more)) = value(*item, &self.boxes[*item as usize], work)? {
                        let new = Kept((*item, v, more));
                        if kept.len() < k {
                            kept.push(new);
                        } else if let Some(mut worst) = kept.peek_mut().filter(|w| new < **w) {
                            *worst = new;
                        }
                    }
                }
                continue;
            }
            let mut near = [i + 1, n.at].map(|c| (low(&self.nodes[c as usize].bounds), c));
            // Look at the better bound first. At equal scores, the lower ID can win the tie.
            let swap = match near[0].0.partial_cmp(&near[1].0) {
                Some(Ordering::Less) => true,
                Some(Ordering::Equal) if near[0].0.is_some() => {
                    min_items[near[0].1 as usize] < min_items[near[1].1 as usize]
                }
                _ => false,
            };
            if swap {
                near.swap(0, 1);
            }
            stack.extend(near.iter().filter_map(|(v, c)| v.map(|v| (v, *c))));
        }
        out.extend(kept.into_sorted_vec().into_iter().map(|x| x.0));
        Ok(())
    }
    pub fn len(&self) -> usize {
        self.boxes.len()
    }
    pub fn is_empty(&self) -> bool {
        self.boxes.is_empty()
    }
    pub fn boxes(&self) -> &[Aabb] {
        &self.boxes
    }
    pub fn bounds(&self) -> Option<Aabb> {
        self.nodes.first().map(|n| n.bounds)
    }

    /// Calls `found` for each box that `keep` accepts. `keep` has to accept a box whenever it accepts one inside it.
    pub(crate) fn visit(
        &self,
        mut keep: impl FnMut(&Aabb) -> bool,
        work: &mut Work,
        mut found: impl FnMut(u32, &mut Work) -> Result<()>,
    ) -> Result<()> {
        let (mut stack, mut top) = ([0u32; 64], 0);
        let mut next = (!self.nodes.is_empty()).then_some(0usize);
        while let Some(i) = next {
            work.tick()?;
            let n = &self.nodes[i];
            if keep(&n.bounds) {
                if n.count == 0 {
                    stack[top] = n.at;
                    top += 1;
                    next = Some(i + 1);
                    continue;
                }
                for item in &self.items[n.at as usize..(n.at + n.count) as usize] {
                    if keep(&self.boxes[*item as usize]) {
                        found(*item, work)?;
                    }
                }
            }
            next = top.checked_sub(1).map(|t| {
                top = t;
                stack[t] as usize
            });
        }
        Ok(())
    }
    /// Numbers of all boxes that have a point in common with `b`, added to `out` in ascending order.
    pub fn meeting(&self, b: &Aabb, work: &mut Work, out: &mut Vec<u32>) -> Result<()> {
        let from = out.len();
        self.visit(
            |x| x.meets(b),
            work,
            |i, _| {
                out.push(i);
                Ok(())
            },
        )?;
        out[from..].sort_unstable();
        Ok(())
    }
}

/// A half line for boxes. `t` counts in lengths of the direction.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Slabs {
    origin: P3,
    inverse: P3,
    far: f64,
}
impl Slabs {
    pub(crate) fn new(origin: P3, direction: P3, far: f64) -> Slabs {
        Slabs { origin, inverse: direction.map(|x| 1.0 / x), far }
    }
    /// Where the ray may enter the box, or `None` if it surely misses it. Rounding makes the box larger and never smaller.
    ///
    /// Each bound has three roundings: the difference, the inverse and the product, so a relative error of less than
    /// 4u (Ize, "Robust BVH Ray Traversal", 2013). Widening each by 8u covers it.
    #[inline]
    pub(crate) fn enter(&self, b: &Aabb) -> Option<f64> {
        const WIDE: f64 = 4.0 * f64::EPSILON;
        let (mut near, mut far) = (0.0f64, self.far);
        for k in 0..3 {
            let (o, i) = (self.origin[k], self.inverse[k]);
            if i.is_infinite() {
                // Parallel to these two faces: between them or not. No rounding.
                if o < b.min[k] || o > b.max[k] {
                    return None;
                }
                continue;
            }
            let (s, t) = ((b.min[k] - o) * i, (b.max[k] - o) * i);
            let (s, t) = if s <= t { (s, t) } else { (t, s) };
            near = near.max(s - s.abs() * WIDE);
            far = far.min(t + t.abs() * WIDE);
        }
        (near <= far).then_some(near)
    }
}
