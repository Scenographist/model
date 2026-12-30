import json
from collections.abc import Callable, Sequence
from typing import Any

import pytest

from scenographist_ml.canonical import MAX_SAFE_INTEGER
from scenographist_ml.errors import Refusal
from scenographist_ml.ingest import Item, ProjectionStore, Received

from .helpers import NOW, projection, remade


def raises(code: str, act: Callable[[], Any]) -> None:
    with pytest.raises(Refusal) as caught:
        act()
    assert caught.value.code == code


def derive(
    store: ProjectionStore,
    item: Item,
    compute: Callable[[Item], int],
    *,
    epoch: int = 4,
    now: int = NOW,
    project: str = "synthetic",
    recipe: str = "r",
) -> tuple[int, bool]:
    [got] = store.derive(project, "embed", [item], recipe, lambda items: [compute(i) for i in items], epoch=epoch, now_ms=now)
    return got.value, got.reused


def held(store: ProjectionStore, epoch: int = 4, now: int = NOW, project: str = "synthetic", use: str = "embed") -> tuple[Item, ...]:
    return store.items(project, use, epoch=epoch, now_ms=now)


def test_the_same_import_twice_changes_nothing_and_computes_nothing() -> None:
    store, calls = ProjectionStore(), list[str]()
    assert store.receive(projection()) == Received(3, 0, 0)

    def compute(item: Item) -> int:
        calls.append(item.id)
        return len(item.text)

    first = [derive(store, i, compute) for i in held(store)]
    assert store.receive(projection()) == Received(0, 3, 0)
    again = [derive(store, i, compute) for i in held(store)]
    assert [v for v, _ in first] == [v for v, _ in again] and all(reused for _, reused in again)
    assert len(calls) == 3
    assert derive(store, held(store)[0], compute, recipe="another model") == (first[0][0], False)


def test_a_record_that_is_no_longer_sent_takes_its_results_along() -> None:
    store = ProjectionStore()
    store.receive(projection())
    items = held(store)
    for item in items:
        derive(store, item, lambda _: 1)
    body = json.loads(remade())
    assert store.receive(projection(items=body["items"][1:])) == Received(0, 2, 1)
    assert store.held() == 2
    raises("NOT_HELD", lambda: derive(store, items[0], lambda _: 1))


def test_same_subject_from_replacement_sources_has_no_old_derived_values() -> None:
    store = ProjectionStore()
    initial = projection()
    store.receive(initial)
    for item in held(store):
        derive(store, item, lambda _: 1)
    store.settle(initial)
    replacement = json.loads(remade())["items"]
    replacement[0]["sources"] = ["e" * 64]
    assert store.receive(projection(items=replacement)) == Received(1, 2, 1)
    first, second, _ = held(store)
    assert derive(store, first, lambda _: 2) == (2, False)
    assert derive(store, second, lambda _: 2) == (1, True)


def test_a_new_epoch_removes_everything_of_the_project_and_of_no_other() -> None:
    store = ProjectionStore()
    for project in ("synthetic", "other"):
        store.receive(projection(project=project))
        for item in held(store, project=project):
            derive(store, item, lambda _: 1, project=project)
    assert store.revoke("synthetic", 5) == 3
    assert store.held() == 3 and len(held(store, project="other")) == 3
    raises("NOT_HELD", lambda: held(store))
    raises("NOT_HELD", lambda: held(store, epoch=5))
    raises("STALE_EPOCH", lambda: store.receive(projection()))
    raises("STALE_EPOCH", lambda: store.revoke("synthetic", 4))
    store.receive(projection(epoch=5))
    assert derive(store, held(store, epoch=5)[0], lambda _: 2, epoch=5) == (2, False)


def test_a_right_that_runs_out_ends_the_results_too() -> None:
    store = ProjectionStore()
    store.receive(projection())
    item = held(store)[0]
    derive(store, item, lambda _: 1)
    raises("RIGHTS_EXPIRED", lambda: derive(store, item, lambda _: 1, now=9_000))
    assert store.held() == 0
    raises("NOT_HELD", lambda: held(store))


def test_nothing_crosses_a_project_or_a_use() -> None:
    store = ProjectionStore()
    store.receive(projection())
    store.receive(projection(project="other"))
    mine = held(store)[0]
    raises("NOT_HELD", lambda: held(store, project="third"))
    raises("NOT_HELD", lambda: held(store, use="cite"))
    raises("NOT_HELD", lambda: held(store, epoch=3))
    raises("NOT_HELD", lambda: derive(store, mine, lambda _: 1, project="other"))


def test_a_withdrawal_during_the_work_throws_its_result_away() -> None:
    store = ProjectionStore()
    store.receive(projection())

    def slow(_: Item) -> int:
        store.revoke("synthetic", 5)
        return 1

    raises("ACCESS_WITHDRAWN", lambda: derive(store, held(store)[0], slow))
    assert store.held() == 0


def test_a_projection_is_dropped_without_a_new_epoch_and_stays_away() -> None:
    store = ProjectionStore()
    older, newer = projection(), projection(issuedAt=NOW, items=json.loads(remade())["items"][1:])
    store.receive(older)
    for item in held(store):
        derive(store, item, lambda _: 1)
    assert (store.drop("synthetic", "0" * 64), store.drop("other", older.digest)) == (0, 0)
    assert store.drop("synthetic", older.digest) == 3 and store.held() == 0
    raises("NOT_HELD", lambda: held(store))
    raises("ACCESS_WITHDRAWN", lambda: store.receive(older))
    assert store.receive(newer) == Received(2, 0, 0)
    # The order to drop can come first.
    late = projection(issuedAt=NOW, use="cite")
    store.drop("synthetic", late.digest)
    raises("ACCESS_WITHDRAWN", lambda: store.receive(late))


def test_an_older_projection_brings_no_removed_record_back() -> None:
    store = ProjectionStore()
    store.receive(projection(items=json.loads(remade())["items"][1:]))
    raises("STALE_PROJECTION", lambda: store.receive(projection(issuedAt=NOW - 1)))
    assert len(held(store)) == 2


def test_a_wrong_number_of_values_is_refused() -> None:
    store = ProjectionStore()
    store.receive(projection())
    for count in (0, 2):

        def compute(_: Sequence[Item], count: int = count) -> list[int]:
            return [1] * count

        with pytest.raises(Refusal, match="DERIVED_COUNT"):
            store.derive("synthetic", "embed", held(store)[:1], "r", compute, epoch=4, now_ms=NOW)
    assert store.held() == 0


def test_the_cache_has_an_end() -> None:
    store = ProjectionStore(max_derived=2)
    store.receive(projection())
    items = held(store)
    for item in items:
        derive(store, item, lambda _: 1)
    assert store.held() == 2
    assert derive(store, items[0], lambda _: 7) == (7, False)
    empty = projection(items=[], expiresAt=MAX_SAFE_INTEGER)
    assert store.receive(empty) == Received(0, 0, 3) and store.held() == 0


def test_only_what_is_missing_is_computed_and_the_order_stays() -> None:
    store, asked = ProjectionStore(), list[int]()
    store.receive(projection())
    items = held(store)

    def compute(some: Sequence[Item]) -> list[str]:
        asked.append(len(some))
        return [i.id for i in some]

    store.derive("synthetic", "embed", [items[1]], "r", compute, epoch=4, now_ms=NOW)
    got = store.derive("synthetic", "embed", items, "r", compute, epoch=4, now_ms=NOW)
    assert [d.value for d in got] == [i.id for i in items] and [d.reused for d in got] == [False, True, False]
    assert asked == [1, 2]
