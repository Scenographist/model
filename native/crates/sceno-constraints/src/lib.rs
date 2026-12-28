//! Which moves of objects and cues keep every hard limit, and how those compare.
//!
//! **Hard limits decide whether a layout exists at all. Goals only order the ones
//! that do.** Nothing turns a limit into a goal. What cannot be measured counts as
//! not met, and is said to be unknown and not impossible.
//!
//! The rules, the order of candidates and their ids are those of
//! `src/spatial/alternatives` in TypeScript, which is the reference. Everything here
//! is advice about supplied dimensions. Nothing is applied, and nothing says that a
//! place is safe, accessible or permitted.

mod check;
mod facts;
mod plan;
mod problem;
mod prove;
mod search;
mod sight;
mod way;

pub use check::{Checked, Checker, Failure, Of, Why};
pub use facts::{Clearance, DoorFacts, Facts, RoomFacts, RouteFacts, SolidFacts, facts};
pub use plan::{
    Answer, Cue, CueStart, Name, Plan, PlanInput, Portal, Room, Route, Solid, Unknown, UnknownCode, Witness,
    WitnessKind, solids_of,
};
pub use problem::{Freedom, Goal, GoalKind, Limit, LimitKind, Move, Problem, Search, id_of, tidy};
pub use prove::{Conflict, conflicts};
pub use search::{Alternative, Effort, Open, Outcome, Status, confirm, dominates, solve};
pub use way::Footprint;
