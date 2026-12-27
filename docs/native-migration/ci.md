# Checks for Rust, Python and the channel

Issue #220. `.github/workflows/check.yml` is unchanged: it still checks and tests all TypeScript. `native.yml` comes in addition.

| Job | What it does | When the code is not on the branch |
| --- | --- | --- |
| `rust` | Format, clippy with warnings as errors, tests in the debug and the optimised build, locks, licences, two builds compared | Report says `absent` |
| `python` | Lock, `ruff`, `mypy`, tests, licences | The same |
| `protocol` | The same vectors in three languages. Real processes in Python and Rust. The native service and the benchmark: a wrong answer fails, a slow one does not | The same |
| `software-gpu` | Shaders on Mesa's software Vulkan | The same |
| `native` | Reads the four reports. **Fails when one is missing, was made at another commit, with another toolchain or another lock** | |

`absent` is not a pass. It is accepted only while the folder really is not there. No job uses a secret, writes to the repository or deploys.

## Fixed versions

| | Where |
| --- | --- |
| Actions | A full commit in each line. Only actions of GitHub |
| Rust | `native/rust-toolchain.toml` and `Cargo.lock`. A crate that keeps its own lock is checked by itself, and has to be under `exclude` in `native/Cargo.toml` |
| uv | `.github/native/uv.txt`, one file with its SHA-256 |
| Python and packages | `ml/.python-version` and `ml/uv.lock` |
| Mesa | **Not fixed.** Ubuntu's package of the day. The summary of the job names the version |

`src/native/supply.ts` reads the locks. It accepts crates.io, PyPI and PyTorch's CPU index, and only files with a SHA-256. A Git source, another index or an address is refused. `tests/native/supply.test.ts` checks the same in the ordinary tests.

**Licences.** Common free licences pass. Any other one stops the job until a person has decided and `REVIEWED` in `supply.ts` names the reason and the person. It holds one: `pathspec` (MPL-2.0), which `mypy` needs during development. The owner accepted it on 27 December 2026. Packages for another system are in the lock, but their licence is not read on Linux.

**Rust and the product together.** Some tests compare a Rust program with the product. The workflow Product tests builds the programs and has the product, and it also starts when `native` or `tests/native` changes.

**List of parts.** Each run keeps one file for each lock, such as `native.cdx.json`, in the CycloneDX format, with name, version, digests and licence.

**Same source, same file.** `rust` builds everything twice in two folders and compares SHA-256. The report keeps the digests with the commit, compiler and lock. It has not been compared between two machines.

## A GPU

`native-hardware.yml` is started by hand only. GitHub's machines have no GPU, so it ends red with `blocked: no NVIDIA GPU answered on this machine`. That is the right answer, not a defect.

`software-gpu` computes on the CPU. It can show that a shader is wrong. It says nothing about the speed or behaviour of a GPU.

Before a machine of our own runs this workflow, the owner has to approve:

- the machine and who can reach it, and that it holds no customer data or product credentials;
- that only commits on `main` run there. This repository is public, and anybody can open a pull request;
- a fresh machine or container for each run;
- the cost.

## What the tests try to break

| Attempt | What stops it |
| --- | --- |
| Another compiler than the committed one | `native` |
| A changed lock | `--locked`, and the digest in the report |
| A package from Git, or without a digest | `tests/native/supply.test.ts` |
| Weights, archives or keys in the repository | `npm run check` |
| A pull request from a stranger that wants our rights | No secret, no write permission, no `pull_request_target`, no machine of ours |
| A missing GPU | `blocked`, exit code 1 |
| A job without a report | `native` |
| Two builds that differ | `rust` |
| `continue-on-error`, `\|\| true` | `tests/native/supply.test.ts` |

## Try it here

```bash
node bin/run-tests.mjs tests/native/supply.test.ts
```

```bash
node bin/run.mjs scripts/native-ci.ts supply rust /tmp/native-reports
```

```bash
node bin/run.mjs scripts/native-ci.ts repeat rust /tmp/native-reports
```

## Limits

- Speed is not checked here. GitHub's machines differ from run to run, so a limit in milliseconds would fail at random. [The benchmarks](benchmark.md) are run on purpose, on a named machine.
- The new jobs are not required for a merge. Only the owner can change that, and nobody has asked for it yet. The one to require would be `native`.
- The workflow check reads lines. It knows the way these files are written, not all of YAML.

## Rollback

Delete the two workflow files. Nothing else depends on them.
