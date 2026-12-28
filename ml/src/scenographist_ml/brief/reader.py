"""Reads one brief against one frozen scene: a request in exact numbers, one question, or a refusal.

It is a small grammar and no model. Every word has to be used up. One that is left over ends in a question, because a word
that is skipped may be the one that turns the meaning round. Steps are read in order, and a later one sees what the
earlier ones did. Directions are those of the product (`shared/spatial-meaning.ts`).
"""

import itertools
import math
import re
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from fractions import Fraction
from typing import Literal, get_args

from ..canonical import Json, digest_of
from ..data.scene import TICKS_PER_SECOND, SceneObject, half_extents
from ..errors import need
from .quantity import Amount, read
from .words import LOCALES, WORDS, Locale, fold
from .world import Exact, Viewpoint, World, exact, gap, turned, upright

type Ask = Literal[
    "contradiction", "unknown-object", "which-object", "condition", "ambiguous-number", "missing-unit", "missing-amount", "whose-side",
    "which-measure", "not-understood"
]  # fmt: skip
type Deny = Literal["unsupported-action", "locked", "not-permitted", "cue-muted"]
#: The first one that is open is asked. What the others mean can depend on it.
ORDER: tuple[Ask, ...] = get_args(Ask.__value__)
MAX_TEXT = 2_000
VERBS = frozenset("MOVE TURN FACE KEEP START DELAY HASTEN HIDE SEE TOUCH INPLACE BAD".split())
#: On the floor, as x and z, for somebody who looks along +z: their left is +x.
SIDES: Mapping[str, tuple[int, int]] = {"LEFT": (1, 0), "RIGHT": (-1, 0), "FRONT": (0, 1), "BACK": (0, -1)}
#: The same for everybody. The performer looks at the audience, along +z.
FIXED: Mapping[str, tuple[int, int, int]] = {
    "STAGELEFT": (1, 0, 0), "STAGERIGHT": (-1, 0, 0), "HOUSELEFT": (-1, 0, 0), "HOUSERIGHT": (1, 0, 0), "UPSTAGE": (0, 0, -1), "DOWNSTAGE": (0, 0, 1),
    "UP": (0, 1, 0), "DOWN": (0, -1, 0),
}  # fmt: skip
AXES: Mapping[str, tuple[int, int, int]] = {"AXISX": (1, 0, 0), "AXISY": (0, 1, 0), "AXISZ": (0, 0, 1)}
#: "along -x" says the way, and a minus sign in front of the amount as well would say it twice.
SIGNED: Mapping[str, tuple[int, int, int]] = {f"{k}{g}": (x * n, y * n, z * n) for k, (x, y, z) in AXES.items() for g, n in (("+", 1), ("-", -1))}
#: Two lengths this close are the same length, in metres. The product's scorer uses the same number.
SAME = 1e-3
STAGE = frozenset(FIXED) - {"UP", "DOWN"}


@dataclass(frozen=True, slots=True)
class Token:
    sign: str
    start: int
    end: int
    ids: frozenset[str] = frozenset()
    part: bool = False
    amount: Amount | None = None


@dataclass(frozen=True, slots=True)
class Want:
    """One thing that is asked for."""

    kind: Literal["move", "turn", "gap", "sees", "hides", "cue", "protect"]
    ids: tuple[str, ...]
    #: Where it is in the text.
    span: tuple[int, int]
    #: By how far the middle moves in metres.
    by: Exact | None = None
    #: The yaw in degrees, the clear space in metres, or the start of a cue in seconds.
    value: Fraction | None = None
    #: Whose left and right it was, or what else the direction comes from.
    frame: str | None = None
    #: The parts of the text that a value was read from. What is not in it was looked up in the scene.
    said: tuple[tuple[int, int], ...] = ()
    #: Numbers of the earlier wants whose result this one starts from.
    after: tuple[int, ...] = ()


@dataclass(frozen=True, slots=True)
class Question:
    about: Ask
    span: tuple[int, int]
    #: Words that would settle it, put in place of the span. Empty if the person has to write their own.
    options: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class Reading:
    status: Literal["proceed", "ask", "refuse"]
    text: str
    locale: Locale
    #: Digest of everything that it was read against.
    world: str
    wants: tuple[Want, ...] = ()
    question: Question | None = None
    #: Everything else that is open, by topic. Only `question` is put to the person.
    missing: tuple[Ask, ...] = ()
    refused: Deny | None = None
    refused_ids: tuple[str, ...] = ()

    def meaning(self) -> dict[str, Json]:
        """The end of it: how far each thing moves in all, how it stands, when each cue starts."""
        out: dict[str, Json] = {}
        moves: dict[str, list[Fraction]] = {}
        for w in self.wants:
            if w.by is not None:
                moves[w.ids[0]] = [a + b for a, b in zip(moves.get(w.ids[0], [Fraction(0)] * 3), w.by, strict=True)]
        turns: dict[str, Json] = {w.ids[0]: round(float(w.value), 9) for w in self.wants if w.kind == "turn" and w.value is not None}
        cues: dict[str, Json] = {w.ids[0]: _text(w.value) for w in self.wants if w.kind == "cue" and w.value is not None}
        pairs: dict[str, list[Json]] = {k: [list(w.ids) for w in self.wants if w.kind == k] for k in ("sees", "hides")}
        gaps: list[Json] = [[*w.ids, float(w.value)] for w in self.wants if w.kind == "gap" and w.value is not None]
        protect: list[Json] = [*sorted({i for w in self.wants if w.kind == "protect" for i in w.ids})]
        fields: dict[str, Json] = {
            "moves": {i: [round(float(v), 9) for v in m] for i, m in moves.items()}, "turns": turns, "gaps": gaps, "sees": pairs["sees"],
            "hides": pairs["hides"],
            "cues": cues, "protect": protect,
        }  # fmt: skip
        out.update({k: v for k, v in fields.items() if v})
        return out

    def to_json(self) -> dict[str, Json]:
        q = self.question
        return {
            "schema": "sceno.ml.brief-reading/v1", "status": self.status, "text": self.text, "locale": self.locale, "world": self.world,
            "wants": [
                {
                    "kind": w.kind, "ids": list(w.ids), "words": self.text[w.span[0] : w.span[1]], "span": list(w.span),
                    "by": [_text(v) for v in w.by] if w.by else None,
                    "value": _text(w.value) if w.value is not None else None, "frame": w.frame, "said": [self.text[a:b] for a, b in w.said],
                    "after": list(w.after),
                }
                for w in self.wants
            ],
            "question": {"about": q.about, "span": list(q.span), "options": list(q.options)} if q else None,
            "missing": list(self.missing), "refused": {"because": self.refused, "ids": list(self.refused_ids)} if self.refused else None,
        }  # fmt: skip

    def digest(self) -> str:
        return digest_of(self.to_json())


def _text(v: Fraction) -> str:
    """A decimal number if it has an end, and a fraction otherwise."""
    low = v.denominator
    for p in (2, 5):
        while low % p == 0:
            low //= p
    if low != 1 or v.denominator > 10**15:
        return f"{v.numerator}/{v.denominator}"
    whole = f"{float(v):.12f}".rstrip("0").rstrip(".")
    return whole if Fraction(whole) == v else f"{v.numerator}/{v.denominator}"


class _Open(Exception):
    def __init__(self, about: Ask, at: Token | tuple[int, int], options: Sequence[str] = ()) -> None:
        self.question = Question(about, (at.start, at.end) if isinstance(at, Token) else at, tuple(options))


class _Denied(Exception):
    def __init__(self, why: Deny, ids: Iterable[str] = ()) -> None:
        self.why, self.ids = why, tuple(sorted(ids))


def tokens(text: str, locale: Locale, names: Mapping[str, tuple[set[str], bool]]) -> list[Token]:
    """The text as signs. The longest thing that fits wins, and a name wins over a word of the same length."""
    folded, table = fold(text), WORDS[locale]
    longest = max(map(len, (*table, *names)), default=1)
    out: list[Token] = []
    at = 0
    while at < len(folded):
        c = folded[at]
        if c.isspace() or c in "()\"'«»":
            at += 1
            continue
        before = at and (folded[at - 1].isalnum())
        if (c.isdigit() or c in "+-" or not before) and (amount := read(folded, at, locale)):
            out.append(Token("AMOUNT", at, amount.end, amount=amount))
            at = amount.end
            continue
        if c in ".;!?:,":
            out.append(Token("," if c in ",:" else ".", at, at + 1))
            at += 1
            continue
        best: Token | None = None
        for end in range(min(len(folded), at + longest), at, -1):
            piece = folded[at:end]
            if (end < len(folded) and folded[end].isalnum() and piece[-1] != "'") or (piece not in names and piece not in table):
                continue
            if piece in names and not (names[piece][1] and piece in table):
                ids, part = names[piece]
                best = Token("NAME", at, end, frozenset(ids), part)
            else:
                best = Token(table[piece], at, end)
            break
        if best is None:
            end = at + 1
            while end < len(folded) and (folded[end].isalnum() or folded[end] in "-_"):
                end += 1
            best = Token("UNKNOWN", at, end)
        if " " in best.sign:
            out += [replace(best, sign=s) for s in best.sign.split()]
        elif best.sign:
            out.append(best)
        at = best.end
    return out


@dataclass(slots=True)
class _Clause:
    tokens: list[Token]
    #: Who looks, said at the start of the sentence.
    leading: Token | None = None
    span: tuple[int, int] = (0, 0)
    #: The clear space that this step has to end with, if the brief gives that and no distance.
    goal: Token | None = None
    #: "So that the gap is 1 m": not a rule for the least, but what the step before leaves.
    stated: bool = False

    def __post_init__(self) -> None:
        if self.tokens:
            self.span = min(t.start for t in self.tokens), max(t.end for t in self.tokens)

    def has(self, *signs: str) -> Token | None:
        return next((t for t in self.tokens if t.sign in signs), None)

    def goal_wanted(self) -> bool:
        return self.has("TOWARD", "AWAY") is not None and self.has("AMOUNT", "FEW") is None

    def take(self, *signs: str) -> Token | None:
        found = self.has(*signs)
        if found:
            self.tokens.remove(found)
        return found

    def after(self, *signs: str) -> tuple[Token, Token] | None:
        """A sign and the name right behind it, both taken."""
        for a, b in zip(self.tokens, self.tokens[1:], strict=False):
            if a.sign in signs and b.sign in ("NAME", "IT"):
                self.tokens.remove(a)
                self.tokens.remove(b)
                return a, b
        return None


def _clauses(found: list[Token]) -> list[_Clause]:
    """One clause for each verb. "and 50 cm upstage" gets the verb and the subject of the clause before it."""
    out: list[_Clause] = []
    now: list[Token] = []
    leading: Token | None = None
    parts: list[list[Token]] = [[]]
    for i, t in enumerate(found):
        follows = found[i + 1] if i + 1 < len(found) else None
        if t.sign in (".", "THEN", "BUT", "SOTHAT", "AND", ","):
            parts += [[t], []]
        elif t.sign == "WITHOUT" or (t.sign == "WITH" and follows and follows.sign in ("AMOUNT", "ATLEAST", "KEEP")):
            parts += [[replace(t, sign="SOTHAT")], [t] if t.sign == "WITHOUT" else [replace(t, sign="KEEP")]]
        else:
            parts[-1].append(t)

    def close() -> None:
        nonlocal now
        if now:
            out.append(_Clause(now, leading))
        now = []

    joint: Token | None = None
    for part in parts:
        if len(part) == 1 and part[0].sign in (".", "THEN", "BUT", "SOTHAT", "AND", ","):
            joint = part[0] if joint is None or joint.sign in (",", "AND") else joint
            continue
        if not part:
            continue
        if any(t.sign == "FACE" for t in part) and any(t.sign == "TURN" for t in now) and not any(t.sign == "AMOUNT" for t in now):
            # "Turn the throne so that it faces the chair" is one thing.
            now += [t for t in part if t.sign != "IT"]
            joint = None
            continue
        hard = joint is not None and joint.sign not in (",", "AND")
        had = any(t.sign in VERBS for t in now)
        # "Leave the statue and the sign as they are."
        whole = joint is not None and joint.sign == "AND" and any(t.sign == "KEEP" for t in now) and not any(t.sign == "INPLACE" for t in now)
        verb = any(t.sign in VERBS and not (whole and t.sign == "INPLACE") for t in part)
        sides = any(
            t.sign in SIDES or t.sign in FIXED or t.sign in SIGNED or t.sign in ("TOWARD", "AWAY", "LATER", "EARLIER", "CLOCKWISE", "COUNTER", "AT")
            for t in part
        )
        if joint is not None and joint.sign == ".":
            close()
            leading = None
        elif hard or (verb and had):
            close()
        elif had and joint is not None and any(t.sign == "AMOUNT" for t in part) and any(t.sign == "AMOUNT" for t in now) and sides:
            first = [t for t in now if t.sign in ("MOVE", "TURN", "START", "DELAY", "HASTEN")][:1]
            named = part[0].sign == "NAME"
            subject = [] if named else [t for t in now if t.sign in ("NAME", "IT")][:1]
            close()
            now = [*first, *subject]
        elif joint is not None and joint.sign == "AND" and now:
            now.append(joint)
        joint = None
        if not now and not verb and part[0].sign in ("SEEN", "FROM") and len(part) == 2 and part[1].sign == "NAME":
            leading = replace(part[1], sign="NAME")
            continue
        if not now and len(part) > 2 and part[0].sign == "SEEN" and part[1].sign == "NAME" and part[2].sign in VERBS:
            leading, part = part[1], part[2:]  # noqa: PLW2901
        now += part
    close()
    return out


@dataclass(slots=True)
class _State:
    """Where everything is after the steps so far, and which step put it there."""

    world: World
    locale: Locale
    text: str
    at: dict[str, Exact] = field(default_factory=dict)
    yaw: dict[str, Fraction] = field(default_factory=dict)
    cues: dict[str, Fraction] = field(default_factory=dict)
    by: dict[tuple[str, str], int] = field(default_factory=dict)
    wants: list[Want] = field(default_factory=list)
    subject: Token | None = None
    named: list[str] = field(default_factory=list)

    def __post_init__(self) -> None:
        for o in self.world.scene.objects:
            self.at[o.id] = (exact(o.position[0]), exact(o.position[1]), exact(o.position[2]))
            self.yaw[o.id] = exact(o.rotation[1])
        self.cues = {i: Fraction(t, TICKS_PER_SECOND) for i, t in self.world.timing.cues.items()}

    # ---- names

    def one(self, t: Token, among: Callable[[str], bool] | None = None) -> str:
        if t.sign == "IT":
            if self.subject is None:
                raise _Open("which-object", t)
            t = replace(self.subject, start=t.start, end=t.end)
        ids = [i for i in t.ids if among is None or among(i)] if among else list(t.ids)
        if not ids:
            raise _Open("not-understood", t)
        if len(ids) > 1:
            raise _Open("which-object", t, self._full(ids))
        return ids[0]

    def _full(self, ids: Iterable[str]) -> list[str]:
        """Names that mean one thing only, in the language of the brief."""
        known = self.world.called(self.locale)
        own = {o.id: o.name for o in self.world.scene.objects}
        out = []
        for i in sorted(ids):
            names = [*self.world.names.get(self.locale, {}).get(i, ()), *([own[i]] if i in own else [])]
            out += [n for n in names if known[fold(n)] == ({i}, False)][:1]
        return out

    def object(self, t: Token) -> str:
        return self.one(t, lambda i: i in self.at)

    def viewpoint(self, t: Token) -> Viewpoint | str:
        """Somebody who looks. A person in the scene is one too."""
        points, people = {v.id: v for v in self.world.viewpoints}, {o.id for o in self.world.scene.objects if o.kind == "figure"}
        cameras = {o.id: o for o in self.world.scene.objects if o.kind == "camera"}
        i = self.one(t, lambda i: i in points or i in people or i in cameras)
        if i not in cameras:
            return points.get(i, i)
        # A camera looks along its local -Z. Its left is the left of the picture. One that is rolled has none on the floor.
        o = cameras[i]
        if o.rotation[2] % 360:
            raise _Open("whose-side", t)
        x, z = turned(Fraction(0), Fraction(-1), self.yaw[i])
        return Viewpoint(i, o.position, (float(x), 0.0, float(z)))

    def now(self, i: str) -> SceneObject:
        """The thing as the steps so far have left it."""
        x, y, z = map(float, self.at[i])
        o = self.world.scene.by_id()[i]
        return replace(o, position=(x, y, z), rotation=(o.rotation[0], float(self.yaw[i]), o.rotation[2]))

    def reach(self, i: str, k: int) -> Fraction:
        """From its middle to its side along one axis."""
        return exact(round(half_extents(replace(self.world.scene.by_id()[i], rotation=(0.0, float(self.yaw[i]), 0.0)))[k], 9))

    # ---- directions

    def direction(self, c: _Clause, around: str, anchor: str | None) -> tuple[tuple[Fraction, Fraction, Fraction], str, Token]:
        """The way on the floor or up, whose way it is, and the word that says it."""
        if line := c.take(*AXES, *SIGNED):
            x, y, z = {**AXES, **SIGNED}[line.sign]
            c.take("ALONG")
            owner = None if c.take("WORLD") else around if c.take("OWN") else None
            if of := c.after("OF"):
                owner = self.object(of[1])
            if owner is None or y:
                return (Fraction(x), Fraction(y), Fraction(z)), "scene", line
            ax, az = turned(Fraction(x), Fraction(z), self._yaw(owner, line))
            return (ax, Fraction(0), az), f"object:{owner}", line
        t = c.take(*SIDES, *FIXED)
        if t is None:
            raise _Open("whose-side", c.span)
        if t.sign in FIXED:
            if t.sign in STAGE and self.world.scene.discipline != "stage":
                raise _Open("whose-side", t)
            x, y, z = FIXED[t.sign]
            return (Fraction(x), Fraction(y), Fraction(z)), "up" if y else "stage", t
        dx, dz = map(Fraction, SIDES[t.sign])
        seen = c.after("SEEN", "FROM")
        if c.take("SEESIT") and not seen and (seen := c.after("AS")) is None:
            raise _Open("whose-side", t)
        looks: tuple[Fraction, Fraction]
        if c.take("OWN"):
            c.take("SEEN")
            frame, yaw = f"object:{around}", self._yaw(around, t)
            looks = turned(dx, dz, yaw)
        elif c.take("PARENT"):
            parent = self.world.scene.by_id()[around].parent
            if parent is None or t.sign not in ("LEFT", "RIGHT"):
                raise _Open("whose-side", t)
            # The parent's right is that of the audience in front of it.
            frame, looks = f"parent:{parent}", turned(-dx, Fraction(0), self._yaw(parent, t))
        elif c.take("PERFORMER"):
            if self.world.scene.discipline != "stage" or t.sign not in ("LEFT", "RIGHT"):
                raise _Open("whose-side", t)
            frame, looks = "performer", (dx, dz)
        elif seen or c.leading:
            who = self.viewpoint(seen[1] if seen else c.leading)  # type: ignore[arg-type]
            if t.sign not in ("LEFT", "RIGHT"):
                # Nearer to the viewer for one person and further on for another.
                raise _Open("whose-side", t)
            if isinstance(who, str):
                frame, looks = f"object:{who}", turned(dx, dz, self._yaw(who, t))
            else:
                fx, fz = exact(who.looks[0]), exact(who.looks[2])
                length = fx * fx + fz * fz
                if length == 0:
                    raise _Open("whose-side", t)
                size = Fraction(1) if length == 1 else Fraction(math.sqrt(length))
                frame, looks = f"viewpoint:{who.id}", (dx * fz / size, -dx * fx / size)
        else:
            raise _Open("whose-side", t, self._sides(t))
        return (looks[0], Fraction(0), looks[1]), frame, t

    def _yaw(self, i: str, t: Token) -> Fraction:
        if not upright(self.world.scene.by_id()[i]):
            raise _Open("whose-side", t)
        return self.yaw[i]

    def _sides(self, t: Token) -> list[str]:
        if t.sign not in ("LEFT", "RIGHT"):
            return []
        word, names = self.text[t.start : t.end], self.world.names.get(self.locale, {})
        out = []
        for v in self.world.viewpoints:
            name = next((n for n in names.get(v.id, ()) if self.world.called(self.locale)[fold(n)] == ({v.id}, False)), None)
            if name:
                out.append(f"{word}, as seen from the {name}," if self.locale == "en" else f"{word}, vu depuis : {name},")
        return out

    # ---- results

    def add(self, w: Want, reads: Iterable[tuple[str, str]]) -> None:
        for old in self.wants:
            if old.kind == w.kind and old.ids == w.ids and w.kind in ("move", "turn", "cue"):
                same = old.by is None or w.by is None or sum(a * b for a, b in zip(old.by, w.by, strict=True)) != 0
                if same:
                    # Is the second one a correction, or is it on top of the first? Only the person knows.
                    raise _Open("contradiction", w.span)
        self.wants.append(replace(w, after=tuple(sorted({self.by[k] for k in reads if k in self.by}))))

    def may(self, i: str, part: str) -> None:
        o = self.world.scene.by_id()[i]
        if o.locked:
            raise _Denied("locked", [i])
        if part not in self.world.may_change.get(i, frozenset()):
            raise _Denied("not-permitted", [i])


def _amount(c: _Clause, kind: str, missing: tuple[int, int]) -> tuple[Fraction, Token] | None:
    """The amount of this kind, taken. A problem with the number itself is asked first."""
    t = c.has("AMOUNT")
    if t is None or t.amount is None:
        return None
    a = t.amount
    if a.problem == "ambiguous-number":
        raise _Open("ambiguous-number", t)
    if a.problem or a.kind is None:
        text_units = {"length": ("m", "cm"), "time": ("s", "min"), "angle": ("°",)}[kind]
        raise _Open("missing-unit", t, [f"{_text(a.value)} {u}" for u in text_units] if a.value else ())
    if a.kind != kind or (a.value < 0 and not c.has(*AXES)):
        raise _Open("not-understood", t)
    c.tokens.remove(t)
    return a.value, t


def _said(*found: Token | None) -> tuple[tuple[int, int], ...]:
    return tuple((t.start, t.end) for t in found if t)


def _subjects(s: _State, c: _Clause, verb: Token) -> list[Token]:
    """What it is about: the names before the first amount or direction."""
    out: list[Token] = []
    for t in list(c.tokens):
        if t.sign in ("NAME", "IT"):
            out.append(t)
        elif t.sign not in ("AND", "OF", "NOT", verb.sign, "TOGETHER", "AT") or (t.sign == "OF" and out):
            break
    if not out:
        # "At 20 s, start the storm."
        first = c.has("NAME", "IT")
        ahead = first and c.tokens[c.tokens.index(first) - 1].sign if first and c.tokens.index(first) else ""
        if first and ahead not in ("OF", "FROM", "SEEN", "AFTER", "BEFORE", "WITH", "TOWARD", "AWAY", "BETWEEN"):
            out = [first]
    if not out:
        unknown = c.has("UNKNOWN")
        if unknown:
            raise _Open("unknown-object", unknown)
        raise _Open("which-object", c.span)
    for t in out:
        c.tokens.remove(t)
    return out


def _done(c: _Clause, *fine: str) -> None:
    """Nothing may be left over."""
    left = [t for t in c.tokens if t.sign not in ("AND", "AT", "OF", "FROM", ",", *fine)]
    if left:
        t = left[0]
        raise _Open(_unknown(c, t) if t.sign == "UNKNOWN" else "contradiction" if t.sign == "NOT" else "not-understood", t)


def _unknown(c: _Clause, t: Token) -> Ask:
    """A word that nobody knows is a thing if it stands where a thing has to stand."""
    i = c.tokens.index(t)
    near = [*c.tokens[max(0, i - 1) : i], *c.tokens[i + 1 : i + 2]]
    return (
        "unknown-object"
        if any(n.part or n.sign in ("OF", "FROM", "TOWARD", "AWAY", "SEEN", "AFTER", "BEFORE", "WITH", "BETWEEN") for n in near)
        else "not-understood"
    )


def _shifted(p: Exact, way: Sequence[Fraction], far: Fraction) -> Exact:
    return p[0] + way[0] * far, p[1] + way[1] * far, p[2] + way[2] * far


def _placed(  # noqa: PLR0917
    s: _State, i: str, to: Exact, span: tuple[int, int], frame: str | None, said: tuple[tuple[int, int], ...], reads: Iterable[tuple[str, str]]
) -> None:
    s.may(i, "position")
    was = s.at[i]
    s.add(Want("move", (i,), span, by=(to[0] - was[0], to[1] - was[1], to[2] - was[2]), frame=frame, said=said), [(i, "at"), *reads])
    s.at[i], s.by[i, "at"] = to, len(s.wants) - 1


def _move(s: _State, c: _Clause, verb: Token, span: tuple[int, int]) -> None:
    # "Rapproche la vitrine du pilier": the verb says which way, and the name comes after "of".
    implied = next((t for t in c.tokens if t.sign in ("TOWARD", "AWAY") and t.start == verb.start), None)
    if implied:
        c.tokens.remove(implied)
    subjects = _subjects(s, c, verb)
    ids = [s.object(t) for t in subjects]
    for i in ids:
        s.may(i, "position")
    if implied:
        rest = [t for t in c.tokens if t.sign == "NAME"]
        before = [t for t in c.tokens if t.sign in ("OF", "FROM") and rest and t.end <= rest[0].start][-1:]
        for t in before:
            c.tokens[c.tokens.index(t)] = replace(implied, start=t.start, end=t.end)
    if c.has("NOT"):
        _done(c, "NOT")
        s.add(Want("protect", tuple(ids), span), ())
        return
    if unknown := c.has("UNKNOWN"):
        raise _Open(_unknown(c, unknown), unknown)
    if few := c.has("FEW"):
        raise _Open("missing-amount", few)
    toward = c.after("TOWARD", "AWAY")
    if toward is None and (way := c.has("TOWARD", "AWAY")) and c.has("OWN", *SIDES, *FIXED, *SIGNED):
        c.tokens.remove(way)
    got = _amount(c, "length", span)
    if near := c.has("NEAR", "ATLEAST", "ATMOST"):
        raise _Open("missing-amount" if near.sign == "NEAR" and got is None else "whose-side" if near.sign == "NEAR" else "not-understood", near)
    if got is None and c.goal and toward and len(ids) == 1:
        got = _until(s, ids[0], toward, c.goal)
    if got is None:
        raise _Open("missing-amount", (subjects[-1].end, subjects[-1].end))
    far, amount = got
    if c.take("SAMEAMOUNT"):
        raise _Open("not-understood", amount)
    if toward:
        way, ref = toward
        other = s.object(ref) if s.world.scene.by_id().keys() & ref.ids or ref.sign == "IT" else None
        end = s.at[other] if other else _point(s, ref)
        _done(c)
        for i in ids:
            if i == other:
                raise _Open("not-understood", ref)
            dx, dz = end[0] - s.at[i][0], end[2] - s.at[i][2]
            size = _size(dx, dz)
            if size == 0 or (way.sign == "TOWARD" and far > size):
                raise _Open("contradiction", amount)
            sign = 1 if way.sign == "TOWARD" else -1
            to = _shifted(s.at[i], (sign * dx / size, Fraction(0), sign * dz / size), far)
            _placed(s, i, to, span, f"line:{other or 'viewpoint'}", _said(amount, way, ref), [(other, "at")] if other else [])
        return
    # "2 m to the right of the pillar", "a 2 m a droite du pilier", "1 m above the table"
    objects = s.world.scene.by_id().keys()
    side = c.has(*SIDES, *FIXED)
    along = c.has(*AXES, *SIGNED)
    anchor: tuple[Token, Token] | None = None
    if side:
        n = c.tokens.index(side)
        behind = _Clause(c.tokens[n:])
        anchor = behind.after("OF", "FROM")
        if anchor is None and len(c.tokens) > n + 1 and c.tokens[n + 1].sign == "NAME" and side.sign in ("FRONT", "BACK", "UP", "DOWN"):
            anchor = (side, c.tokens[n + 1])
        if anchor and not (anchor[1].ids & objects):
            anchor = None if anchor[0].sign == "FROM" else anchor
        if anchor:
            c.tokens = [t for t in c.tokens if t is not anchor[1] and (t is not anchor[0] or t is side)]
        elif (ref2 := c.after("OF", "FROM")) and ref2[1].ids & objects:
            # "A 2 m du trone, cote face."
            anchor = ref2
    elif along is None and (ref2 := c.after("FROM", "OF")):
        s.object(ref2[1])
        raise _Open("whose-side", (amount.start, amount.end))
    other = s.object(anchor[1]) if anchor else None
    way3, frame, word = s.direction(c, other or ids[0], other) if other or len(ids) == 1 or side or along else ((), "", amount)
    clear, middles = c.take("CLEAR"), c.take("MIDDLES")
    _done(c)
    if (clear or middles) and other is None:
        raise _Open("not-understood", clear or middles)  # type: ignore[arg-type]
    if other is not None and (len(ids) > 1 or other in ids):
        raise _Open("not-understood", anchor[1])  # type: ignore[index]
    if other is not None and not clear and not middles:
        words = (" between middles", " of clear space") if s.locale == "en" else (" entre les centres", " d'espace libre")
        raise _Open("which-measure", amount, [s.text[amount.start : amount.end] + w for w in words])
    for i in ids:
        if other is None:
            if frame.startswith("object:") and len(ids) > 1 and along is None:
                # "Each to its own left."
                x, z = SIDES[word.sign]
                wx, wz = turned(Fraction(x), Fraction(z), s.yaw[i])
                way3, frame = (wx, Fraction(0), wz), f"object:{i}"
            _placed(s, i, _shifted(s.at[i], way3, far), span, frame, _said(amount, word), [(i, "yaw")] if frame == f"object:{i}" else [])
            continue
        axis = [k for k in range(3) if abs(way3[k]) == 1]
        if not axis:
            raise _Open("not-understood", word)
        k, reach = axis[0], far
        if clear:
            reach += s.reach(i, k) + s.reach(other, k)
        spot = list(s.at[i])
        spot[k] = s.at[other][k] + way3[k] * reach
        _placed(s, i, (spot[0], spot[1], spot[2]), span, frame, _said(amount, word, clear or middles), [(other, "at"), (other, "yaw")])


def _until(s: _State, i: str, toward: tuple[Token, Token], goal: Token) -> tuple[Fraction, Token] | None:
    """How far to go so that the clear space is what was said. Only where the way between the middles is the shortest way too."""
    way, ref = toward
    if goal.amount is None or goal.amount.problem or goal.amount.kind != "length" or not (s.world.scene.by_id().keys() & ref.ids or ref.sign == "IT"):
        return None
    other = s.object(ref)
    dx, dz = s.at[other][0] - s.at[i][0], s.at[other][2] - s.at[i][2]
    if (dx == 0) == (dz == 0) or any(s.yaw[o] % 90 for o in (i, other)):
        # Off the axes, or turned: the two ways differ, and the brief doesn't say which.
        raise _Open("which-measure", goal)
    k = 0 if dx else 2
    now = abs(dx or dz) - s.reach(i, k) - s.reach(other, k)
    far = (goal.amount.value - now) * (1 if way.sign == "AWAY" else -1)
    if now < 0 or far < 0:
        # It overlaps, or it would have to go the other way.
        raise _Open("contradiction", goal)
    return far, goal


def _size(dx: Fraction, dz: Fraction) -> Fraction:
    square = dx * dx + dz * dz
    top, low = math.isqrt(square.numerator), math.isqrt(square.denominator)
    return Fraction(top, low) if top * top == square.numerator and low * low == square.denominator else Fraction(math.sqrt(square))


def _point(s: _State, t: Token) -> Exact:
    """The place of a viewpoint. An audience is a whole room and no point."""
    v = next((v for v in s.world.viewpoints if v.id in t.ids), None)
    if v is None or len(t.ids) > 1:
        raise _Open("which-object", t)
    if s.world.scene.discipline == "stage":
        raise _Open("whose-side", t)
    return exact(v.at[0]), exact(v.at[1]), exact(v.at[2])


def _one_target(s: _State, c: _Clause, verb: Token) -> None:
    """Nothing can face two things. "Face the door and the screen" doesn't say either which of them turns."""
    names = [t for t in c.tokens if t.sign in ("NAME", "IT")]
    pivot = max([verb, *(t for t in c.tokens if t.sign in ("FACE", "TOWARD"))], key=lambda t: t.start)
    if pivot.sign == "TURN" or not names:
        return
    behind = [t for t in names if t.start >= pivot.end]
    if len(behind) < len(names) and len(behind) > 1:
        raise _Open("not-understood", behind[1])
    if len(behind) == len(names) > 1:
        # "Aim the lamp and the camera at the door": all but the last one turn, so they are joined, and the last one isn't.
        for a, b in itertools.pairwise(behind):
            joined = "," in s.text[a.end : b.start] or any(t.sign == "AND" and a.end <= t.start < b.start for t in c.tokens)
            if joined == (b is behind[-1]):
                raise _Open("not-understood", b)


def _turn(s: _State, c: _Clause, verb: Token, span: tuple[int, int]) -> None:
    # First of all: it needs the word for facing, which is taken below.
    _one_target(s, c, verb)
    c.tokens.remove(verb)
    face = verb if verb.sign == "FACE" else c.take("FACE")
    while face and c.has("FACE"):
        # "Oriente la table face au trone" says it twice.
        c.take("FACE")
    c.take("KEEP")
    if face is None and c.has("TOWARD"):
        face = verb
    subjects = _subjects(s, c, verb)
    not_ = c.has("NOT")
    if len(subjects) > 1 and face and not c.has("NAME", "IT"):
        # "Tourne la table face au public": the second name is what it looks at.
        c.tokens.append(subjects.pop())
    ids = [s.object(t) for t in subjects]
    for i in ids:
        s.may(i, "rotation")
    if not_:
        _done(c, "NOT")
        s.add(Want("protect", tuple(ids), span), ())
        return
    if face:
        c.take("TOWARD")
        ref = c.take("NAME", "IT")
        if ref is None:
            if s.world.scene.discipline == "stage" and (stage := c.take(*STAGE)):
                _done(c)
                x, _, z = FIXED[stage.sign]
                for i in ids:
                    _yawed(s, i, Fraction(round(math.degrees(math.atan2(x, z)))), span, "stage", _said(stage), [])
                return
            unknown = c.has("UNKNOWN")
            raise _Open("unknown-object" if unknown else "which-object", unknown or span)
        other = s.object(ref) if ref.sign == "IT" or s.world.scene.by_id().keys() & ref.ids else None
        end = s.at[other] if other else _point(s, ref)
        _done(c)
        for i in ids:
            dx, dz = end[0] - s.at[i][0], end[2] - s.at[i][2]
            if not dx and not dz:
                raise _Open("contradiction", ref)
            yaw = (
                Fraction(math.degrees(math.atan2(dx, dz))) if dx and dz and abs(dx) != abs(dz) else Fraction(round(math.degrees(math.atan2(dx, dz))))
            )
            _yawed(s, i, yaw, span, f"faces:{other or 'viewpoint'}", _said(ref), [(i, "at"), *([(other, "at")] if other else [])])
        return
    if few := c.has("FEW"):
        raise _Open("missing-amount", few)
    got = _amount(c, "angle", span)
    if got is None:
        raise _Open("missing-amount", (subjects[-1].end, subjects[-1].end))
    way = c.take("CLOCKWISE", "COUNTER")
    c.take("FROMABOVE")
    if way is None and (side := c.take("LEFT", "RIGHT")):
        if c.take("OWN") is None:
            raise _Open("whose-side", side)
        # For somebody who stands like the thing itself, left is against the clock.
        way = replace(side, sign="COUNTER" if side.sign == "LEFT" else "CLOCKWISE")
    _done(c)
    if way is None and got[0] != 180:
        words = ("clockwise", "counterclockwise") if s.locale == "en" else ("dans le sens horaire", "dans le sens antihoraire")
        raise _Open("whose-side", got[1], [f"{s.text[got[1].start : got[1].end]} {w}" for w in words])
    for i in ids:
        _yawed(s, i, s.yaw[i] + (-got[0] if way and way.sign == "CLOCKWISE" else got[0]), span, "from above", _said(got[1], way), [(i, "yaw")])


def _yawed(  # noqa: PLR0917
    s: _State, i: str, yaw: Fraction, span: tuple[int, int], frame: str, said: tuple[tuple[int, int], ...], reads: Iterable[tuple[str, str]]
) -> None:
    if not upright(s.world.scene.by_id()[i]):
        raise _Open("not-understood", span)
    s.yaw[i] = yaw % 360
    s.add(Want("turn", (i,), span, value=yaw % 360, frame=frame, said=said), reads)
    s.by[i, "yaw"] = len(s.wants) - 1


def _keep(s: _State, c: _Clause, span: tuple[int, int]) -> None:
    """Clear space between two things."""
    # "Keep a gap" says it twice.
    gone, clear = [t for t in c.tokens if t.sign == "KEEP" and "distance" in s.text[t.start : t.end].lower()], c.has("CLEAR")
    c.tokens = [t for t in c.tokens if t.sign != "KEEP"]
    if few := c.has("FEW"):
        raise _Open("missing-amount", few)
    if c.has("ATMOST", "MIDDLES", "NOT"):
        # The product has a rule for the least clear space only.
        raise _Open("not-understood", c.has("ATMOST", "MIDDLES", "NOT") or span)
    names = [t for t in c.tokens if t.sign == "NAME"]
    ids = [s.object(t) for t in names]
    if (it := c.take("IT")) and len(ids) < 2:
        before = list(dict.fromkeys(i for i in reversed(s.named) if i in s.at and i not in ids))
        need_more = 2 - len(ids)
        if len(before) < need_more or (c.has("BETWEEN") and len(before) != 2):
            raise _Open("which-object", it)
        ids += [(s.subject and s.object(s.subject)) or before[0]] if need_more == 1 else before[:2]
    got = _amount(c, "length", span)
    if got is None:
        raise _Open("missing-amount", span)
    if c.stated and gone and not clear:
        raise _Open("which-measure", got[1])
    before_it = s.wants[-1] if s.wants else None
    if not ids and c.stated and before_it and before_it.kind == "move" and (before_it.frame or "").startswith("line:"):
        # "… away from the pillar so that the gap is 1 m" is the gap to the pillar.
        ids = [before_it.ids[0], (before_it.frame or "").removeprefix("line:")]
    if len(ids) != 2:
        unknown = c.has("UNKNOWN")
        raise _Open("unknown-object" if unknown else "which-object", unknown or span)
    c.tokens = [t for t in c.tokens if t.sign != "NAME"]
    _done(c, "ATLEAST", "CLEAR", "BETWEEN", "APART")
    if ids[0] == ids[1]:
        raise _Open("not-understood", span)
    if c.stated and s.by.keys() & {(i, part) for i in ids for part in ("at", "yaw")}:
        real = gap(s.now(ids[0]), s.now(ids[1])) if all(upright(s.world.scene.by_id()[i]) for i in ids) else math.nan
        if not abs(real - float(got[0])) <= SAME:
            # The two numbers don't agree. Both are the person's, so neither is dropped.
            raise _Open("contradiction", got[1], [f"{round(real, 3):g} m"] if real > SAME else ())
    s.add(Want("gap", (ids[0], ids[1]), span, value=got[0], frame="exact" if c.stated else "floor", said=_said(got[1])), [(i, "at") for i in ids])


def _view(s: _State, c: _Clause, span: tuple[int, int]) -> None:
    objects = s.world.scene.by_id()
    lookers = {i for i, o in objects.items() if o.kind in ("camera", "figure")}
    hide = c.has("HIDE")
    denied = sum(t.sign == "NOT" for t in c.tokens)
    found = [t for t in c.tokens if t.sign in ("NAME", "IT")]
    if c.leading and len(found) == 1:
        found.append(c.leading)
    who = []
    for t in found:
        # "The camera" may be the name of a viewpoint and part of the name of the camera that stands there.
        ids = {i for i in t.ids if i in objects} or {i for i in lookers if t.ids & _beside(s, i)}
        who.append(s.one(replace(t, ids=frozenset(ids)) if t.sign == "NAME" else t))
    looking = [i for i in who if i in lookers]
    seen = [i for i in who if i not in lookers]
    if len(found) != 2 or len(looking) != 1 or len(seen) != 1:
        unknown = c.has("UNKNOWN")
        raise _Open("unknown-object" if unknown else "not-understood" if len(found) > 1 else "which-object", unknown or span)
    c.tokens = [t for t in c.tokens if t.sign not in ("NAME", "IT", "HIDE", "SEE", "NOT", "KEEP")]
    _done(c, "SEEN", "INPLACE")
    if (hide and denied > 1) or (hide and denied == 1 and s.locale == "en"):
        raise _Open("not-understood", hide)
    kind: Literal["sees", "hides"] = "hides" if hide or denied % 2 or (denied and s.locale == "fr") else "sees"
    s.add(Want(kind, (looking[0], seen[0]), span, frame="line of sight", said=()), [(i, "at") for i in who])


def _beside(s: _State, camera: str) -> set[str]:
    """Viewpoints that stand where this camera stands."""
    return {v.id for v in s.world.viewpoints if tuple(map(exact, v.at)) == s.at[camera]}


def _cue(s: _State, c: _Clause, verb: Token, span: tuple[int, int]) -> None:
    def cue(t: Token) -> str:
        return s.one(t, lambda i: i in s.cues)

    refs = c.after("AFTER", "BEFORE")
    joined = None if refs else c.after("WITH", "WHEN")
    if joined and (more := c.has("START")) and more is not verb:
        c.tokens.remove(more)
    subjects = _subjects(s, c, verb)
    ids = [cue(t) for t in subjects]
    c.take(verb.sign)
    together = c.take("TOGETHER")
    if c.has("NOT"):
        _done(c, "NOT")
        s.add(Want("protect", tuple(ids), span), ())
        return
    if few := c.has("FEW"):
        raise _Open("missing-amount", few)
    for i in ids:
        if i in s.world.timing.muted:
            raise _Denied("cue-muted", [i])
    at = c.has("AT")
    got = _amount(c, "time", span)
    if verb.sign == "MOVE" and s.text[verb.start : verb.end].lower() == "push" and (back := c.has("BACK")):
        c.tokens[c.tokens.index(back)] = replace(back, sign="LATER")
    way = c.take("LATER", "EARLIER", "AFTER", "BEFORE")
    later = -1 if (way and way.sign in ("EARLIER", "BEFORE")) or verb.sign == "HASTEN" else 1
    relative = bool(way) or verb.sign in ("DELAY", "HASTEN")
    _done(c)
    said = _said(got[1] if got else None, way, *(refs or joined or ()))
    times: dict[str, Fraction] = {}
    frame, reads = "show", []
    if refs or joined:
        ref = cue((refs or joined)[1])  # type: ignore[index]
        if got is None and refs:
            raise _Open("missing-amount", refs[0])
        if (joined and got) or ref in ids or relative:
            raise _Open("not-understood", span)
        far = got[0] * (-1 if refs and refs[0].sign == "BEFORE" else 1) if got else Fraction(0)
        times = dict.fromkeys(ids, s.cues[ref] + far)
        frame, reads = f"cue:{ref}", [(ref, "cue")]
    elif got is None:
        # Two that start together and no word on which of them moves.
        raise _Open("not-understood" if together or len(ids) > 1 else "missing-amount", span)
    elif relative:
        times = {i: s.cues[i] + later * got[0] for i in ids}
        frame, reads = "itself", [(i, "cue") for i in ids]
    elif at is None or verb.sign not in ("START", "MOVE"):
        raise _Open("not-understood", got[1])
    else:
        times = dict.fromkeys(ids, got[0])
    end = Fraction(s.world.timing.duration, TICKS_PER_SECOND)
    for i, t in times.items():
        if not 0 <= t <= end or (t * TICKS_PER_SECOND).denominator != 1:
            raise _Open("contradiction" if not 0 <= t <= end else "not-understood", got[1] if got else span)
        s.cues[i] = t
        s.add(Want("cue", (i,), span, value=t, frame=frame, said=said), reads)
        s.by[i, "cue"] = len(s.wants) - 1


def _unsaid(c: _Clause) -> Token | None:
    """ "The table: 80 cm upstage." An amount and a way with no verb at all is a move, and an angle is a turn."""
    amount = c.has("AMOUNT")
    if c.has(*VERBS) or amount is None or amount.amount is None:
        return None
    if amount.amount.kind == "time":
        return Token("START", amount.start, amount.start)
    if amount.amount.kind == "angle":
        return Token("TURN", amount.start, amount.start)
    moves = c.has(*SIDES, *FIXED, *AXES, *SIGNED) and (amount.amount.kind == "length" or amount.amount.problem)
    unknown = c.has("UNKNOWN")
    if moves and unknown and not c.has("NAME"):
        raise _Open("unknown-object", unknown)
    return Token("MOVE", amount.start, amount.start) if moves else None


def _comma(text: str, start: int, end: int) -> int:
    at = text.find(",", start, end)
    return end if at < 0 else at


def _clause(s: _State, c: _Clause) -> tuple[tuple[int, int], list[Token]] | None:
    """Reads one clause. Returns "nothing else may change", which can only be read at the end."""
    span = c.span
    subject = next((t for t in c.tokens if t.sign == "NAME"), None)
    things = {i for t in c.tokens if t.sign == "NAME" for i in t.ids}
    is_cue = bool(things) and things <= set(s.cues) | {v.id for v in s.world.viewpoints}
    if not things and (c.has("IT") and s.subject):
        is_cue = s.subject.ids <= set(s.cues)
    try:
        order = subject is not None and not c.has(*VERBS) and any(t.sign == "BAD" for t in tokens(s.text[subject.start : subject.end], s.locale, {}))
        if c.has("BAD") or order:
            # "Delete everything." on its own is an order, also if something has that name.
            raise _Denied("unsupported-action")
        if odd := c.has("IF"):
            raise _Open("condition", (odd.start, _comma(s.text, odd.start, span[1])))
        if (odd := c.has("WHEN")) and not (is_cue and len([t for t in c.tokens if t.sign == "NAME"]) == 2):
            raise _Open("condition", (odd.start, _comma(s.text, odd.start, span[1])))
        denied = [t for t in c.tokens if t.sign == "NOT"]
        if denied and (c.has("WITHOUT") or len(denied) > (1 if s.locale == "en" else 2)):
            # Two of them may cancel out, or may only be said twice.
            raise _Open("not-understood", denied[-1])
        if c.has("ELSE") and c.has("NOT", "WITHOUT", "INPLACE", "KEEP"):
            _done(c, "ELSE", "NOT", "WITHOUT", "INPLACE", "KEEP", "TOUCH", "MOVE", "MOVING", "TURN", "TURNING")
            return span, []
        if c.has("WITHOUT") or c.has("TOUCH") or (c.has("INPLACE") and not c.has("SEE", "HIDE") and not c.has("AMOUNT")):
            if c.has("TOUCH") and not c.has("WITHOUT", "NOT"):
                raise _Denied("unsupported-action")
            if c.has("INPLACE") and c.has("NOT") and not c.has("TOUCH", "MOVE"):
                raise _Open("not-understood", span)
            names = [t for t in c.tokens if t.sign in ("NAME", "IT")]
            if not names:
                unknown = c.has("UNKNOWN")
                raise _Open("unknown-object" if unknown else "which-object", unknown or span)
            ids = [s.one(t) for t in names]
            _done(c, "NAME", "IT", "WITHOUT", "TOUCH", "INPLACE", "NOT", "MOVE", "MOVING", "TURNING", "TURN", "KEEP")
            s.add(Want("protect", tuple(ids), span), ())
            return None
        if is_cue:
            verb = c.has("MOVE", "START", "DELAY", "HASTEN") or _unsaid(c)
            if verb is None or verb.sign == "TURN":
                raise _Open("not-understood", span)
            _cue(s, c, verb, span)
        elif c.has("HIDE", "SEE"):
            _view(s, c, span)
        elif (verb := c.has("FACE", "TURN") or _unsaid(c)) and verb.sign != "MOVE":
            if verb not in c.tokens:
                c.tokens.insert(0, verb)
            _turn(s, c, verb, span)
        elif verb := c.has("MOVE", "START") or _unsaid(c):
            if verb in c.tokens:
                c.tokens.remove(verb)
            _move(s, c, verb, span)
        elif c.has("KEEP") or (c.has("ATLEAST", "CLEAR") and c.has("BETWEEN") and c.has("AMOUNT")):
            _keep(s, c, span)
        elif verb := c.has("HASTEN", "DELAY"):
            if s.world.scene.discipline != "stage" or not c.has(*STAGE):
                raise _Open("whose-side", verb)
            # "Avance le trone de 80 cm vers la face": the way is said.
            c.tokens.remove(verb)
            _move(s, c, verb, span)
        else:
            raise _Open("not-understood", span)
    finally:
        s.named += [i for t in ([subject] if subject else []) for i in t.ids] + [i for i in things if subject is None or i not in subject.ids]
        if subject is not None:
            s.subject = subject
    return None


def _state_words(s: _State, found: list[Token]) -> list[Token]:
    """ "The locked pillar" is the pillar that is locked. If none is, the person sees another scene than this one."""
    objects, out = s.world.scene.by_id(), list(found)
    for t in found:
        i = out.index(t)
        order = s.locale == "fr" and fold(s.text[t.start : t.end]) in ("verrouille", "verrouillee")
        beside = i - 1 if order else i + 1
        if not (t.sign == "LOCKED" or order) or not 0 <= beside < len(out) or out[beside].sign != "NAME":
            continue
        locked = frozenset(o for o in out[beside].ids if o in objects and objects[o].locked)
        if not locked:
            raise _Open("contradiction", t)
        out[beside] = replace(out[beside], ids=locked)
        del out[i]
    return out


_IS = {"en": re.compile(r"\b(?:is|becomes|be)\b"), "fr": re.compile(r"\b(?:est|soit|devienne)\b")}


def _goals(clauses: list[_Clause], text: str, locale: Locale) -> list[_Clause]:
    """Ties "so that the gap is 1 m" to the step before it."""
    for a, b in itertools.pairwise(clauses):
        words = _IS[locale].search(fold(text)[b.span[0] : b.span[1]])
        if b.has("KEEP") and b.has("AMOUNT") and not b.has("ATLEAST", "ATMOST", "MIDDLES", "NOT") and (words or a.goal_wanted()):
            b.stated = True
            if a.goal_wanted() and (b.has("CLEAR") or not any("distance" in fold(text)[t.start : t.end] for t in b.tokens if t.sign == "KEEP")):
                a.goal = b.has("AMOUNT")
    return clauses


def ground(text: str, locale: Locale, world: World) -> Reading:
    """What the brief asks for, or the one thing to ask first, or why it can't be done."""
    need(locale in LOCALES, "LOCALE_REFUSED", "the reader knows English and French")
    need(isinstance(text, str) and 0 < len(text) <= MAX_TEXT and text.strip() != "", "BRIEF_REFUSED", f"a brief has 1 to {MAX_TEXT} characters")
    digest = world.digest()
    s = _State(world, locale, text)
    open_: list[Question] = []
    denied: list[_Denied] = []
    rest: list[tuple[int, int]] = []
    found = tokens(text, locale, world.called(locale))
    try:
        found = _state_words(s, found)
    except _Open as q:
        open_.append(q.question)
    broken = False
    for c in _goals(_clauses(found), text, locale):
        if c.stated and broken and not c.has("NAME", "IT"):
            # It says something about a step that is already in question.
            continue
        broken = True
        try:
            if left := _clause(s, c):
                rest.append(left[0])
            broken = False
        except _Open as q:
            open_.append(q.question)
        except _Denied as d:
            denied.append(d)
    changed = {i for w in s.wants if w.kind in ("move", "turn", "cue") for i in w.ids}
    for span in rest:
        everything = [o.id for o in world.scene.objects] + list(world.timing.cues)
        s.add(Want("protect", tuple(i for i in everything if i not in changed), span), ())
    for w in s.wants:
        if w.kind == "protect" and changed & set(w.ids):
            open_.append(Question("contradiction", w.span))
    pairs = {(w.ids, w.kind) for w in s.wants if w.kind in ("sees", "hides")}
    if any((ids, "hides") in pairs for ids, kind in pairs if kind == "sees"):
        open_.append(Question("contradiction", (0, len(text))))
    if denied:
        first = next((d for d in denied if d.why == "unsupported-action"), denied[0])
        return Reading("refuse", text, locale, digest, refused=first.why, refused_ids=first.ids)
    if not open_ and not s.wants:
        open_.append(Question("not-understood", (0, len(text))))
    if open_:
        first_q = min(open_, key=lambda q: ORDER.index(q.about))
        return Reading("ask", text, locale, digest, question=first_q, missing=tuple(a for a in ORDER if any(q.about == a for q in open_)))
    return Reading("proceed", text, locale, digest, wants=tuple(s.wants))


def reply(asked: Reading, words: str, world: World) -> Reading:
    """Puts the person's words in the place of what was open, and reads the whole brief again.

    The answer belongs to the scene that the question was about. If that has changed, it has to be asked again.
    """
    need(asked.status == "ask" and asked.question is not None, "NO_QUESTION", "nothing was asked")
    need(world.digest() == asked.world, "STALE_REVISION", "the scene has changed since the question")
    need(0 < len(words.strip()) and re.search(r"[\x00-\x1f]", words) is None, "BRIEF_REFUSED", "an answer is one line of text")
    start, end = asked.question.span if asked.question else (0, 0)
    return ground(f"{asked.text[:start].rstrip()} {words.strip()} {asked.text[end:].lstrip()}".strip(), asked.locale, world)
