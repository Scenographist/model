# The Python workspace

`ml/` holds the tensor code: data sets, planner baselines, rankers, their evaluation and the readers for drawings. It needs Python 3.12 or 3.13 and [uv](https://docs.astral.sh/uv/) 0.11 or newer. The TypeScript package does not import it.

```bash
cd ml && uv sync --locked
```

This is the only step that uses the network. It installs the versions in `uv.lock`, each with its hash. On Linux it takes PyTorch's CPU build, about 1.1 GB installed with everything else, so `download.pytorch.org` and `download-r2.pytorch.org` have to be reachable. The build on PyPI brings about 5 GB of CUDA.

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

One folder in `ml/src/scenographist_ml/` and one with the same name in `ml/tests/`, each with an `__init__.py`. New dependencies go through `ml/pyproject.toml` with an exact version, and then `uv lock`.

## Going back

Nothing outside `ml/`, `docs/ml/` and `contracts/ml/` depends on this workspace. Reverting the commits removes it completely.
