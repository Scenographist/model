import json
import subprocess
import sys
from pathlib import Path

import pytest

from scenographist_ml.engineering import source_check
from scenographist_ml.engineering.source_check import MAX_FINDINGS, RULES, check

BAD = {
    "import torch\ntorch.load(p)": "unsafe-load",
    "import torch as t\nt.load(p, weights_only=False)": "unsafe-load",
    "from pickle import loads as read\nread(b)": "unsafe-load",
    "import numpy as np\nnp.load(p, allow_pickle=flag)": "unsafe-load",
    "import yaml\nyaml.load(t)": "unsafe-load",
    "import yaml\nyaml.unsafe_load(t)": "unsafe-load",
    "import numpy as np\nnp.load(p, None, True)": "unsafe-load",
    "import random\nrandom.random()": "global-random",
    "from random import shuffle as mix\nmix(x)": "global-random",
    "M.from_pretrained(n, local_files_only=True, trust_remote_code=True)": "remote-code",
    "from transformers import AutoModel\nAutoModel.from_pretrained(n)": "download",
    "import torch.hub\ntorch.hub.load(a, b)": "download",
    "x = 1\neval(text)": "runs-text",
    "import subprocess\nsubprocess.run(c, shell=True)": "runs-text",
    "import numpy.random as r\nr.shuffle(x)": "global-random",
    "import numpy as np\nnp.load(p, **o)": "unsafe-load",
    "import subprocess\nsubprocess.run(c, **o)": "runs-text",
    "M.from_pretrained(n, local_files_only=True, **o)": "remote-code",
    "def f():\n    import json as pickle\nimport pickle\npickle.load(p)": "unsafe-load",
}
GOOD = [
    "import torch\ntorch.load(p, weights_only=True)",
    "import numpy as np\nnp.load(p, allow_pickle=False)\nnp.random.default_rng(1).normal()",
    "import yaml\nyaml.load(t, Loader=yaml.SafeLoader)",
    "M.from_pretrained(n, local_files_only=True)",
    "import random\nrandom.Random(1).random()",
    "def f(random):\n    random.draw()",
    "model.eval()\n'eval(text)'  # torch.load(p)",
]


@pytest.mark.parametrize(("text", "rule"), BAD.items())
def test_it_names_the_line(text: str, rule: str) -> None:
    out = check(text)
    assert out["findings"] == [{"line": text.count("\n") + 1, "rule": rule}]
    assert rule in RULES


@pytest.mark.parametrize("text", GOOD)
def test_the_safe_form_is_not_named(text: str) -> None:
    assert check(text)["findings"] == []


def test_an_import_below_its_use_still_counts() -> None:
    assert check("def f(p):\n    return torch.load(p)\nimport torch")["findings"] == [{"line": 2, "rule": "unsafe-load"}]


def test_what_cannot_be_read_says_so() -> None:
    assert (check("def f(:\n")["parsed"], check("def f(:\n")["line"]) == (False, 1)
    assert check("x = '\0'")["parsed"] is False
    assert check("#" * (512 * 1024 + 1))["reason"] == "too-large"
    assert check("-" * 200_000 + "1")["parsed"] is False
    many = check("eval(x)\n" * (MAX_FINDINGS + 5))
    assert many["more"] == 5


def test_it_reads_and_never_runs(tmp_path: Path) -> None:
    mark = tmp_path / "ran"
    text = f"open({str(mark)!r}, 'w').write('x')\nimport no_such_module\n"
    run = subprocess.run([sys.executable, "-I", source_check.__file__], input=json.dumps({"text": text}).encode(), capture_output=True, check=True)
    assert json.loads(run.stdout)["parsed"] is True
    assert not mark.exists()


def test_a_file_that_makes_a_huge_tree_ends_in_an_answer() -> None:
    text = json.dumps({"text": "a\n" * (256 * 1024)}).encode()
    run = subprocess.run([sys.executable, "-I", "-S", source_check.__file__], input=text, capture_output=True, check=True)
    assert json.loads(run.stdout)["reason"] in (None, "too-large")
