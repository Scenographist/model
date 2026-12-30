"""The planner over the internal channel, asked in one process. `tests/native/operations.test.ts` starts it for real."""

import json
import threading
import time
from collections.abc import Mapping
from typing import Any

import pytest

from scenographist_ml.canonical import canonical
from scenographist_ml.data.files import frozen
from scenographist_ml.planner.ranking_worker import MAX_BYTES, build, rank, worker
from scenographist_ml.protocol import Failure, Job, Tensor


def job(**texts: bytes) -> Job:
    tensors: Mapping[str, Tensor] = {n: Tensor(n, "u8", (len(t),), t) for n, t in texts.items()}
    request: dict[str, Any] = {"caller": {"accountId": "a", "projectId": "project-1"}}
    return Job(request, tensors, threading.Event(), time.monotonic() + 60)


def sample() -> bytes:
    return canonical(frozen()[0][0].to_json()).encode()


def code(j: Job) -> str:
    with pytest.raises(Failure) as failure:
        rank(j)
    return failure.value.code


def test_it_ranks_and_calls_it_a_proposal() -> None:
    answer = json.loads(rank(job(sample=sample())).text)
    assert answer["context"] is None and answer["response"]["proposalOnly"] is True
    assert answer["response"]["scorer"] == {"id": "wishes/1", "learned": False}


def test_what_does_not_fit_is_refused() -> None:
    changed = json.loads(sample())
    changed["scene"]["revision"] += 1
    assert code(job()) == "INPUT_REFUSED"
    assert code(job(sample=sample(), other=b"{}")) == "INPUT_REFUSED"
    assert code(job(sample=sample(), context=b"{}")) == "INPUT_REFUSED", "a context without its scope"
    assert code(job(sample=sample(), context=b"{}", context_scope=b"{}")) == "INPUT_REFUSED"
    assert code(job(sample=b" " * (MAX_BYTES + 1))) == "INPUT_REFUSED"
    assert code(job(sample=canonical(changed).encode())) != "INPUT_REFUSED"


def test_a_cancelled_job_ranks_nothing() -> None:
    j = job(sample=sample())
    j.cancelled.set()
    assert code(j) == "CANCELLED"


def test_the_process_says_computed_and_names_its_source() -> None:
    w = worker()
    assert (w.evidence, w.build, sorted(w.handlers)) == ("computed", build(), [("planner.rank", 1)])
