"""Four original measured shells and fixtures for the orthogonal programme subset."""

from dataclasses import replace

from scenographist_ml.design.layouts.programme import Block, Nearby, Opening, Preference, Programme, Route, View

SCENES = ("gallery", "black-box", "film-set", "exhibition-stand")


def authored(name: str, *, fillers: int = 0) -> Programme:
    kind = {
        "gallery": ("display", "interpretation", "pause", "storage", 6000),
        "black-box": ("performance", "masking", "backstage", "control", 6500),
        "film-set": ("subject", "scenery", "holding", "technical", 6200),
        "exhibition-stand": ("demo", "welcome", "meeting", "service", 5800),
    }[name]
    focus, scenery, support, anchor, divider = kind
    blocks = (
        Block("focus", focus, (4500, 3300), 1200, 1000, 1500, False, ((4500, 3300), (7300, 4000))),
        Block("scenery", scenery, (7600, 2500), 900, 1100, 1900, False, ((7600, 2500), (4700, 4700))),
        Block("support", support, (5500, 7500), 1200, 1100, 1250, False, ((5500, 7500), (8000, 9600))),
        Block("anchor", anchor, (6000, 9500), 1000, 1000, 1700, True),
    )
    extras = tuple(Block(f"filler-{i}", "fixture-fill", (3200 + (i % 10) * 200, 8300 + (i // 10) * 200), 160, 160, 400, True) for i in range(fillers))
    return Programme(
        name,
        7,
        True,
        12000,
        12000,
        4200,
        divider,
        200,
        blocks + extras,
        (Opening("entry", 2000, 1700, 2500), Opening("alternate", 10000, 1800, 2400)),
        (Route("circulation", "entry", 1500, 10500, 425, 2050), Route("alternate-clear", "alternate", 1500, 10500, 600, 2050)),
        (View("audience" if name in ("gallery", "black-box") else "camera", (6100, 2250, 1500), "focus", 1100),),
        (Nearby("anchor", "support", 2800),),
        (Preference("focus", (4500, 3300), 5), Preference("support", (8000, 9600), 2)),
    )


def mirrored(programme: Programme) -> Programme:
    def mirror(at: tuple[int, int]) -> tuple[int, int]:
        return programme.width - at[0], at[1]

    return replace(
        programme,
        blocks=tuple(replace(b, start=mirror(b.start), sites=tuple(map(mirror, b.sites))) for b in programme.blocks),
        openings=tuple(replace(d, x=programme.width - d.x) for d in programme.openings),
        views=tuple(replace(v, eye=(programme.width - v.eye[0], v.eye[1], v.eye[2])) for v in programme.views),
        preferences=tuple(replace(p, at=mirror(p.at)) for p in programme.preferences),
    )
