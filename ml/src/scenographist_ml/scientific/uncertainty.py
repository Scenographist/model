"""How far an answer can be off when what goes into it is only known so well."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass

import numpy as np

from .checked import Refused, numbers

#: The straight-line rule is only trusted if it differs from the draws by less than this part.
LINEAR = 0.1
DRAWS = 4000


@dataclass(frozen=True)
class HowSure:
    """`deviation` and `low` to `high`, which holds 95 of 100 draws, come from the draws. None if there was no answer."""

    value: float | None
    deviation: float | None
    low: float | None
    high: float | None
    #: Part of the variance that comes from each input, by the straight-line rule. They add up to 1.
    share: Mapping[str, float]
    #: Whether the straight-line rule gives the same deviation. If not, `share` is only a hint.
    linear: bool
    #: Part of the draws without an answer, for example two pieces that do not touch.
    without_answer: float
    draws: int
    covers: str = "only the inputs named here, taken as independent and normally distributed; not what the formula leaves out"


def how_sure(ask: Callable[..., float | None], inputs: Mapping[str, tuple[float, float]], *, draws: int = DRAWS, seed: int = 238) -> HowSure:
    """Asks again with other inputs. Each input is a value and its standard deviation. The same seed gives the same answer.

    Where an input falls outside what `ask` accepts, the whole question is refused: the range is then too wide for the formula.
    """
    if not inputs or not 100 <= draws <= 1_000_000:
        raise Refused("OUT_OF_RANGE", "it needs inputs, and from 100 to a million draws")
    names = list(inputs)
    middle = numbers("inputs", [inputs[n][0] for n in names], (None,))
    spread = numbers("deviations", [inputs[n][1] for n in names], (None,), at_least=0)

    def at(x: np.ndarray) -> float:
        got = ask(**dict(zip(names, map(float, x), strict=True)))
        if got is None:
            return np.nan
        if not np.isfinite(got):
            raise Refused("NOT_FINITE", "an answer is not finite")
        return float(got)

    value = at(middle)
    slopes = np.array([(at(middle + step) - at(middle - step)) / 2 for step in np.diag(spread)])
    drawn = np.array([at(x) for x in np.random.default_rng(seed).normal(middle, spread, (draws, len(names)))])
    kept = drawn[~np.isnan(drawn)]
    total = float(np.sqrt(np.sum(slopes**2)))
    if len(kept) < 100:
        return HowSure(None if np.isnan(value) else value, None, None, None, {}, linear=False, without_answer=1 - len(kept) / draws, draws=draws)
    deviation = float(np.std(kept, ddof=1))
    low, high = np.quantile(kept, [0.025, 0.975])
    straight = bool(len(kept) == draws and abs(total - deviation) <= LINEAR * deviation + 1e-300)
    share = {n: float(s**2 / total**2) for n, s in zip(names, slopes, strict=True)} if 0 < total < np.inf else {}
    return HowSure(
        None if np.isnan(value) else value,
        deviation,
        float(low),
        float(high),
        share,
        linear=straight,
        without_answer=1 - len(kept) / draws,
        draws=draws,
    )
