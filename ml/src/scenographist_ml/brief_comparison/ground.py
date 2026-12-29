"""Decides what a sentence asks for in one frozen scene: go ahead, ask one question, or refuse.

Every word has to have a use. One that has none ends the request, because nobody can say what was left out. Nothing here
learns or guesses, and no object name or note is read as an instruction.
"""

import math
import re
import unicodedata
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from fractions import Fraction
from typing import Final, Literal

from ..data.scene import KINDS, Op, Scene, SceneObject, apply_ops, box
from ..errors import Refusal, need
from .check import failures
from .geometry import DEGREES, TOLERANCE, Gap, aim, bearing, centres, direction, facing, gap, looking, nano, upright
from .intent import Action, Amount, Brief, Cue, Field, Grounded, Intent, Option, Origin, Question, Span, brief_digest, revision
from .quantity import Found, Quantity, read_quantities
from .reading import Token, names_of, read
from .words import LOCALES, fold

MAX_TEXT: Final = 2000
#: Most objects that a question lists.
MAX_OPTIONS: Final = 8
#: Any other answer than the ones that are offered.
OTHER: Final = "other"
#: These hold whatever the open question is answered with, so they win over it.
_FINAL = frozenset({
    "UNSUPPORTED_ACTION", "RELATION_UNSUPPORTED", "NOT_UNDERSTOOD", "NO_SUCH_OBJECT", "NO_SUCH_CUE", "TARGET_LOCKED", "NOT_PERMITTED", "CUE_MUTED",
    "UNIT_UNSUPPORTED", "NEGATED", "STALE_REVISION",
})  # fmt: skip
#: Verbs that go with each action. Another one in the same part of a sentence means that something else is wanted too.
_VERBS: dict[Action, tuple[str, ...]] = {
    "move": ("move", "raise", "lower"), "face": ("turn", "face", "move"), "keep-clear": ("keep",), "frame": ("frame", "face", "turn", "keep", "move"),
    "cue": ("start", "later", "earlier", "move"),
}  # fmt: skip


class _Ask(Exception):
    def __init__(self, code: str, slot: str, text: str, options: Iterable[tuple[str, str]] = ()) -> None:
        super().__init__(code)
        self.code, self.slot, self.text, self.options = code, slot, text, tuple(Option(*o) for o in options)


@dataclass
class _Clause:
    number: int
    main: list[Token]
    #: What comes after "so that": how it should be afterwards.
    result: list[Token] = field(default_factory=list)
    used: set[int] = field(default_factory=set)

    def find(self, kind: str, *values: str, tokens: Sequence[Token] | None = None) -> list[Token]:
        return [t for t in (self.main if tokens is None else tokens) if t.has(kind, *values)]

    def use(self, tokens: Iterable[Token]) -> None:
        self.used |= {t.start for t in tokens}


def _word(t: Token) -> bool:
    """Whether a token carries meaning. Articles and small words don't."""
    # "The bench is 1 m away" tells something and asks for nothing, so "is" needs a use.
    return not (t.has("the") or t.has("fill") or t.has("polite"))


def _chunks(tokens: Sequence[Token]) -> list[list[Token]]:
    """Splits at "and", commas and stops, but not inside of "between A and B"."""
    out: list[list[Token]] = [[]]
    open_pair = False
    for n, t in enumerate(tokens):
        if t.has("rel", "between"):
            open_pair = True
        if t.has("and"):
            before = next((x for x in reversed(tokens[:n]) if _word(x)), None)
            after = next((x for x in tokens[n + 1 :] if _word(x)), None)
            keeps = any(x.has("verb", "keep") for x in out[-1])
            if (open_pair or keeps) and before and after and before.thing and after.thing and not any(x.amount for x in out[-1] if not open_pair):
                open_pair = False
                continue
            out.append([])
            continue
        if t.has("not") and out[-1] and any(x.thing for x in out[-1]) and t.end - t.start > 3:
            # "without touching the bench" is a sentence of its own.
            out.append([])
        out[-1].append(t)
    return [c for c in out if c]


def _acts(chunk: Sequence[Token]) -> bool:
    thing = any(t.thing for t in chunk)
    if any(t.has(k) for t in chunk for k in ("verb", "no", "not", "still")):
        return True
    return thing and any(t.amount or t.has("dir") or t.has("when") for t in chunk)


def _clauses(tokens: Sequence[Token]) -> list[_Clause]:
    out: list[_Clause] = []
    waiting: list[Token] = []
    for chunk in _chunks(tokens):
        cut = next((n for n, t in enumerate(chunk) if t.has("result")), None)
        first = next((t for t in chunk if _word(t)), None)
        if first is None:
            continue
        late = cut is not None and chunk[cut] is first
        if not late and _acts(chunk):
            out.append(_Clause(len(out), waiting + (chunk if cut is None else chunk[:cut]), [] if cut is None else chunk[cut:]))
            waiting = []
        elif out and (late or any(t.has("gap") for t in chunk)):
            out[-1].result += chunk
        elif out:
            out[-1].main += chunk
        else:
            waiting += chunk
    if waiting:
        out.append(_Clause(len(out), waiting))
    return out


@dataclass(frozen=True, slots=True)
class _Roles:
    """The things of a clause by what stands before them."""

    plain: tuple[Token, ...]
    #: Behind "from", "to" and their like, with that word.
    after: tuple[tuple[str, Token], ...]
    between: tuple[Token, ...]


def _roles(tokens: Sequence[Token], skip: set[int]) -> _Roles:
    plain, after, between = [], [], []
    now: str | None = None
    for t in tokens:
        if t.has("rel"):
            values = [v for k, v in t.keys if k == "rel"]
            if "away" in values or "toward" in values:
                continue
            now = "after" if "after" in values else values[0]
        elif t.amount:
            now = None if now != "between" else now
        elif t.thing and t.start not in skip:
            if now == "between":
                between.append(t)
                now = "between" if len(between) < 2 else None
                continue
            if now is None:
                plain.append(t)
            else:
                after.append((now, t))
            now = None
    return _Roles(tuple(plain), tuple(after), tuple(between))


class _Grounder:
    def __init__(self, b: Brief, answered: Sequence[tuple[str, str]]) -> None:
        self.b, self.answers = b, dict(answered)
        self.text = unicodedata.normalize("NFC", b.text)
        self.scene: Scene = b.scene
        self.cues: dict[str, Cue] = {c.id: c for c in b.cues}
        self.last: str | None = None
        self.last_is_cue = False
        self.open: list[_Ask] = []
        self.missing: list[str] = []

    # ------------------------------------------------------------- small parts

    def words(self, tokens: Iterable[Token]) -> str:
        return ", ".join(f'"{self.text[t.start : t.end]}"' for t in tokens)

    def spans(self, tokens: Iterable[Token]) -> tuple[Span, ...]:
        return tuple((t.start, t.end) for t in tokens)

    def decided(self, c: _Clause, slot: str) -> str | None:
        return self.answers.get(f"{c.number}.{slot}")

    def ask(self, c: _Clause, code: str, slot: str, text: str, options: Iterable[tuple[str, str]] = ()) -> _Ask:
        return _Ask(code, f"{c.number}.{slot}", text, options)

    def attempt[T](self, slot: Callable[[], T]) -> T | None:
        """Goes on after an open slot, so that every one of them is known."""
        try:
            return slot()
        except _Ask as ask:
            self.open.append(ask)
            return None

    def call(self, i: str) -> str:
        return f"{self.scene.by_id()[i].name} ({i})"

    def pick(self, c: _Clause, t: Token, slot: str) -> tuple[str, Field]:
        """The one object that a phrase names."""
        thing = t.thing
        assert thing is not None  # noqa: S101 - only called for things
        c.use([t])
        span = self.spans([t])
        if answer := self.decided(c, slot):
            return answer, Field(answer, "answer", span)
        ids = thing.objects
        words = self.text[t.start : t.end]
        need(ids, "NO_SUCH_OBJECT", f'nothing in this scene is called "{words}"')
        by = self.scene.by_id()
        if thing.lock:
            fits = [i for i in ids if by[i].locked is (thing.lock == "locked")]
            if not fits:
                state = "not locked" if thing.lock == "locked" else "locked"
                raise self.ask(
                    c, "NOT_LOCKED", slot, f'"{words}": it is {state}. Is it the one you mean?', [(i, self.call(i)) for i in ids[:MAX_OPTIONS]]
                )
            ids = tuple(fits)
        if len(ids) > 1 or thing.plural:
            raise self.ask(c, "WHICH_OBJECT", slot, f'Which one is "{words}"?', [(i, self.call(i)) for i in ids[:MAX_OPTIONS]])
        return ids[0], Field(ids[0], "span", span)

    def target(self, c: _Clause, things: Sequence[Token]) -> tuple[str, Field]:
        """What is to change, by name or as "it"."""
        its = c.find("it")
        c.use(its)
        if things:
            return self.pick(c, things[0], "target")
        if answer := self.decided(c, "target"):
            return answer, Field(answer, "answer")
        if self.last is not None and not self.last_is_cue and its:
            return self.last, Field(self.last, "span", self.spans(its[:1]))
        if its:
            p = self.b.previous
            if p is None or self.last is not None:
                raise self.ask(c, "PRONOUN_UNCLEAR", "target", f"What is {self.words(its[:1])}?")
            need(p.scene == revision(self.b.scene), "STALE_REVISION", "the scene has changed since the turn that this points back to")
            need(p.target in self.scene.by_id(), "NO_SUCH_OBJECT", "the turn before was about something else than an object of this scene")
            return p.target, Field(p.target, "previous", self.spans(its[:1]))
        raise self.ask(c, "TARGET_MISSING", "target", "What should change?")

    def may(self, i: str) -> None:
        o = self.scene.by_id()[i]
        need(not o.locked, "TARGET_LOCKED", f"{self.call(i)} is locked")
        need(i in self.b.allowed, "NOT_PERMITTED", f"you may not change {self.call(i)}")

    def amount(self, c: _Clause, tokens: Sequence[Token], kind: Literal["length", "time"], slot: str, what: str) -> Amount:
        """The one amount among these tokens."""
        c.use(tokens)
        unit: Literal["m", "s"] = "m" if kind == "length" else "s"
        if answer := self.decided(c, slot):
            found = read_quantities(answer, self.b.locale)
            ok = len(found) == 1 and len(found[0].readings) == 1 and found[0].readings[0].kind == kind and found[0].problem is None
            need(ok, "ANSWER_REFUSED", "an answer has one amount with its unit")
            q = found[0].readings[0]
            return Amount(q.value, unit, "answer", answer, q.unit)
        vague = [t for t in (*c.main, *c.result) if t.has("little")]
        c.use(vague)
        if not tokens:
            raise self.ask(c, "QUANTITY_MISSING", slot, f"{what} Please give an amount with its unit.")
        got: list[Quantity] = []
        for t in tokens:
            assert t.amount is not None  # noqa: S101 - only called for amounts
            got.append(self._clear(c, t.amount, kind, slot))
        if len({q.value for q in got}) > 1:
            raise self.ask(c, "QUANTITIES_CONFLICT", slot, f"{what} These amounts are not the same.", [(q.original, q.original) for q in got])
        near = [t for t in (*c.main, *c.result) if t.has("about")]
        c.use(near)
        if (near or vague) and self.decided(c, "estimate") != "exact":
            raise self.ask(c, "ESTIMATE", "estimate", f"Is {got[0].original} exact?", [("exact", f"exactly {got[0].original}")])
        q = got[0]
        return Amount(q.value, unit, "span", q.original, q.unit, (q.start, q.end))

    def _clear(self, c: _Clause, f: Found, kind: str, slot: str) -> Quantity:
        words = self.text[f.start : f.end]
        units = ("m", "cm", "mm") if kind == "length" else ("s", "min")
        if f.problem == "UNIT_MISSING" or (f.readings and f.readings[0].kind != kind):
            digits = re.match(r"[+-]?[\d.,/ ]*\d", fold(words))
            given = digits[0] if digits else words
            raise self.ask(c, "UNIT_MISSING", slot, f'"{words}" of what?', [(f"{given} {u}", f"{given} {u}") for u in units])
        need(f.problem != "UNIT_UNSUPPORTED", "UNIT_UNSUPPORTED", f'"{words}" has a unit that is not read here')
        if f.problem == "TIME_UNCLEAR":
            raise self.ask(c, "TIME_UNCLEAR", slot, f'How many seconds is "{words}"?', [(f"{q.value} s", f"{q.value} s") for q in f.readings])
        if f.problem or len(f.readings) != 1:
            raise self.ask(
                c,
                "NUMBER_UNCLEAR",
                slot,
                f'"{words}" can be read in more than one way.',
                [(f"{q.value} {'m' if kind == 'length' else 's'}", _plain(q)) for q in f.readings],
            )
        return f.readings[0]

    # ------------------------------------------------------------------ frames

    def way(self, c: _Clause, t: Token, target: str | None, owner: Token | None, seen: Token | None) -> tuple[Field, Field]:
        """Whose left it is: the frame and the direction."""
        word, span = t.value("dir"), self.spans([t])
        c.use([t])
        said = c.find("frame")
        c.use(said)
        kinds = {v for x in said for k, v in x.keys if k == "frame"}
        fits = _FITS.get(word)
        together = len(kinds) <= 1 if fits is None else kinds <= fits and kinds != {"world", "local"}
        need(together, "RELATION_UNSUPPORTED", "a direction and a viewpoint that do not go together")
        need(kinds != {"seen"} or seen is not None, "NOT_UNDERSTOOD", f"nobody is named who looks: {self.words(said)}")
        stage = self.scene.discipline == "stage"
        if word in ("up", "down", "+y", "-y"):
            return Field("world", "default"), Field({"+y": "up", "-y": "down"}.get(word, word), "span", span)
        if word == "audience":
            word = "downstage"
        if word in ("upstage", "downstage", "stage-left", "stage-right", "house-left", "house-right"):
            if not stage:
                if axis := self.decided(c, "frame"):
                    return Field("world", "answer"), Field(axis, "answer", span)
                raise self.ask(c, "FRAME_UNCLEAR", "frame", f"{self.words([t])}: this scene has no side for an audience. Which way?", _WORLD)
            return Field(word.partition("-")[0] if "-" in word else "stage", "span", span), Field(word, "span", span)
        side = word.partition("-")[2] if word.startswith(("camera-", "my-", "own-")) else word
        local = [x for x in said if x.has("frame", "local")]
        if word[0] in "+-":
            if not local and owner is None:
                return Field("world", "span" if said else "default", self.spans(said)), Field(word, "span", span)
            return Field(self._own(c, target, owner), "span", self.spans(local)), Field(word, "span", span)
        side = {"front": "forward"}.get(side, side)
        frame: str
        origin: Origin
        if found := self._frame(c, t, word, said, target=target, owner=owner, seen=seen):
            frame, origin, where = found
        elif answer := self.decided(c, "frame"):
            frame, origin, where = answer, "answer", ()
        else:
            raise self._whose(c, t, side, target)
        if frame in _WORLD_NAMES:
            return Field("world", origin, where), Field(frame, "answer", span)
        if frame in ("stage", "house"):
            need(side in ("left", "right"), "RELATION_UNSUPPORTED", f"{self.words([t])} has two readings for somebody who looks")
            return Field(frame, origin, where), Field(f"{frame}-{side}", "span", span)
        return Field(frame, origin, where), Field(side, "span", span)

    def _frame(
        self, c: _Clause, t: Token, word: str, said: Sequence[Token], *, target: str | None, owner: Token | None, seen: Token | None
    ) -> tuple[str, Origin, tuple[Span, ...]] | None:
        where = self.spans([*said, *([seen] if seen else [])])
        kinds = {v for x in said for k, v in x.keys if k == "frame"}
        if "house" in kinds or "stage" in kinds:
            need(self.scene.discipline == "stage", "RELATION_UNSUPPORTED", "this scene has no side for an audience")
            return ("house" if "house" in kinds else "stage"), "span", where
        v = self.b.viewer
        if seen is not None:
            i, _ = self.pick(c, seen, "frame-owner")
            o = self.scene.by_id()[i]
            need(o.kind in ("camera", "figure"), "RELATION_UNSUPPORTED", f"{self.call(i)} looks at nothing")
            return (f"camera:{i}" if o.kind == "camera" else f"object:{i}"), "span", where
        if word.startswith("camera-"):
            cameras = [o.id for o in self.scene.objects if o.kind == "camera"]
            if v and v.camera:
                return f"camera:{v.camera}", "viewer", self.spans([t])
            if len(cameras) == 1:
                return f"camera:{cameras[0]}", "scene", self.spans([t])
            if self.decided(c, "frame"):
                return None
            raise self.ask(c, "FRAME_UNCLEAR", "frame", "Which camera?", [(f"camera:{i}", self.call(i)) for i in cameras])
        if word.startswith("my-") or "viewer" in kinds:
            if v is None or (v.camera is None and v.heading is None):
                return None
            return (f"camera:{v.camera}" if v.camera else "viewer"), "span", where or self.spans([t])
        if word.startswith("own-") or "local" in kinds:
            return self._own(c, target, owner), "span", where or self.spans([t])
        if "world" in kinds:
            if self.decided(c, "frame"):
                return None
            raise self.ask(c, "FRAME_UNCLEAR", "frame", "The world has no left. Which axis?", _WORLD)
        # On a stage, two people are used to saying "left" for opposite sides. German usage even differs for the word itself.
        if (
            self.scene.discipline != "stage"
            and v is not None
            and (v.camera or v.heading is not None)
            and "buhne" not in fold(self.text[t.start : t.end])
        ):
            return (f"camera:{v.camera}" if v.camera else "viewer"), "viewer", ()
        return None

    def _own(self, c: _Clause, target: str | None, owner: Token | None) -> str:
        if owner is not None:
            return f"object:{self.pick(c, owner, 'frame-owner')[0]}"
        if target is None:
            raise self.ask(c, "FRAME_UNCLEAR", "frame", "Whose own axes?")
        parent = self.scene.by_id()[target].parent
        if parent is not None and not any(re.search(r"own|propre|eigen", fold(self.text[t.start : t.end])) for t in c.find("frame", "local")):
            if answer := self.decided(c, "frame"):
                return answer
            raise self.ask(c, "FRAME_UNCLEAR", "frame", "Whose local axes?", [(f"object:{i}", self.call(i)) for i in (target, parent)])
        return f"object:{target}"

    def _whose(self, c: _Clause, t: Token, side: str, target: str | None) -> _Ask:
        """Only sides that differ. Two people who mean the same way are no question."""
        options: list[tuple[str, str]] = []
        if side in ("left", "right"):
            if self.scene.discipline == "stage":
                options += [("stage", f"{side} for a performer who faces the audience"), ("house", f"{side} for the audience")]
            v = self.b.viewer
            if v is not None and (v.camera or v.heading is not None):
                options.append(
                    (f"camera:{v.camera}", f"{side} in the picture of {self.call(v.camera)}")
                    if v.camera
                    else ("viewer", f"{side} from where you look")
                )
        if target is not None and upright(self.scene.by_id()[target]):
            options.append((f"object:{target}", f"{side} from its own side"))
        if len(options) < 2:
            options += _WORLD
        return self.ask(c, "FRAME_UNCLEAR", "frame", f"Whose {side} is {self.words([t])}?", options)

    # ----------------------------------------------------------------- actions

    def action(self, c: _Clause) -> Action:
        things = c.find("thing")
        amounts = [t.amount for t in c.find("amount") if t.amount]
        only_cues = bool(things) and all(t.thing and t.thing.cues and not t.thing.objects for t in things)
        timed = any(a.clock or (a.readings and a.readings[0].kind == "time") for a in amounts)
        if c.find("verb", "start", "later", "earlier") or c.find("when") or c.find("cue") or timed or only_cues:
            return "cue"
        if c.find("verb", "frame"):
            return "frame"
        if c.find("verb", "face", "turn"):
            first = next((t.thing for t in things), None)
            camera = first is not None and bool(first.objects) and all(self.scene.by_id()[i].kind == "camera" for i in first.objects)
            return "frame" if camera else "face"
        if c.find("verb", "keep") or c.find("least") or (c.find("rel", "between") and c.find("amount") and not c.find("verb")):
            return "keep-clear"
        return "move"

    def move(self, c: _Clause) -> Intent:
        view = self._viewpoint(c)
        owner = None if view is not None else self._owner(c)
        roles = _roles(c.main, {t.start for t in (view, owner) if t})
        plain = list(roles.plain)
        need(
            not c.find("rel", "beside", "between"),
            "RELATION_UNSUPPORTED",
            f"{self.words(c.find('rel', 'beside', 'between'))}: places beside something are not supported",
        )
        got = self.attempt(lambda: self.target(c, plain))
        c.use(c.find("verb"))
        if got is not None:
            self.may(got[0])
        elif plain and plain[0].thing:
            # Whichever it is, a locked one can't move.
            need(not all(self.scene.by_id()[i].locked for i in plain[0].thing.objects), "TARGET_LOCKED", "everything with that name is locked")
        away, near = c.find("rel", "away", "away-from"), c.find("rel", "toward", "toward-to")
        c.use([*away, *near])
        refs = [t for _, t in roles.after]
        wanted, late = self._gap(c, plain[0] if plain else None, got[0] if got else None)
        dirs = [t for t in c.main if t.has("dir")]
        if raising := c.find("verb", "raise", "lower"):
            up = "up" if raising[0].has("verb", "raise") else "down"
            need(all(d.has("dir", up) for d in dirs), "RELATION_UNSUPPORTED", "two directions at once")
            dirs = dirs or [Token(raising[0].start, raising[0].end, (("dir", up),))]
        need(len({d.value("dir") for d in dirs}) <= 1, "RELATION_UNSUPPORTED", "two directions at once")
        chosen = self.decided(c, "direction")
        need(len(refs) <= 1 and not (dirs and refs) and not (away and near), "RELATION_UNSUPPORTED", "more relations than one move can have")
        reference = self.attempt(lambda: self.pick(c, refs[0], "reference")) if refs else None
        if late is not None:
            second = self.attempt(lambda: self.pick(c, late, "gap-reference"))
            need(
                not reference or not second or reference[0] == second[0],
                "RELATION_UNSUPPORTED",
                "one move away from one thing and with a gap to another",
            )
            reference = reference or second
        if got and reference:
            need(got[0] != reference[0], "RELATION_UNSUPPORTED", "a thing has no distance from itself")
        way = self.attempt(lambda: self.way(c, dirs[0], got[0] if got else None, owner, view)) if dirs else None
        if chosen:
            way = Field("world", "answer"), Field(chosen, "answer")
        amounts = [t for t in c.main if t.amount and t.start not in c.used]
        distance = None
        if amounts or wanted is None:
            distance = self.attempt(lambda: self.amount(c, amounts, "length", "quantity", "How far?"))
        c.use(c.find("little"))
        stated = [*c.find("measure"), *c.find("measure", tokens=c.result)]
        if late is not None or wanted is not None or refs:
            c.use(stated)
        measure = stated[0].value("measure") if stated else None
        relation = "by" if dirs or chosen else "away" if away else "toward" if near else None
        if relation is None and got and (reference or refs):
            relation, wanted, distance, measure = self._from(c, wanted, distance, measure, any(r in ("to", "toward-to") for r, _ in roles.after))
        if relation is None and not refs:
            if late is None and wanted is None and not refs:
                self.open.append(self.ask(c, "DIRECTION_MISSING", "direction", "Which way?", _WORLD))
            relation = "gap"
        if relation in ("away", "toward") and not refs and late is None:
            self.open.append(self.ask(c, "REFERENCE_MISSING", "reference", f"{'Away from' if relation == 'away' else 'Closer to'} what?"))
        if relation == "by" and wanted is not None and late is None:
            self.open.append(self.ask(c, "REFERENCE_MISSING", "reference", "A gap to what?"))
        if relation == "gap" and not reference and not self.open:
            self.open.append(self.ask(c, "REFERENCE_MISSING", "reference", "A gap to what?"))
        if self.open:
            raise self.open[0]
        assert got is not None and relation is not None  # noqa: S101 - otherwise a question is open
        span = self.spans(dirs or [*away, *near])
        said = Field(relation, "span" if span else "answer" if self.decided(c, "measure") else "span", span or self.spans(refs))
        if relation == "by":
            assert way is not None and distance is not None  # noqa: S101
            return self._by(c, got, said, way, distance=distance, wanted=wanted, reference=reference)
        assert reference is not None  # noqa: S101
        return self._along(c, got, said, reference, distance=distance, wanted=wanted, measure=measure)

    def _from(
        self, c: _Clause, wanted: Amount | None, distance: Amount | None, measure: str | None, closer: bool
    ) -> tuple[str, Amount | None, Amount | None, str | None]:
        """ "1 m from the pillar" can be a way to go, a gap, or a distance between centres."""
        if distance is None:
            return "gap", wanted, None, measure
        answer = measure or self.decided(c, "measure")
        if answer is None:
            self.open.append(self.ask(c, "MEASURE_UNCLEAR", "measure", f"What is {distance.original}?", [
                ("move", f"the way it moves, {distance.original} {'closer' if closer else 'further away'}"),
                ("gap", "the clear gap afterwards, edge to edge"),
                ("centres", "the distance between the centres afterwards"),
            ]))  # fmt: skip
        if answer == "move":
            return "toward" if closer else "away", wanted, distance, None
        need(wanted is None, "RELATION_UNSUPPORTED", "two distances from one thing")
        return "gap", distance, None, answer

    def _viewpoint(self, c: _Clause) -> Token | None:
        """The camera or person in "as camera 1 sees it"."""
        for n, t in enumerate(c.main):
            if t.has("frame", "seen"):
                words = fold(self.text[t.start : t.end])
                back = words.startswith(("'s", "sees")) or words.endswith("gesehen")
                around = reversed(c.main[:n]) if back else iter(c.main[n + 1 :])
                return next((x for x in around if x.thing), None)
        return None

    def _owner(self, c: _Clause) -> Token | None:
        """The platform in "along the platform's own x axis"."""
        local, things = c.find("frame", "local"), [t for t in c.main if t.thing]
        axis = next((t for t in c.main if t.has("dir") and t.value("dir")[0] in "+-"), None)
        if axis and not local:
            # "the x axis of the platform". Only small words are between the two.
            n = c.main.index(axis) + 1
            while n < len(c.main) and (c.main[n].has("fill") or c.main[n].has("the") or c.main[n].has("rel", "from")):
                n += 1
            if n >= len(c.main) or not c.main[n].thing:
                return None
            # "along +x and the case" names a second thing and no owner, so the word for "of" has to be there.
            between = fold(self.text[axis.end : c.main[n].start])
            return (
                c.main[n] if re.fullmatch(r"\W*(axis |achse )?(of|de|du|des|d'|de la|de l'|von|vom|von der|von dem|der)\b[^,;:]*", between) else None
            )
        if not local or not c.find("dir"):
            return None
        before = [t for t in things if t.end <= local[0].start and "'s" in fold(self.text[t.end : local[0].start])]
        behind = [t for t in things if t.start > local[0].end]
        found = before[-1] if before else behind[0] if behind and len(things) > 1 else None
        return found if found is None or found is not things[0] or len(things) > 1 else None

    def _gap(self, c: _Clause, target: Token | None, target_id: str | None) -> tuple[Amount | None, Token | None]:
        """What is said about the gap afterwards: how much, and to what if that is said."""
        late = c.result
        marks = [*c.find("gap"), *c.find("gap", tokens=late)]
        inside = [t for t in late if t.amount]
        if not marks and not inside:
            return None, None
        c.use(
            [
                *marks,
                *c.find("result", tokens=late),
                *c.find("them", tokens=late),
                *c.find("it", tokens=late),
                *c.find("rel", tokens=late),
                *c.find("clear", tokens=late),
            ]
        )
        if not inside:
            # "with a gap of 1 m": the amount next to the word.
            at = c.main.index(marks[0]) if marks and marks[0] in c.main else 0
            near = sorted((t for t in c.main if t.amount), key=lambda t: abs(c.main.index(t) - at))
            inside = near[:1]
        distance = [t for t in marks if t.has("gap", "distance")]
        said = [*c.find("measure"), *c.find("measure", tokens=late)]
        if distance and not said and self.decided(c, "measure") is None:
            self.open.append(self.ask(c, "MEASURE_UNCLEAR", "measure", f"From where to where is {self.words(distance[:1])}?", [
                ("gap", "the clear gap, edge to edge"), ("centres", "between the centres"),
            ]))  # fmt: skip
        amount = self.attempt(lambda: self.amount(c, inside, "length", "gap", "How large should the gap be?"))
        others = []
        for t in (x for x in late if x.thing):
            assert t.thing is not None  # noqa: S101
            if target_id is not None and t.thing.objects == (target_id,):
                c.use([t])
            else:
                others.append(t)
        need(len(others) <= 1, "RELATION_UNSUPPORTED", "a gap to more than one thing")
        return amount, others[0] if others else None

    def _by(
        self, c: _Clause, got: tuple[str, Field], said: Field, way: tuple[Field, Field], *, distance: Amount, wanted: Amount | None,
        reference: tuple[str, Field] | None,
    ) -> Intent:  # fmt: skip
        frame, word = way
        if distance.value < 0:
            if word.value[0] not in "+-":
                positive = f"{-distance.value} m"
                raise self.ask(
                    c,
                    "SIGN_UNCLEAR",
                    "quantity",
                    f"{distance.original} to the {word.value} can be a slip or the other way.",
                    [(positive, f"{positive} to the {word.value}")],
                )
            word = replace(word, value={"+": "-", "-": "+"}[word.value[0]] + word.value[1:])
            distance = replace(distance, value=-distance.value)
        need(float(distance.value) > TOLERANCE, "ALREADY_SO", "a move by nothing")
        v = self.b.viewer
        world = direction(word.value, frame.value, self.scene, v.heading if v else None)
        o = self.scene.by_id()[got[0]]
        to = _moved(o, world, float(distance.value))
        post: list[dict[str, object]] = [{"kind": "position", "object": o.id, "at": list(to)}]
        if wanted is not None and reference is not None:
            post.append({"kind": "gap", "objects": [reference[0], o.id], "metres": float(wanted.value)})
            after = gap(self.scene.by_id()[reference[0]], replace(o, position=to)).metres
            if abs(after - float(wanted.value)) > TOLERANCE:
                answer = self.decided(c, "conflict")
                if answer != "distance":
                    text = f"After {distance.original} the gap to {self.call(reference[0])} is {_metres(after)}, and not {wanted.original}."
                    raise self.ask(c, "QUANTITIES_CONFLICT", "conflict", text,
                                   [("distance", f"move {distance.original}; the gap is then {_metres(after)}")])  # fmt: skip
                wanted = None
                post.pop()
        return self._done(
            Intent("move", got[1], said, reference[1] if reference else None, frame, word, world, distance, wanted, op=Op("move", o.id, to)), post
        )

    def _along(
        self, c: _Clause, got: tuple[str, Field], said: Field, reference: tuple[str, Field], *,
        distance: Amount | None, wanted: Amount | None, measure: str | None,
    ) -> Intent:  # fmt: skip
        """Moves along the shortest line between two footprints. What the gap is afterwards is measured and not added up."""
        by = self.scene.by_id()
        o, fixed = by[got[0]], by[reference[0]]
        middle = (measure or self.decided(c, "measure")) == "centres"
        span: Callable[[SceneObject, SceneObject], Gap] = centres if middle else gap
        now, name = span(fixed, o), "distance between the centres" if middle else "gap"
        if now.line is None:
            raise Refusal("OVERLAP", f"{self.call(o.id)} and {self.call(fixed.id)} touch or overlap, so there is no line between them")
        for amount in (distance, wanted):
            if amount is not None and amount.value < 0:
                raise self.ask(c, "SIGN_UNCLEAR", "quantity", f"{amount.original}: a distance is not negative.")
        sign = -1 if said.value == "toward" else 1
        world = (sign * now.line[0], 0.0, sign * now.line[1])

        def after(metres: float) -> tuple[tuple[float, float, float], float]:
            to = _moved(o, world, metres)
            return to, span(fixed, replace(o, position=to)).metres

        # So much of the way is needed for the gap that is wanted. Negative is the other way.
        needed = None if wanted is None else sign * (float(wanted.value) - now.metres)
        if distance is not None and wanted is not None and needed is not None:
            result = after(float(distance.value))[1]
            if abs(result - float(wanted.value)) > TOLERANCE:
                other = "" if needed >= 0 else ", the other way"
                answer = self.decided(c, "conflict")
                if answer is None:
                    text = (
                        f"The {name} is {_metres(now.metres)} now. Moving {distance.original} makes it {_metres(result)}, and not {wanted.original}."
                    )
                    raise self.ask(c, "QUANTITIES_CONFLICT", "conflict", f"{text} Which one counts?", [
                        ("distance", f"move {distance.original}; the {name} is then {_metres(result)}"),
                        ("gap", f"a {name} of {wanted.original}; that is a move of {_metres(abs(needed))}{other}"),
                    ])  # fmt: skip
                distance, wanted = (distance, None) if answer == "distance" else (None, wanted)
        if distance is None:
            assert needed is not None and wanted is not None  # noqa: S101 - one of the two was said
            if needed < 0 and said.value != "gap" and self.decided(c, "conflict") is None:
                raise self.ask(
                    c,
                    "DIRECTION_CONFLICT",
                    "conflict",
                    f"The {name} is {_metres(now.metres)} now, so {wanted.original} is the other way.",
                    [("gap", f"a {name} of {wanted.original}, {_metres(-needed)} the other way")],
                )
            metres = needed
        else:
            metres = float(distance.value)
        need(abs(metres) > TOLERANCE, "ALREADY_SO", f"the distance is {_metres(now.metres)} already")
        need(now.metres + sign * metres > TOLERANCE, "OVERLAP", f"{self.call(o.id)} would touch {self.call(fixed.id)}")
        to, result = after(metres)
        aimed = float(wanted.value) if wanted is not None else now.metres + sign * metres
        need(abs(result - aimed) <= TOLERANCE, "POSTCONDITION_FAILED", "the gap after the move is another one")
        kind = "centre-distance" if middle else "gap"
        post: list[dict[str, object]] = [
            {"kind": kind, "objects": [fixed.id, o.id], "metres": nano(aimed)}, {"kind": "position", "object": o.id, "at": list(to)},
        ]  # fmt: skip
        moved = (world[0], 0.0, world[2]) if metres > 0 else (-world[0] + 0.0, 0.0, -world[2] + 0.0)
        frame, word = (
            Field("centres" if middle else "between", "default"),
            Field("away" if (sign > 0) is (metres > 0) else "toward", said.origin, said.spans),
        )
        return self._done(Intent("move", got[1], said, reference[1], frame, word, moved, distance, wanted, op=Op("move", o.id, to)), post)

    def face(self, c: _Clause) -> Intent:
        roles = _roles(c.main, set())
        away = c.find("rel", "away", "away-from")
        c.use([*c.find("verb"), *away, *c.find("rel", "toward", "toward-to")])
        things = [*roles.plain, *(t for _, t in roles.after)]
        crowd = [t for t in c.main if t.has("dir")]
        got = self.attempt(lambda: self.target(c, [t for t in roles.plain if not (c.find("it") and t.start > c.find("it")[0].start)]))
        if got is not None:
            self.may(got[0])
        rest = [t for t in things if t.start not in c.used]
        need(
            len(rest) + len(crowd) <= 1 and all(t.has("dir", "audience") for t in crowd),
            "RELATION_UNSUPPORTED",
            "a thing can face one other thing, or the audience",
        )
        if not rest and not crowd:
            self.open.append(self.ask(c, "REFERENCE_MISSING", "reference", "Towards what?"))
        need(not crowd or self.scene.discipline == "stage", "RELATION_UNSUPPORTED", "this scene has no side for an audience")
        c.use(crowd)
        reference = self.attempt(lambda: self.pick(c, rest[0], "reference")) if rest else None
        if self.open:
            raise self.open[0]
        assert got is not None  # noqa: S101
        by = self.scene.by_id()
        o = by[got[0]]
        need(upright(o), "TILTED", f"{self.call(o.id)} is tilted")
        line: tuple[float, float] | None = (0.0, 1.0)
        if reference is not None:
            need(reference[0] != o.id, "RELATION_UNSUPPORTED", "a thing can't face itself")
            line = centres(o, by[reference[0]]).line
        if line is None:
            raise Refusal("OVERLAP", "one stands on the other, so there is no direction between them")
        if away:
            line = (-line[0], -line[1])
        x, z = facing(o)
        need(x * line[0] + z * line[1] < _COS, "ALREADY_SO", f"{self.call(o.id)} faces that way already")
        turn = (o.rotation[0], bearing(o, line), o.rotation[2])
        post: list[dict[str, object]] = [{"kind": "faces", "object": o.id, "to": reference[0] if reference else None, "away": bool(away)}]
        frame, word = (Field("house", "span", self.spans(crowd)), Field("audience", "span", self.spans(crowd))) if crowd else (None, None)
        said = Field("facing-away" if away else "facing", "span", self.spans(c.find("verb")))
        return self._done(
            Intent("face", got[1], said, reference[1] if reference else None, frame, word, (line[0], 0.0, line[1]), op=Op("rotate", o.id, turn)), post
        )

    def keep(self, c: _Clause) -> Intent:
        roles = _roles(c.main, set())
        tokens = [*roles.between, *roles.plain, *(t for _, t in roles.after)]
        need(
            not c.find("dir") and not c.find("rel", "toward", "toward-to", "beside") and len(tokens) <= 2,
            "RELATION_UNSUPPORTED",
            "a clear space is between two things",
        )
        c.use([t for k in ("verb", "clear", "gap", "least", "measure", "them") for t in c.find(k)])
        c.use(c.find("rel", "between", "away", "away-from"))
        need(not c.find("measure", "centres"), "RELATION_UNSUPPORTED", "a clear space is measured from edge to edge")
        one = self.attempt(lambda: self.target(c, tokens))
        two = None
        if len(tokens) == 2:
            two = self.attempt(lambda: self.pick(c, tokens[1], "reference"))
        else:
            self.open.append(self.ask(c, "REFERENCE_MISSING", "reference", "Clear between which two things?"))
        amounts = [t for t in (*c.main, *c.result) if t.amount]
        quantity = self.attempt(lambda: self.amount(c, amounts, "length", "quantity", "How much room?"))
        c.use([*c.find("result", tokens=c.result), *c.find("gap", tokens=c.result)])
        if self.open:
            raise self.open[0]
        assert one is not None and two is not None and quantity is not None  # noqa: S101
        need(one[0] != two[0], "RELATION_UNSUPPORTED", "a clear space is between two things")
        need(quantity.value > 0, "RELATION_UNSUPPORTED", "a clear space is larger than nothing")
        by = self.scene.by_id()
        need({one[0], two[0]} & self.b.allowed, "NOT_PERMITTED", "you may change neither of the two")
        need(upright(by[one[0]]) and upright(by[two[0]]), "TILTED", "the footprint of a tilted thing is not worked out")
        post: list[dict[str, object]] = [{"kind": "clearance", "objects": [one[0], two[0]], "atLeast": float(quantity.value)}]
        return self._done(
            Intent(
                "keep-clear", one[1], Field("clearance", "span", self.spans(c.find("verb"))), two[1], Field("between", "default"), quantity=quantity
            ),
            post,
        )

    def camera(self, c: _Clause) -> Intent:
        by = self.scene.by_id()

        def shoots(t: Token) -> bool:
            return bool(t.thing and t.thing.objects) and all(by[i].kind == "camera" for i in t.thing.objects)  # type: ignore[union-attr]

        c.use([*c.find("verb"), *c.find("rel", "toward", "toward-to")])
        things = c.find("thing")
        need(
            not c.find("dir") and not c.find("amount") and not c.find("rel", "away", "away-from", "beside"),
            "RELATION_UNSUPPORTED",
            "a camera is aimed at one thing",
        )
        camera = next((t for t in things if shoots(t)), None)
        rest = [t for t in things if t is not camera]
        need(len(rest) <= 1, "RELATION_UNSUPPORTED", "a camera is aimed at one thing")
        got: tuple[str, Field] | None
        if camera is not None:
            try:
                got = self.pick(c, camera, "target")
            except _Ask as ask:
                ask.code = "WHICH_CAMERA"
                self.open.append(ask)
                got = None
        else:
            got = self.attempt(lambda: self._which_camera(c))
        if got is not None:
            self.may(got[0])
        its = c.find("it")
        c.use(its)
        reference: tuple[str, Field] | None = None
        if rest:
            reference = self.attempt(lambda: self.pick(c, rest[0], "reference"))
        elif its and self.last is not None and not self.last_is_cue:
            reference = self.last, Field(self.last, "span", self.spans(its[:1]))
        else:
            self.open.append(self.ask(c, "PRONOUN_UNCLEAR" if its else "REFERENCE_MISSING", "reference", "Aimed at what?"))
        if self.open:
            raise self.open[0]
        assert got is not None and reference is not None  # noqa: S101
        o, at = by[got[0]], by[reference[0]]
        need(o.id != at.id, "RELATION_UNSUPPORTED", "a camera can't film itself")
        turn = aim(o, at)
        ahead = looking(replace(o, rotation=turn))
        need(sum(p * q for p, q in zip(looking(o), ahead, strict=True)) < _COS, "ALREADY_SO", f"{self.call(o.id)} is aimed at it already")
        post: list[dict[str, object]] = [{"kind": "aimed-at", "object": o.id, "to": at.id}]
        world = (nano(ahead[0]), nano(ahead[1]), nano(ahead[2]))
        return self._done(
            Intent("frame", got[1], Field("aimed", "span", self.spans(c.find("verb"))), reference[1], world=world, op=Op("rotate", o.id, turn)), post
        )

    def _which_camera(self, c: _Clause) -> tuple[str, Field]:
        cameras = [o.id for o in self.scene.objects if o.kind == "camera"]
        if answer := self.decided(c, "target"):
            return answer, Field(answer, "answer")
        need(cameras, "NO_SUCH_OBJECT", "this scene has no camera")
        v = self.b.viewer
        if v and v.camera:
            return v.camera, Field(v.camera, "viewer")
        if len(cameras) == 1:
            return cameras[0], Field(cameras[0], "scene")
        raise self.ask(c, "WHICH_CAMERA", "target", "With which camera?", [(i, self.call(i)) for i in cameras[:MAX_OPTIONS]])

    # -------------------------------------------------------------------- cues

    def pick_cue(self, c: _Clause, t: Token | None, slot: str) -> tuple[str, Field]:
        span = self.spans([t]) if t else ()
        if t:
            c.use([t])
        if answer := self.decided(c, slot):
            return answer, Field(answer, "answer", span)
        need(self.cues, "NO_SUCH_CUE", "this scene has no cues")
        ids = t.thing.cues if t and t.thing else tuple(self.cues)
        need(ids, "NO_SUCH_CUE", f"no cue is called {self.words([t] if t else [])}")
        if len(ids) > 1 or t is None:
            raise self.ask(c, "WHICH_CUE", slot, "Which cue?", [(i, f"{self.cues[i].name} ({i})") for i in ids[:MAX_OPTIONS]])
        return ids[0], Field(ids[0], "span", span)

    def cue(self, c: _Clause) -> Intent:
        roles = _roles(c.main, set())
        need(
            not c.result and not c.find("dir") and not c.find("rel", "away", "away-from", "toward", "toward-to", "between", "beside"),
            "RELATION_UNSUPPORTED",
            "a cue only has a time",
        )
        verbs = c.find("verb")
        c.use([*verbs, *c.find("cue"), *c.find("when"), *c.find("it")])
        refs = [(r, t) for r, t in roles.after if r in ("after", "before", "with", "using")]
        plain = [*roles.plain, *(t for r, t in roles.after if r not in ("after", "before", "with", "using"))]
        need(len(plain) <= 1 and len(refs) <= 1, "RELATION_UNSUPPORTED", "more cues than one at a time")
        got: tuple[str, Field] | None
        if not plain and c.find("it") and self.last_is_cue and self.last:
            got = self.last, Field(self.last, "span", self.spans(c.find("it")[:1]))
        elif not plain and c.find("it"):
            self.open.append(self.ask(c, "PRONOUN_UNCLEAR", "target", "Which cue?", [(i, x.name) for i, x in self.cues.items()][:MAX_OPTIONS]))
            got = None
        else:
            got = self.attempt(lambda: self.pick_cue(c, plain[0] if plain else None, "target"))
        if got is not None:
            need(not self.cues[got[0]].muted, "CUE_MUTED", f"{self.cues[got[0]].name} is in a muted part")
            need(got[0] in self.b.allowed, "NOT_PERMITTED", f"you may not change {self.cues[got[0]].name}")
        other = self.attempt(lambda: self.pick_cue(c, refs[0][1], "reference")) if refs else None
        relation = self._when(c, refs[0][0] if refs else None)
        c.use(c.find("rel"))
        amounts = [t for t in c.main if t.amount]
        need(not (relation == "with" and amounts), "RELATION_UNSUPPORTED", "at the same time, and at another time")
        quantity = None if relation == "with" else self.attempt(lambda: self.amount(c, amounts, "time", "quantity", "When, or by how much?"))
        c.use(c.find("little"))
        if relation is None and quantity is not None:
            relation = self.decided(c, "when")
            if relation is None:
                self.open.append(
                    self.ask(
                        c,
                        "TIME_UNCLEAR",
                        "when",
                        f"What is {quantity.original}?",
                        [("at", "the time at which it starts"), ("later", "later than now"), ("earlier", "earlier than now")],
                    )
                )
        if self.open:
            raise self.open[0]
        assert got is not None and relation is not None and self.b.clock is not None  # noqa: S101
        own, clock = self.cues[got[0]], self.b.clock
        need(other is None or other[0] != own.id, "RELATION_UNSUPPORTED", "a cue can't follow itself")
        ticks = 0
        if quantity is not None:
            if quantity.value < 0:
                raise self.ask(c, "SIGN_UNCLEAR", "quantity", f"{quantity.original}: a time is not negative.")
            exact = quantity.value * clock.ticks_per_second
            need(exact.denominator == 1, "NOT_ON_A_TICK", f"{quantity.original} is no whole number of ticks")
            ticks = int(exact)
        base = 0 if relation == "at" else self.cues[other[0]].tick if other else own.tick
        tick = base - ticks if relation in ("before", "earlier") else base + ticks
        need(0 <= tick < clock.duration, "CUE_OUTSIDE", f"{own.name} would start outside of the piece")
        need(tick != own.tick, "ALREADY_SO", f"{own.name} starts then already")
        post: list[dict[str, object]] = [{"kind": "cue-at", "cue": own.id, "tick": tick}]
        said = [*c.find("when"), *c.find("rel", "at", "to", "after", "before", "with"), *verbs]
        return self._done(
            Intent(
                "cue",
                got[1],
                Field(relation, "answer" if self.decided(c, "when") else "span", self.spans(said[:1])),
                other[1] if other else None,
                quantity=quantity,
                tick=tick,
            ),
            post,
        )

    def _when(self, c: _Clause, ref: str | None) -> str | None:
        if ref is not None:
            return "with" if ref == "using" else ref
        for name in ("later", "earlier"):
            if c.find("when", name) or (c.find("verb", name) and not c.find("rel", "at", "to")):
                return name
        clock = any(t.amount and t.amount.clock for t in c.main)
        return "at" if clock or c.find("rel", "at", "to") else None

    # -------------------------------------------------------------- the whole

    def _done(self, intent: Intent, post: list[dict[str, object]]) -> Intent:
        """The finished intent, after its own conditions were measured on a copy of the scene."""
        full = replace(intent, post=tuple(post))  # type: ignore[arg-type]
        if intent.op is not None:
            self.scene = apply_ops(self.scene, [intent.op])
            need(not failures(self.scene, {}, full.post), "POSTCONDITION_FAILED", "the edit does not do what was asked")
            need(_inside(self.scene, intent.op.target), "OUTSIDE_SCENE", f"{self.call(intent.op.target)} would leave the scene")
        elif intent.tick is not None:
            i = intent.target.value
            self.cues[i] = replace(self.cues[i], tick=intent.tick)
        self.last, self.last_is_cue = intent.target.value, intent.action == "cue"
        return full

    def _first_look(self, tokens: Sequence[Token]) -> None:
        """What ends a request whatever else it says."""
        no = [t for t in tokens if t.has("no")]
        need(not no, "UNSUPPORTED_ACTION", f"{self.words(no)}: {', '.join(sorted({t.value('no') for t in no}))} is not supported")
        shares = [t for t in tokens if t.amount and t.amount.problem == "ANGLE_OR_SHARE"]
        need(not shares, "UNSUPPORTED_ACTION", f"{self.words(shares)}: turning by an angle and setting a share are not supported")
        nobody = [t for t in tokens if t.thing and not t.thing.objects and not t.thing.cues]
        need(not nobody, "NO_SUCH_OBJECT", f"nothing in this scene is called {self.words(nobody)}")
        for n, t in enumerate(tokens):
            if t.has("unknown"):
                before, after = tokens[n - 1] if n else None, tokens[n + 1] if n + 1 < len(tokens) else None
                if (before and before.has("cue")) or (after and after.has("cue")):
                    raise Refusal("NO_SUCH_CUE", f"no cue is called {self.words([t])}")
                need(
                    not (before and before.has("the") and self.text[t.start].isalpha()),
                    "NO_SUCH_OBJECT",
                    f"nothing in this scene is called {self.words([t])}",
                )
        for a, b, d in zip(tokens, tokens[1:], tokens[2:], strict=False):
            # "the 0.4 m bench": its size, and not how far it goes.
            need(not (a.has("the") and b.amount and d.thing), "NOT_UNDERSTOOD", f"{self.words([b])} describes a thing here")
        strange = [t for t in tokens if t.has("unknown")]
        need(not strange, "NOT_UNDERSTOOD", f"these words are not known here: {self.words(strange)}")
        need("?" not in self.text or any(t.has("polite") for t in tokens), "NOT_UNDERSTOOD", "this is a question and no request")
        units = [t for t in tokens if t.amount and t.amount.problem == "UNIT_UNSUPPORTED"]
        need(not units, "UNIT_UNSUPPORTED", f"{self.words(units)}: that unit is not read here")

    def _two_targets(self, tokens: Sequence[Token]) -> None:
        """ "Move A and B 1 m": one move each, or both as one? The gaps differ, so a person says it."""
        words = [t for t in tokens if _word(t)]
        apart = any(t.has("verb", "keep") for t in tokens) and any(t.has("gap") for t in tokens)
        for a, both, b in zip(words, words[1:], words[2:], strict=False):
            if a.thing and both.has("and") and b.thing:
                before = words[: words.index(a)]
                loose = not any(t.amount or t.has("dir") or t.has("rel") or t.thing for t in before)
                same = self.text[both.start : both.end].isalpha() and self.text[both.start : both.end].lower() in ("and", "und", "et")
                if loose and same and not apart:
                    raise _Ask(
                        "ONE_AT_A_TIME", "target", f"{self.words([a, b])}: one after the other, or as one group? Please write one sentence for each."
                    )

    def run(self) -> tuple[Intent, ...]:
        b = self.b
        need(b.locale in LOCALES, "LOCALE_UNSUPPORTED", f"one of {', '.join(LOCALES)}")
        need(
            self.text.strip() and len(self.text.encode("utf-16-le", "replace")) // 2 <= MAX_TEXT,
            "BRIEF_REFUSED",
            f"a brief has 1 to {MAX_TEXT} characters",
        )
        need(b.asked_at == revision(b.scene), "STALE_REVISION", "the scene has changed since this was written")
        if b.viewer and b.viewer.camera:
            o = b.scene.by_id().get(b.viewer.camera)
            need(o is not None and o.kind == "camera", "BRIEF_REFUSED", "the view is through a camera that is not in the scene")
        objects, cues = names_of(b.scene.objects, {c.id: c.name for c in b.cues}, b.aliases)
        tokens = read(self.text, b.locale, objects, cues)
        self._first_look(tokens)
        self._two_targets(tokens)
        clauses = _clauses(tokens)
        need(clauses, "NOT_UNDERSTOOD", "nothing is asked for")
        left_alone: list[tuple[_Clause, Token]] = []
        wanted: list[_Clause] = []
        for c in clauses:
            whole = [*c.main, *c.result]
            if not any(t.has("not") or t.has("still") for t in whole):
                wanted.append(c)
                continue
            things = [t for t in whole if t.thing]
            plain = not any(t.amount or t.has("dir") or t.has("frame") for t in whole)
            need(
                plain and len(things) == 1 and not any(t.has("not") for t in whole if any(x.has("still") for x in whole)),
                "NEGATED",
                "only leaving one thing where it is can be read here",
            )
            # "Move the bench, no, the case" takes something back. It doesn't say what to leave alone.
            taken_back = any(t.has("not") and fold(self.text[t.start : t.end]) in ("no", "non") for t in whole)
            need(not taken_back, "NEGATED", "a correction inside a request is not read here")
            left_alone.append((c, things[0]))
        need(wanted, "NEGATED", "the sentence only says what should not happen")
        still = {self.pick(c, t, "target")[0] for c, t in left_alone if t.thing and t.thing.objects}
        out: list[Intent] = []
        first: _Ask | None = None
        for number, c in enumerate(wanted):
            c.number, self.open = number, []
            try:
                action = self.action(c)
                intent = {"move": self.move, "face": self.face, "keep-clear": self.keep, "frame": self.camera, "cue": self.cue}[action](c)
                self._all_used(c, action)
                if intent.target.value in still and action != "keep-clear" and self.decided(c, "contradiction") != "change":
                    raise self.ask(
                        c,
                        "CONTRADICTION",
                        "contradiction",
                        f"{self.call(intent.target.value)} should change and stay. Which one?",
                        [("change", "change it")],
                    )
                out.append(intent)
            except _Ask as ask:
                first = first or ask
                self.missing += [a.slot for a in self.open] or [ask.slot]
                self._all_used(c, None)
            except Refusal as refusal:
                if first is None or refusal.code in _FINAL:
                    raise
        if first:
            raise first
        return tuple(out)

    def _all_used(self, c: _Clause, action: Action | None) -> None:
        """Nothing is dropped. A word without a use, or a verb of another action, ends the request."""

        def small(t: Token) -> bool:
            return not _word(t) or t.has("rel", "from", "to", "using", "at") or t.has("it") or t.has("result") or (t.has("is") and t in c.result)

        idle = [t for t in (*c.main, *c.result) if t.start not in c.used and not small(t)]
        if action is None:
            # A slot is open, so its words had no turn yet.
            idle = [t for t in idle if t.has("lock") or t.has("still") or t.has("is")]
        else:
            idle += [t for t in c.find("verb") if not t.has("verb", *_VERBS[action]) and t not in idle]
        need(not idle, "NOT_UNDERSTOOD", f"it is not clear what these are for: {self.words(idle)}")


_WORLD: Final = tuple((a, f"along {a} of the scene") for a in ("+x", "-x", "+z", "-z"))
_WORLD_NAMES: Final = frozenset(a for a, _ in _WORLD)
#: The viewpoints that may be said beside a direction that already has one. "Left" goes with any single one.
_FITS: Final[Mapping[str, frozenset[str]]] = {
    **dict.fromkeys(("up", "down", "+y", "-y"), frozenset({"world"})), **dict.fromkeys(_WORLD_NAMES, frozenset({"world", "local"})),
    **dict.fromkeys(("upstage", "downstage", "audience"), frozenset({"stage", "house"})),
    **dict.fromkeys(("stage-left", "stage-right"), frozenset({"stage"})), **dict.fromkeys(("house-left", "house-right"), frozenset({"house"})),
}  # fmt: skip
#: Cosine of the angle that still counts as the same direction.
_COS: Final = math.cos(math.radians(DEGREES))


def _moved(o: SceneObject, world: tuple[float, float, float], metres: float) -> tuple[float, float, float]:
    x, y, z = (nano(p + d * metres) for p, d in zip(o.position, world, strict=True))
    return x, y, z


def _inside(scene: Scene, i: str) -> bool:
    """The whole box, or the centre of what has no limits in the product, such as a camera."""
    o, (w, d, h) = scene.by_id()[i], scene.bounds
    low, high = box(o) if KINDS[o.kind][1] else (o.position, o.position)
    most = (w / 2, h, d / 2)
    return all(high[k] <= most[k] + 1e-7 and low[k] >= (0 if k == 1 else -most[k]) - 1e-7 for k in range(3))


def _metres(value: float) -> str:
    return f"{round(value, 3) + 0.0:g} m"


def _plain(q: Quantity) -> str:
    unit = "m" if q.kind == "length" else "s"
    return f"{_decimal(q.value)} {unit}"


def _decimal(value: Fraction) -> str:
    return f"{float(value):.9f}".rstrip("0").rstrip(".")


def ground(brief: Brief, answered: Sequence[tuple[str, str]] = ()) -> Grounded:
    """Always gives an answer. `answered` is what `answer` collected from earlier questions."""
    here = revision(brief.scene)
    g = _Grounder(brief, answered)
    try:
        return Grounded("PROCEED", here, intents=g.run())
    except Refusal as refusal:
        return Grounded("REFUSE", here, refusal.code, refusal.message)
    except _Ask as ask:
        q = Question(ask.code, ask.slot, ask.text, ask.options, here, brief_digest(brief), tuple(answered))
        return Grounded("ASK", here, ask.code, ask.text, missing=tuple(dict.fromkeys(g.missing or [ask.slot])), question=q)


def answer(brief: Brief, question: Question, value: str) -> Grounded:
    """Goes on with one answer. It only counts for the scene and the words that the question was about."""
    here = revision(brief.scene)

    def no(code: str, text: str) -> Grounded:
        return Grounded("REFUSE", here, code, text)

    if question.scene != here:
        return no("STALE_REVISION", "the scene has changed since the question")
    if question.brief_sha256 != brief_digest(brief):
        return no("ANSWER_REFUSED", "the question was about other words")
    if value == OTHER or not (question.options or question.code == "QUANTITY_MISSING"):
        return no("REPHRASE", "please write the request again")
    if question.options and value not in {o.value for o in question.options}:
        return no("ANSWER_REFUSED", "that was not one of the answers")
    return ground(brief, (*question.answered, (question.slot, value)))
