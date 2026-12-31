from dataclasses import replace
from hashlib import sha256

import pytest

from scenographist_ml.errors import Refusal
from scenographist_ml.world.traversal import Asset, Body, Bounds, Cell, Obstacle, Portal, Scope, Stop, World, compile_traversal
from scenographist_ml.world.traversal.stream import Cache, Input, Selection, replay

BODY = Body(radius_m=0.3, height_m=1.8)


def fixture(*, count: int = 10, origin: float = 0) -> tuple[World, tuple[bytes, ...]]:
    payloads = tuple(bytes([i]) * 32 for i in range(count))
    detail = b"f" * 24
    scope = Scope(project="gallery", take_digest="a" * 64, revision=2, expires_ms=1000)
    cells = tuple(
        Cell(
            id=str(i),
            floor="lower",
            y_m=0,
            headroom_m=3,
            walkable=Bounds(low=(origin + i * 4, -2), high=(origin + i * 4 + 4, 2)),
            hub=(origin + i * 4 + 2, 0),
            proxy=Asset(digest=sha256(payload).hexdigest(), size=len(payload)),
            detail=Asset(digest=sha256(detail).hexdigest(), size=len(detail)),
        )
        for i, payload in enumerate(payloads)
    )
    portals = tuple(
        Portal(id=f"door{i}", cells=(str(i), str(i + 1)), width_m=1, height_m=2.2, position=(origin + (i + 1) * 4, 0)) for i in range(count - 1)
    )
    stops = tuple(
        Stop(id=f"stop{i}", work=f"work{i}", cell=c.id, position=c.hub, label=f"Room {i}", caption=f"Caption {i}", alternate=f"Plan for work {i}")
        for i, c in enumerate(cells)
    )
    return World(scope=scope, cells=cells, portals=portals, stops=stops, spawn="stop0"), payloads


def test_checked_route_failures_and_boundary() -> None:
    world, _ = fixture(count=4, origin=9980)
    a, b, c, d = world.cells
    p, q, r = world.portals
    assert compile_traversal(world, BODY).stops[-1].cells == ("0", "1", "2", "3")
    variants = [
        (replace(world, portals=(replace(p, open=False), q, r)), "door closed"),
        (replace(world, portals=(replace(p, width_m=0.5), q, r)), "opening too small"),
        (replace(world, cells=(a, replace(b, floor="upper", y_m=3), c, d)), "unverified floor transition"),
        (replace(world, cells=(a, replace(b, proxy=None), c, d)), "proxy or usable floor unavailable"),
        (replace(world, portals=(replace(p, cells=("0", "3")), q, r)), "opening is not on a shared edge"),
    ]
    obstruction = Obstacle(footprint=Bounds(low=(9983.5, -0.2), high=(9983.6, 0.2)), bottom_m=0, top_m=1)
    variants.append((replace(world, cells=(replace(a, obstacles=(obstruction,)), b, c, d)), "swept body intersects obstacle"))
    for candidate, reason in variants:
        checked = compile_traversal(candidate, BODY)
        assert reason in dict(checked.portal_refusals).values()
        assert checked.stops[-1].cells is None and checked.stops[-1].stop.alternate
    with pytest.raises(Refusal, match="SPAWN"):
        compile_traversal(replace(world, cells=(replace(a, proxy=None), b, c, d)), BODY)
    with pytest.raises(Refusal, match="CELL"):
        compile_traversal(replace(world, cells=(replace(a, hub=(10_001, 0)), b, c, d)), BODY)
    with pytest.raises(Refusal, match="ALTERNATE"):
        compile_traversal(replace(world, portals=(), stops=(*world.stops[:-1], replace(world.stops[-1], alternate=None))), BODY)


def test_ten_rooms_stream_with_cancel_restart_and_detail_loss() -> None:
    world, payloads = fixture()
    checked = compile_traversal(world, BODY)
    cache = Cache(checked, memory_bytes=64)
    scope = world.scope
    # Link model sends 8 bytes per tick and accepts only when the expected count arrives.
    tick = 0
    for i, data in enumerate(payloads):
        if i:
            with pytest.raises(Refusal, match="PAUSED"):
                cache.cross(scope, str(i), now_ms=tick)
        request = cache.request(scope, str(i), "proxy", now_ms=tick)
        assert request is not None
        if i == 4:
            cache.cancel()
            tick += 2
            assert cache.accounted_bytes == 64
            with pytest.raises(Refusal, match="PREFETCH"):
                cache.request(scope, str(i), "proxy", now_ms=tick)
            cache.finish_cancel(request)
            retried = cache.request(scope, str(i), "proxy", now_ms=tick)
            assert retried is not None and retried.epoch != request.epoch
            with pytest.raises(Refusal, match="STALE_CELL"):
                cache.accept(request, data, scope=scope, now_ms=tick)
            request = retried
        tick += len(data) // 8
        cache.accept(request, data, scope=scope, now_ms=tick)
        if i:
            cache.cross(scope, str(i), now_ms=tick)
        assert cache.accounted_bytes <= 64
    assert (cache.peak, cache.bytes_loaded, tick, cache.active) == (64, 320, 42, "9")
    revisit = cache.request(scope, "8", "proxy", now_ms=tick)
    assert revisit is None
    cache.cross(scope, "8", now_ms=tick)

    no_detail_world = replace(world, cells=(replace(world.cells[0], detail=None), *world.cells[1:]))
    no_detail = Cache(compile_traversal(no_detail_world, BODY), 64)
    with pytest.raises(Refusal, match="TIER_UNAVAILABLE"):
        no_detail.request(scope, "0", "detail", now_ms=0)
    assert no_detail.traversal.spawn.caption == "Caption 0"
    with pytest.raises(Refusal, match="CELL_SCOPE"):
        no_detail.request(scope, "9", "proxy", now_ms=0)
    with pytest.raises(Refusal, match="SCOPE"):
        no_detail.request(replace(scope, project="other"), "0", "proxy", now_ms=0)
    early = no_detail.request(scope, "0", "proxy", now_ms=0)
    assert early is not None
    with pytest.raises(Refusal, match="SCOPE"):
        no_detail.accept(early, payloads[0], scope=scope, now_ms=1000)
    with pytest.raises(Refusal, match="CELL_BYTES"):
        no_detail.accept(early, payloads[1], scope=scope, now_ms=1)


def test_detail_eviction_keeps_collision_and_plan_input() -> None:
    world, payloads = fixture(count=2)
    checked = compile_traversal(world, BODY)
    cache = Cache(checked, 64)
    a = cache.request(world.scope, "0", "proxy", now_ms=0)
    assert a
    cache.accept(a, payloads[0], scope=world.scope, now_ms=1)
    detail = cache.request(world.scope, "0", "detail", now_ms=1)
    assert detail
    cache.accept(detail, b"f" * 24, scope=world.scope, now_ms=2)
    b = cache.request(world.scope, "1", "proxy", now_ms=3)
    assert b and cache.accounted_bytes == 64
    cache.accept(b, payloads[1], scope=world.scope, now_ms=8)
    cache.cross(world.scope, "1", now_ms=8)
    for device in ("keyboard", "touch", "gamepad"):
        select = Input(device=device, action="select", stop="stop1")
        plan = Input(device=device, action="plan")
        walk = Input(device=device, action="walk")
        assert replay(checked, (select, plan)) == Selection(stop="stop1", view="plan")
        assert replay(checked, (select, plan, walk)) == Selection(stop="stop1", view="walk")
