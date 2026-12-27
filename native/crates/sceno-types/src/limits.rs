use crate::{Code, Error, Result};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

/// The most one call may take. A caller can lower these and never raise them past [`Limits::MAX`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub vertices: usize,
    pub triangles: usize,
    pub objects: usize,
    /// Bytes of one buffer or file from outside.
    pub bytes: usize,
    /// Results of one query or batch.
    pub results: usize,
}
impl Limits {
    pub const MAX: Limits =
        Limits { vertices: 8_000_000, triangles: 8_000_000, objects: 200_000, bytes: 512 << 20, results: 16_000_000 };
    /// Every field is the smaller of the two.
    pub fn within(self, o: Limits) -> Limits {
        Limits {
            vertices: self.vertices.min(o.vertices),
            triangles: self.triangles.min(o.triangles),
            objects: self.objects.min(o.objects),
            bytes: self.bytes.min(o.bytes),
            results: self.results.min(o.results),
        }
    }
    pub fn check(what: &str, count: usize, limit: usize) -> Result<()> {
        if count > limit {
            return Err(Error::new(Code::LimitExceeded, format!("{count} {what}, at most {limit}")));
        }
        Ok(())
    }
}
impl Default for Limits {
    fn default() -> Self {
        Limits::MAX
    }
}

/// An empty vector with room for `count` items. Asks the system first, so a lack of memory is an error and no abort.
pub fn reserve<T>(count: usize, what: &str) -> Result<Vec<T>> {
    let mut v = Vec::new();
    v.try_reserve_exact(count)
        .map_err(|_| Error::new(Code::OutOfMemory, format!("no memory for {count} items ({what})")))?;
    Ok(v)
}

/// A switch that another thread can set. Copies share it.
#[derive(Clone, Debug, Default)]
pub struct Cancel(Arc<AtomicBool>);
impl Cancel {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

/// A count of steps that a call may take, and its cancel switch. The bound is a
/// count and no time, so that the same input gives the same answer on any machine.
#[derive(Clone, Debug)]
pub struct Work {
    left: u64,
    until_look: u32,
    cancel: Cancel,
}
impl Work {
    /// Steps between two looks at the cancel switch.
    const LOOK: u32 = 4096;
    pub fn new(steps: u64, cancel: Cancel) -> Self {
        Work { left: steps, until_look: 0, cancel }
    }
    pub fn steps(steps: u64) -> Self {
        Work::new(steps, Cancel::default())
    }
    pub fn unbounded() -> Self {
        Work::steps(u64::MAX)
    }
    /// For a second thread of the same call: the same cancel switch, and steps that this one has paid for already.
    pub fn beside(&self) -> Self {
        Work::new(u64::MAX, self.cancel.clone())
    }
    pub fn left(&self) -> u64 {
        self.left
    }
    /// Takes one step.
    #[inline]
    pub fn tick(&mut self) -> Result<()> {
        if self.until_look == 0 {
            self.until_look = Self::LOOK;
            if self.cancel.is_cancelled() {
                return Err(Error::new(Code::Cancelled, "the caller cancelled this"));
            }
        }
        self.until_look -= 1;
        self.spend(1)
    }
    /// Takes many steps at once and always looks at the switch.
    pub fn take(&mut self, steps: u64) -> Result<()> {
        if self.cancel.is_cancelled() {
            return Err(Error::new(Code::Cancelled, "the caller cancelled this"));
        }
        self.spend(steps)
    }
    #[inline]
    fn spend(&mut self, steps: u64) -> Result<()> {
        match self.left.checked_sub(steps) {
            Some(left) => {
                self.left = left;
                Ok(())
            }
            None => Err(Error::new(Code::WorkBudget, "the allowed number of steps is used up")),
        }
    }
}
