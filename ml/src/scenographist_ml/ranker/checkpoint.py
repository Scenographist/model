"""Checkpoints: tensors in safetensors, everything else in a manifest that is written last.

All files are written into a hidden folder beside the target, read back, and appear under their name in one step.
A directory without a manifest is refused.
"""

import ctypes
import errno
import os
import re
import shutil
import sys
import tempfile
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any, Literal

import torch
from torch import Tensor

from ..canonical import Json, digest_of, parse_json, sha256_hex
from ..data.features import CANDIDATE_FEATURES, FEATURE_VERSION, SCENE_FEATURES
from ..data.scene import VOCABULARY
from ..errors import Refusal, need
from ..runtime.artifacts import from_bytes, pretty, read_file, shapes_of, to_bytes, write_new
from ..runtime.tensors import environment
from .config import Recipe, read_recipe
from .lifecycle import refuse_unfinished
from .loop import Progress
from .model import Ranker, build

CHECKPOINT_SCHEMA = "scenographist-model.ranker-checkpoint/v1"
#: `initial` holds random numbers and `paused` a run that has not ended. Only `trained` may score.
type Kind = Literal["initial", "paused", "trained"]
#: Start of the name of a folder that is still being written.
STAGING = ".staging-"
_FIELDS = {
    "schema", "kind", "recipe", "codeRevision", "codeSha256", "dataManifestSha256", "grant", "progress", "files",
    "featureNames", "vocabulary", "environment", "sha256",
}  # fmt: skip


def optimizer_tensors(optimizer: torch.optim.AdamW) -> dict[str, Tensor]:
    """The running means and step counts of AdamW, by the number of the parameter."""
    state = optimizer.state_dict()["state"]
    return {f"{i}.{k}": v.to(torch.float64) if k == "step" else v for i, own in state.items() for k, v in own.items() if isinstance(v, Tensor)}


def load_optimizer(optimizer: torch.optim.AdamW, tensors: Mapping[str, Tensor]) -> None:
    state: dict[int, dict[str, Tensor]] = {}
    for name, t in tensors.items():
        i, _, key = name.partition(".")
        state.setdefault(int(i), {})[key] = t.to(torch.float32) if key == "step" else t.clone()
    optimizer.load_state_dict({**optimizer.state_dict(), "state": state})


def save(
    directory: Path, kind: Kind, state: Mapping[str, Tensor], recipe: Recipe, *, code_revision: str, manifest_sha256: str,
    grant: str | None, progress: Progress | None = None, optimizer: torch.optim.AdamW | None = None, current: Mapping[str, Tensor] | None = None,
    before_publish: Callable[[str], None] = lambda _: None,
) -> dict[str, Json]:  # fmt: skip
    """`state` is what a scorer loads. `current` and `optimizer` are what a stopped run needs to go on.

    `before_publish` gets the digest of the manifest when everything is written and checked. If it refuses, nothing appears.
    """
    need(re.fullmatch(r"[0-9a-f]{40}", code_revision) and re.fullmatch(r"[0-9a-f]{64}", manifest_sha256), "CHECKPOINT_REFUSED", "full digests")
    at = progress or Progress()
    need((kind != "initial") == (grant is not None), "CHECKPOINT_REFUSED", "learned weights name their permission, and nothing else has one")
    need(kind == "initial" or 0 <= at.best_epoch < at.epoch <= at.step, "CHECKPOINT_REFUSED", "no epoch was finished, so nothing was learned")
    need(not directory.exists(), "ARTIFACT_EXISTS", f"{directory.name} is already there")
    directory.parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix=STAGING, dir=directory.parent))
    files: dict[str, Json] = {}
    parts = {"weights": state, "current": current, "optimizer": optimizer_tensors(optimizer) if optimizer else None}
    try:
        for name, tensors in parts.items():
            if tensors is not None:
                digest = write_new(stage / f"{name}.safetensors", to_bytes(tensors))
                shapes: dict[str, Json] = {k: [t, list(s)] for k, (t, s) in shapes_of(tensors).items()}
                files[name] = {"sha256": digest, "tensors": shapes}
        body: dict[str, Json] = {
            "schema": CHECKPOINT_SCHEMA, "kind": kind, "recipe": recipe.to_json(), "codeRevision": code_revision, "codeSha256": code_digest(),
            "dataManifestSha256": manifest_sha256,
            "grant": grant, "vocabulary": VOCABULARY, "environment": environment(), "files": files,
            "progress": {"epoch": at.epoch, "step": at.step, "best": at.best if at.best_epoch >= 0 else None, "bestEpoch": at.best_epoch,
                         "seconds": at.seconds},
            "featureNames": {"version": FEATURE_VERSION, "scene": list(SCENE_FEATURES), "candidate": list(CANDIDATE_FEATURES)},
        }  # fmt: skip
        manifest = {**body, "sha256": digest_of(body)}
        write_new(stage / "manifest.json", pretty(manifest))
        written = read_manifest(stage)
        for name in files:
            read_tensors(stage, written, name)  # type: ignore[arg-type]
        _sync(stage)
        before_publish(str(manifest["sha256"]))
        _publish_new_directory(stage, directory)
        _sync(directory.parent)
    finally:
        shutil.rmtree(stage, ignore_errors=True)
    return manifest


def _publish_new_directory(stage: Path, destination: Path) -> None:
    """Atomically publish a directory, including when a competitor reserved an empty destination."""
    source, target = os.fsencode(stage), os.fsencode(destination)
    libc = ctypes.CDLL(None, use_errno=True)
    try:
        if sys.platform == "linux":
            # AT_FDCWD (-100), RENAME_NOREPLACE (1).
            result = libc.renameat2(-100, source, -100, target, 1)
        elif sys.platform == "darwin":
            # RENAME_EXCL (4).
            result = libc.renamex_np(source, target, 4)
        else:
            raise Refusal("PLATFORM_REFUSED", "checkpoint publication needs an atomic no-replace directory rename")
    except AttributeError as error:
        raise Refusal("PLATFORM_REFUSED", "the atomic no-replace rename is unavailable") from error
    if result:
        error_number = ctypes.get_errno()
        if error_number in (errno.EEXIST, errno.ENOTEMPTY):
            raise Refusal("ARTIFACT_EXISTS", f"{destination.name} is already there")
        if error_number in (errno.ENOSYS, errno.EINVAL, errno.ENOTSUP):
            raise Refusal("PLATFORM_REFUSED", "the filesystem does not support a no-replace directory rename")
        raise OSError(error_number, os.strerror(error_number), destination)


def _sync(folder: Path) -> None:
    """Writes the names in a folder to the disk, not only the files."""
    handle = os.open(folder, os.O_RDONLY)
    try:
        os.fsync(handle)
    finally:
        os.close(handle)


def code_digest() -> str:
    """Of every source file in this package, as it lies on the disk now."""
    root = Path(__file__).resolve().parents[1]
    return digest_of({str(p.relative_to(root)): sha256_hex(p.read_bytes()) for p in sorted(root.rglob("*.py"))})


def read_manifest(directory: Path) -> dict[str, Any]:
    m: dict[str, Any]
    need((directory / "manifest.json").exists(), "CHECKPOINT_INCOMPLETE", "there is no manifest, so the run did not finish writing")
    m = parse_json(read_file(directory, "manifest.json", 1024 * 1024))
    need(isinstance(m, dict) and set(m) == _FIELDS and m["schema"] == CHECKPOINT_SCHEMA, "CHECKPOINT_REFUSED", "another kind of file")
    need(digest_of({k: v for k, v in m.items() if k != "sha256"}) == m["sha256"], "CHECKPOINT_REFUSED", "the manifest was changed")
    need(m["kind"] in ("initial", "paused", "trained") and (m["kind"] != "initial") == bool(m["grant"]), "CHECKPOINT_REFUSED", "kind and permission")
    p = m["progress"]
    need(m["kind"] == "initial" or 0 <= p["bestEpoch"] < p["epoch"] <= p["step"], "CHECKPOINT_REFUSED", "no epoch was finished")
    names = {"version": FEATURE_VERSION, "scene": list(SCENE_FEATURES), "candidate": list(CANDIDATE_FEATURES)}
    need(m["featureNames"] == names and m["vocabulary"] == VOCABULARY, "CHECKPOINT_REFUSED", "made for other features or operations")
    return dict(m)


def read_tensors(directory: Path, manifest: Mapping[str, Any], name: Literal["weights", "current", "optimizer"]) -> dict[str, Tensor]:
    entry = manifest["files"].get(name)
    if entry is None:
        raise Refusal("CHECKPOINT_INCOMPLETE", f"it holds no {name}")
    shapes = {k: (t, tuple(s)) for k, (t, s) in entry["tensors"].items()}
    return from_bytes(read_file(directory, f"{name}.safetensors"), entry["sha256"], shapes)


def load_ranker(directory: Path, expected_sha256: str) -> tuple[Ranker, dict[str, Any]]:
    """`expected_sha256` is the digest of the manifest that somebody approved. A directory cannot vouch for itself."""
    manifest = read_manifest(directory)
    need(manifest["sha256"] == expected_sha256, "CHECKPOINT_REFUSED", "not the checkpoint that was asked for")
    if manifest["kind"] == "trained":
        refuse_unfinished(directory, expected_sha256)
    recipe = read_recipe(manifest["recipe"])
    model = build(recipe.architecture, 0)
    state = read_tensors(directory, manifest, "weights")
    need(shapes_of(state) == shapes_of(model.state_dict()), "CHECKPOINT_REFUSED", "the tensors do not fit the architecture")
    model.load_state_dict(state)
    return model.eval(), manifest


def product_manifest(manifest: Mapping[str, Any], version: str) -> dict[str, Json]:
    """The product's `scenographist.ranker-artifact/v1`, for trained weights only."""
    need(manifest["kind"] == "trained", "CHECKPOINT_REFUSED", "random numbers are not offered as an artifact")
    return {
        "schema": "scenographist.ranker-artifact/v1", "version": version, "codeRevision": manifest["codeRevision"],
        "dataManifestDigest": manifest["dataManifestSha256"], "vocabularyVersion": VOCABULARY,
        "weightsSha256": manifest["files"]["weights"]["sha256"], "thresholdsVersion": "1",
    }  # fmt: skip


def state_digest(state: Mapping[str, Tensor]) -> str:
    return sha256_hex(to_bytes(state))
