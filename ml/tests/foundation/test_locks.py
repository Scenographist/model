"""The two locks agree where they meet, and the one for the CPU holds nothing for a card."""

import tomllib
from pathlib import Path
from typing import Any

ML = Path(__file__).resolve().parents[2]


def packages(where: Path) -> dict[str, dict[str, Any]]:
    lock = tomllib.loads((where / "uv.lock").read_text())
    return {f"{p['name']} {p['version']}": p for p in lock["package"]}


def test_no_package_for_a_card_is_in_the_cpu_lock() -> None:
    names = set(packages(ML))
    assert not [n for n in names if n.startswith(("nvidia", "cuda", "triton"))] and "torch 2.16.0+cpu" in names
    assert any(n.startswith("nvidia") for n in packages(ML / "profiles/cuda"))


def test_both_profiles_use_the_same_versions() -> None:
    cpu, cuda = packages(ML), packages(ML / "profiles/cuda")
    shared = {n.split()[0] for n in cpu} & {n.split()[0] for n in cuda}
    assert len(shared) > 15
    for name in shared - {"scenographist-ml", "torch"}:
        assert {n for n in cpu if n.split()[0] == name} == {n for n in cuda if n.split()[0] == name}


def test_every_file_has_a_digest() -> None:
    for where in (ML, ML / "profiles/cuda"):
        for name, p in packages(where).items():
            files = [*p.get("wheels", []), *([p["sdist"]] if "sdist" in p else [])]
            assert all(f["hash"].startswith("sha256:") for f in files) and (files or "editable" in p["source"] or "virtual" in p["source"]), name


def test_no_package_that_downloads_models_is_locked() -> None:
    for where in (ML, ML / "profiles/cuda"):
        assert not [n for n in packages(where) if n.split()[0] in ("huggingface-hub", "transformers", "hf-xet", "requests", "httpx")]
