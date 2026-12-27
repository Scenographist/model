# The Python workspace

`ml/` holds the tensor code: data sets, planner baselines, rankers, their evaluation and the readers for drawings. It needs Python 3.12 or 3.13 and [uv](https://docs.astral.sh/uv/) 0.11 or newer. The TypeScript package does not import it.

```bash
cd ml && uv sync --locked
```

This is the only step that uses the network. It installs the versions in `uv.lock`, each with its hash. On Linux it takes PyTorch's CPU build, so `download.pytorch.org` and `download-r2.pytorch.org` have to be reachable.

## Profiles

| Profile | Command in `ml/` | On disk | New process, first gradient | Peak memory |
| --- | --- | --- | --- | --- |
| Reference, which CI checks | `uv sync --locked` | 1.3 GB | 1.4 s | 236 MB |
| PyTorch only | `uv sync --locked --no-default-groups --group cpu` | 1.1 GB | 1.6 s | 236 MB |
| No PyTorch: data, baselines and the planner's rules | `uv sync --locked --no-default-groups` | 69 MB | 0.1 s to load NumPy | 29 MB |
| One NVIDIA card, Linux | `cd profiles/cuda && uv sync --locked` | 6.0 GB | 1.7 s, on the CPU | 544 MB |

Measured on 27 December 2026 with 4 processors, Python 3.13.18 and compiled bytecode ([record](evidence/footprint-2026-12-27.json)). Files were already in the system's memory, so a first start after a reboot takes longer. To measure an installation:

```bash
cd ml && uv run --locked python -m scenographist_ml.runtime.footprint
```

- **CUDA has its own lock.** One shared lock would list 39 NVIDIA packages for everybody. They are under NVIDIA's own licence, which a person has to accept first. The profile was installed and measured here without a card, so nothing has run on one.
- **Apple silicon** uses the reference profile. The same PyTorch version reaches the GPU through MPS. That is locked and was not run. MPS has no 64-bit floats, so the gradient checks stay on the CPU.
- **Groups** `scientific` (SciPy), `vision` (pypdf) and `retrieval` (tokenizers) can be left out. A command that needs one says `LIBRARY_MISSING`.

## Check

```bash
cd ml && uv run --locked ruff check . && uv run --locked ruff format --check . && uv run --locked mypy && uv run --locked pytest
```

```bash
cd ml && uv run --locked sceno-ml smoke
```

`smoke` runs a forward and a backward pass and compares both with NumPy, which shares no code with autograd. It prints a receipt with the errors, the digest of the result and the environment. `sceno-ml doctor` lists the devices. One that is missing is `blocked`, with the reason.

## Rules

- **No surprise network.** Importing a module opens no connection and loads no library that it does not need. Nothing downloads a model or data. The tests stop at any attempt to connect.
- **Explicit placement.** `Placement` names the device and the type. A device that is missing is refused and never replaced by another. The CPU is the reference.
- **Checked tensors.** `checked` refuses a wrong shape or type, NaN, infinity and more than 256 MiB. `bounded_shape` does so before memory is taken.
- **Seeds.** `deterministic(seed)` gives equal bytes for equal seeds on one machine and one version of PyTorch. Between machines and versions results can differ in the last digits.
- **Files that cannot run.** Weights are read from safetensors only, with the digest and shapes from a manifest. Pickle, TorchScript and links are refused before anything interprets them.

MLX and CUDA have no adapter here. `doctor` reports whether they are present; their adapters belong to issues [234](https://github.com/Scenographist/model/issues/234) and [235](https://github.com/Scenographist/model/issues/235).

## Adding a package

One folder in `ml/src/scenographist_ml/` and one with the same name in `ml/tests/`, each with an `__init__.py`. New dependencies go through `ml/pyproject.toml` with an exact version, and then `uv lock`, also in `ml/profiles/cuda`. Session 1 owns both files: ask there instead of changing the lock on another branch.

## Going back

Nothing outside `ml/`, `docs/ml/` and `contracts/ml/` depends on this workspace. Reverting the commits removes it completely.
