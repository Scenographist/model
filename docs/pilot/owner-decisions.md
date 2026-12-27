# Four decisions of the product

These issues are in the product repository, and only the owner can answer them. This page says what to decide, what this repository suggests and what it changes. **Whether they are open could not be checked on 27 December 2026:** issues of the product cannot be read from here. The issues of this repository named them as open on the same day.

Nothing below is approved by being written here.

| Issue | The question | Suggested first answer | What waits for it |
| --- | --- | --- | --- |
| [1183](https://github.com/Scenographist/scenographist/issues/1183) | Which model may be used, for what | One open model with a clear licence, by exact file and digest, for `qualification` only and never for customers | [219](https://github.com/Scenographist/model/issues/219), [248](https://github.com/Scenographist/model/issues/248), the pilot |
| [1184](https://github.com/Scenographist/scenographist/issues/1184) | Where it runs, and who pays and stops it | One machine of our own without an open port. A Mac or one NVIDIA card, not both | [13](https://github.com/Scenographist/model/issues/13), [234](https://github.com/Scenographist/model/issues/234), [235](https://github.com/Scenographist/model/issues/235) |
| [1238](https://github.com/Scenographist/scenographist/issues/1238) | Whether making images and media belongs to the launch, and with which model and rented card | Leave it out of the launch. The planner for scenes and cues needs none of it | [295](https://github.com/Scenographist/model/issues/295): which steps of a request may be offered at all |
| [1252](https://github.com/Scenographist/scenographist/issues/1252) | Which rights are needed before a room is rebuilt from pictures, or a picture steers a model | None without a written right for each source and a permitted licence of the software. Until then refuse | [292](https://github.com/Scenographist/model/issues/292) with real pictures, and the same steps of 295 |

What 1238 and 1252 ask is taken from the product's `docs/launch-readiness.md` at `5fd3f6a5` and from the issues here that name them. Read the issues themselves before you answer.

## What each answer has to contain

- **1183:** name and exact version, SHA-256 of each file, licence and who read it, the one purpose, the date on which it ends, and who may withdraw it.
- **1184:** the machine, the account, the operator, the ceiling for spending with its currency, how it is stopped, where logs and copies are and when they are deleted.
- **1238:** yes or no for the launch. With a yes also the account, the first card with its price, and the first model with everything that 1183 asks.
- **1252:** the permitted sources and purposes, the software with its licence, how a right is withdrawn, and what then happens to results that rest on it.

## In which order

1183 and 1184 belong together: a model needs a machine that holds it. They are the first two. 1238 can be a plain no without holding up anything here. 1252 only matters after a yes to 1238, or for real pictures in 292.

As long as none is answered, the safe default holds: only fixtures run, and every request for a model is refused.
