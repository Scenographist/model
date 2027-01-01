from fractions import Fraction
from random import Random

import pytest

from scenographist_ml.dimensions.fields.forms import Length, extrude, profile, sweep
from scenographist_ml.errors import Refusal


def test_oblique_section_uses_local_elevation_and_exact_mixed_units() -> None:
    base = profile(((0, 0), (2, 0), (2, 3), (0, 3), (0, 0)), "m", frame="section-base")
    solid = sweep(base, (Length("300", "cm"), Length("-1000", "mm"), Length("4", "m")), bottom=Length("-1", "m"))
    midway = solid.section(Length("1000", "mm"))
    assert midway == profile((("3/2", "-1/2"), ("7/2", "-1/2"), ("7/2", "5/2"), ("3/2", "5/2"), ("3/2", "-1/2")), "m", frame="section-base")
    assert solid.volume_m3 == 24
    assert solid.section(Length("4", "m")) is None
    for cap in ("-1", "3"):
        with pytest.raises(Refusal, match="SECTION_BOUNDARY"):
            solid.section(Length(cap, "m"))
    assert sweep(base, (Length("0", "m"), Length("0", "m"), Length("4", "m"))) == extrude(base, Length("4", "m"))


def test_translated_rectangles_preserve_area_and_relative_vertices() -> None:
    choices = Random(473)  # noqa: S311 synthetic test data
    for _ in range(120):
        width, depth, rise = (choices.randrange(1, 21) for _ in range(3))
        dx, dy = (choices.randrange(-20, 21) for _ in range(2))
        part = Fraction(choices.randrange(1, 20), 20)
        profile_at_zero = profile(((0, 0), (width, 0), (width, depth), (0, depth), (0, 0)), "m")
        solid = sweep(profile_at_zero, (Length(str(dx), "m"), Length(str(dy), "m"), Length(str(rise), "m")))
        cut = solid.section(Length(str(part * rise), "m"))
        assert cut is not None
        assert cut.vertices[0] == (part * dx, part * dy)
        root_x, root_y = cut.vertices[0]
        assert tuple((x - root_x, y - root_y) for x, y in cut.vertices) == profile_at_zero.vertices
        assert cut.area_m2 == width * depth
        assert solid.volume_m3 == width * depth * rise


@pytest.mark.parametrize(
    ("run", "rise", "reason"),
    [
        (Length("1", "m"), Length("0", "m"), "DEGENERATE_SWEEP"),
        (Length("1", "m"), Length("-1", "m"), "NEGATIVE_LENGTH"),
        (Length("1", "px"), Length("1", "m"), "SCALE_NEEDED"),
        (Length("2", "m"), Length("1", "m"), "LENGTH_REFUSED"),
    ],
)
def test_invalid_displacements_refuse(run: Length, rise: Length, reason: str) -> None:
    base = profile(((9998, 0), (9999, 0), (9999, 1), (9998, 1), (9998, 0)), "m")
    with pytest.raises(Refusal, match=reason):
        sweep(base, (run, Length("0", "m"), rise))
