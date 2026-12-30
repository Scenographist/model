# Which packages a person has decided about

Issue [386](https://github.com/Scenographist/model/issues/386). `src/native/review.ts` holds the decisions, and `scripts/native-ci.ts supply` applies them.

**`cffi` is out since 29 December 2026.** The owner had declined it the day before. A small Rust program, `native/grant-verifier`, now checks the signature on a permission to train, and both Python locks lost `cryptography`, `cffi` and `pycparser`. This page grants nothing, and no person has reviewed the new program yet.

## The rule

- A common free licence passes. Any other one waits for a person.
- A decision holds for one kind, name, version, source and licence, and for the files that the person saw. If any of these changes, it needs a new decision. Before, a later version took over the decision of an earlier one.
- A declined version stays out, also if its licence is free.
- Each decision names who, when, where and what for.

| Fault | What the check says |
| --- | --- |
| Not reviewed | `MIT-0 needs a review by a person` |
| Changed since the review | `needs a new review by a person`, and what is different |
| Declined | `the owner declined this version on 2026-12-28` |
| Metadata not there | `its metadata was not found, so its licence is not known` |
| Metadata without a licence | `its metadata states no licence` |
| Installed twice | `installed 2 times` |
| Needed and not installed | `is not installed, and … needs it on every system` |
| For another system | Passes, and is named as not read |

The last two go by the lock: a package may be absent only if each line that asks for it has a condition. The check does not work out whether the condition is true here.

## The decisions

| Package | Licence | Decision |
| --- | --- | --- |
| `pathspec` 1.1.1 | MPL-2.0 | Accepted by the owner, 27 December 2026. Development only, through `mypy` |
| `cffi` 2.1.1 | MIT-0 | Declined by the owner, 28 December 2026 |
| `cffi` 2.0.0 | MIT | Declined by the owner, 28 December 2026, as a replacement for 2.1.1. MIT itself stays a free licence, because the project already needs packages under it, such as `zod` |

The owner gave as reason that the project is under a commercial, proprietary licence. Whether that is meant for all MIT packages is an open question to them.

## `cffi`

| | |
| --- | --- |
| Where it comes from | `scenographist-ml[training]` → `cryptography` 51.0.1 → `cffi` 2.1.1 → `pycparser` 3.12 |
| Since | Commit `a24d4616` in [274](https://github.com/Scenographist/model/pull/274) |
| Used for | One check: the Ed25519 signature on the permission to train, in `ranker/authority.py` |
| Shipped | Only with the optional part `training`. The checks install it, because its tests need it |
| Lock | PyPI, every file with a SHA-256, in `ml/uv.lock` and `ml/profiles/cuda/uv.lock` |
| Known faults | PyPI lists none for 2.1.1 or 2.0.0 |
| Stopped jobs | `python`, and with it `native` |

That was the state until 29 December. The replacement comes from [437](https://github.com/Scenographist/model/pull/437), and every open branch that needed `cffi` has it now:

- `native/grant-verifier` reads one frame with the key, the signature and the message, and answers only with its exit code. It has no way to sign.
- Python runs it only from a fixed path with a fixed digest, and refuses if it is missing, changed, late or fails. `REVIEWED_AUTHORITY` stays `None`, so nothing can be trained.
- It brings 22 Rust packages from crates.io, each locked with a digest. Every licence was read, and all are on the free list: `ed25519-dalek` 3.0.0, `curve25519-dalek` 5.0.0 and `subtle` 2.6.1 are under BSD-3-Clause, the rest can be used under MIT or Apache-2.0, `unicode-ident` with Unicode-3.0 beside it.
- **Still missing: a security review by a person.** Its [README](../../native/grant-verifier/README.md) asks for one before it is merged. It also says that the folder of the program has to be protected against changes, because the digest is checked just before the start.

The two decisions about `cffi` stay in `review.ts`, so neither version can come back unnoticed. To go back, revert the commit that brought the program; no stored data depends on it.

## The branches

All 97 open pull requests on 28 December, 09:29 UTC, so before the replacement. [The file](dependency-heads.json) has one line for each head.

| | Pull requests |
| --- | ---: |
| No Python part | 31 |
| Python lock `662c13e8`, 28 packages, no `cffi` | 25 |
| Python lock `9e03c62c`, 31 packages, with `cffi` | 41 |

**Before**, 16 were red at `cffi`, 6 were still running and 19 were green. **With the licence step all 41 are red.** The 19 are green only because their branch does not have that step yet.

[353](https://github.com/Scenographist/model/pull/353) and [372](https://github.com/Scenographist/model/pull/372) also said for 105 Rust entries that no licence is stated. The licences are there. Their older step did not ask Cargo for optional parts, so it never got the metadata. With the step of [260](https://github.com/Scenographist/model/pull/260) all 216 packages of their four locks are read, and none is refused. It takes 0.6 seconds before and after. Taking over 260 is the whole repair.

The 28 failing tests of 372 are another matter: its recorded planner answers are out of date.

## The lock for NVIDIA

`ml/profiles/cuda/uv.lock` was never checked. Now its digests, sources and declined versions are. **Its licences are still not read**, because its 47 packages are not installed here. About 15 of them are NVIDIA's own and come under NVIDIA's terms. Somebody has to read those before a machine with a GPU installs them.

## Run it

```bash
node bin/run-tests.mjs tests/native/supply-review.test.ts tests/native/supply.test.ts
```

```bash
node bin/run.mjs scripts/native-ci.ts supply python native-reports
```

```bash
node bin/run.mjs scripts/native-ci.ts supply rust native-reports
```

The second and third need the locked packages. They write a list of parts for each lock, and `python.licences.json` or `rust.licences.json` with what was read and what was not.
