"""From a sentence to its parts: things that are named, amounts, and known words. Nothing is decided here.

Names are found first and taken out of the text, so that no word of a name can be read as an instruction. Words that
nobody knows stay, and the next step refuses the sentence because of them.
"""

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from functools import cached_property

from ..data.scene import SceneObject
from .quantity import Found, read_quantities
from .words import TAKEN, WHERE, Lexicon, concepts, fold, lexicon

#: A name with more words than this is only found as a whole. It is a sentence, and its words would fit half the room.
LONGEST = 4
#: Kinds of a scene whose word helps when the name has no word that is known.
KIND_NOUN = {"column": "pillar", "camera": "camera", "platform": "platform", "wall": "wall", "fixture": "lamp", "figure": "person"}


@dataclass(frozen=True, slots=True)
class Thing:
    """What one phrase can name. Several ids mean that somebody has to choose."""

    start: int
    end: int
    objects: tuple[str, ...]
    cues: tuple[str, ...]
    lock: str | None = None
    plural: bool = False


@dataclass(frozen=True, slots=True)
class Token:
    start: int
    end: int
    #: Kind and value. A word such as the German "nach" has several.
    keys: tuple[tuple[str, str], ...]
    thing: Thing | None = None
    amount: Found | None = None

    def has(self, kind: str, *values: str) -> bool:
        return any(k == kind and (not values or v in values) for k, v in self.keys)

    def value(self, kind: str) -> str:
        return next(v for k, v in self.keys if k == kind)


@dataclass(frozen=True)
class Name:
    """The words by which one object or cue can be called."""

    id: str
    texts: tuple[str, ...]
    kind: str | None

    @cached_property
    def whole(self) -> frozenset[str]:
        return frozenset(" ".join(fold(t).split()) for t in self.texts)

    @cached_property
    def words(self) -> frozenset[str]:
        """Its words and what they stand for. Empty for a long name."""
        nouns, traits = concepts()
        out: set[str] = set()
        for text in self.whole:
            plain = [w for w in re.findall(r"\w+", text) if w not in WHERE and w not in ("the", "le", "la", "les", "der", "die", "das", "den", "dem")]
            if len(plain) > LONGEST:
                continue
            out |= set(plain)
            for table, mark in ((nouns, "noun:"), (traits, "trait:")):
                out |= {mark + c for p, cs in table.items() if re.search(rf"(?<!\w){re.escape(p)}(?!\w)", text) for c in cs}
        return frozenset(out) if out else frozenset()

    @cached_property
    def heads(self) -> frozenset[str]:
        """The words that say what it is. In "Lamp on the chest" that is the lamp."""
        nouns, _ = concepts()
        out: set[str] = set()
        for text in self.whole:
            words = re.findall(r"\w+", text)
            if len([w for w in words if w not in WHERE]) > LONGEST + 1 or not self.words:
                continue
            cut = next((n for n, w in enumerate(words) if n and w in WHERE), len(words))
            front = " ".join(words[:cut])
            known = {f"noun:{c}" for p, cs in nouns.items() if re.search(rf"(?<!\w){re.escape(p)}(?!\w)", front) for c in cs}
            letters = [w for w in words[:cut] if not w.isdigit()]
            out |= known or set(letters[-1:])
        if not any(h.startswith("noun:") for h in out) and self.kind in KIND_NOUN:
            out.add(f"noun:{KIND_NOUN[self.kind]}")
        return frozenset(out)


def names_of(objects: Iterable[SceneObject], cues: Mapping[str, str], aliases: Mapping[str, Sequence[str]]) -> tuple[list[Name], list[Name]]:
    return (
        [Name(o.id, (o.name, *aliases.get(o.id, ())), o.kind) for o in objects],
        [Name(i, (n, *aliases.get(i, ())), None) for i, n in cues.items()],
    )


_QUOTED = re.compile(r"(?<!\w)\"([^\"]+)\"|“([^”]+)”|„([^“”]+)[“”]|«\s*([^»]+?)\s*»|(?<!\w)'((?:[^']|'(?=\w))+)'(?!\w)")
_ID = re.compile(r"(?<!\w)#([\w][\w:-]*)")


@dataclass
class _Reader:
    text: str
    locale: str
    objects: list[Name]
    cues: list[Name]
    flat: str = ""
    things: list[Thing] = field(default_factory=list)
    fixed: list[Token] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.flat = fold(self.text)

    @cached_property
    def lex(self) -> Lexicon:
        return lexicon(self.locale)

    def take(self, thing: Thing) -> None:
        self.things.append(thing)
        self.flat = self.flat[: thing.start] + TAKEN * (thing.end - thing.start) + self.flat[thing.end :]

    def fitting(self, words: Sequence[frozenset[str]], head: frozenset[str]) -> tuple[tuple[str, ...], tuple[str, ...]]:
        """Objects and cues to which every word applies. `head` is the word that says what it is."""
        one, two = ([n.id for n in names if head & n.heads and all(w & n.words or w & n.heads for w in words)] for names in (self.objects, self.cues))
        return tuple(one), tuple(two)

    def named(self, name: str) -> tuple[tuple[str, ...], tuple[str, ...]]:
        one, two = ([n.id for n in names if name in n.whole] for names in (self.objects, self.cues))
        return tuple(one), tuple(two)

    def quoted(self) -> None:
        for m in [*_QUOTED.finditer(self.flat)]:
            inside = " ".join(next(g for g in m.groups() if g is not None).split())
            objects, cues = self.named(inside)
            if not objects and not cues:
                inner = _Reader(inside, self.locale, self.objects, self.cues)
                inner.nouns()
                if len(inner.things) == 1 and not re.search(r"\w", inner.flat):
                    objects, cues = inner.things[0].objects, inner.things[0].cues
            self.take(Thing(m.start(), m.end(), objects, cues))
        for m in [*_ID.finditer(self.flat)]:
            # An id is exact, capitals included.
            i = self.text[m.start(1) : m.end(1)]
            self.take(Thing(m.start(), m.end(), tuple(n.id for n in self.objects if n.id == i), tuple(n.id for n in self.cues if n.id == i)))

    def whole_names(self) -> None:
        """Names as they are written in the scene, longest first. One that begins like an instruction needs quotation marks."""
        texts = sorted({t for n in (*self.objects, *self.cues) for t in n.whole}, key=len, reverse=True)
        for name in texts:
            if name.split()[0] in self.lex.verbs or name in self.lex.meaning or not re.search(r"\w", name):
                continue
            for m in [*re.finditer(rf"(?<!\w){re.escape(name).replace(chr(92) + ' ', chr(92) + 's+')}(?!\w)", self.flat)]:
                if re.search(r"(?:^|\s)\d+$", name) is None and " " not in name:
                    # One plain word is looked at with its neighbours, below, if it is a word for a kind of thing.
                    if name in self.lex.nouns:
                        continue
                objects, cues = self.named(name)
                same = [frozenset({w}) for w in re.findall(r"\w+", name) if w not in WHERE]
                heads = frozenset(h for n in (*self.objects, *self.cues) if name in n.whole for h in n.heads)
                more = self.fitting(same, heads)
                self.take(Thing(m.start(), m.end(), tuple(dict.fromkeys((*objects, *more[0]))), tuple(dict.fromkeys((*cues, *more[1])))))

    def phrases(self) -> None:
        """Fixed phrases with a noun in them, such as "camera left" or "from the performer's side". They name nobody."""
        fixed = [p for p in self.lex.meaning if " " in p and any(w in self.lex.nouns for w in re.findall(r"\w+", p))]
        for m in re.finditer(rf"(?<!\w)(?:{'|'.join(sorted(map(re.escape, fixed), key=len, reverse=True))})(?!\w)", self.flat):
            self.fixed.append(Token(m.start(), m.end(), self.lex.meaning[m[0]]))
        for t in self.fixed:
            self.flat = self.flat[: t.start] + TAKEN * (t.end - t.start) + self.flat[t.end :]

    def nouns(self) -> None:
        own = {h for n in (*self.objects, *self.cues) for h in n.heads if ":" not in h and h not in self.lex.meaning}
        known = sorted({*self.lex.nouns, *own}, key=len, reverse=True)
        pattern = re.compile(rf"(?<!\w)(?:{'|'.join(map(re.escape, known))})(?!\w)")
        while found := [*pattern.finditer(self.flat)]:
            # In English and German the last noun says what it is ("oak bench"), in French the first.
            m = found[0] if self.locale == "fr" else self._last(found)
            self._run(m)

    @staticmethod
    def _last(found: list[re.Match[str]]) -> re.Match[str]:
        out = found[0]
        for m in found[1:]:
            if m.start() - out.end() > 1:
                break
            out = m
        return out

    def _run(self, m: re.Match[str]) -> None:
        word = m[0]
        senses = self.lex.nouns.get(word, ())
        head = frozenset({word, *(f"noun:{n}" for n, _ in senses)})
        near = {w for n in (*self.objects, *self.cues) if head & n.heads for w in n.words}
        words, start, end, lock = [head], m.start(), m.end(), None

        def trait(p: str) -> frozenset[str] | None:
            if p in self.lex.traits:
                return frozenset({p, f"trait:{self.lex.traits[p]}"})
            return frozenset({p}) if p in near and p not in self.lex.verbs else None

        def lock_of(p: str) -> str | None:
            return next((v for k, v in self.lex.meaning.get(p, ()) if k == "lock"), None)

        while before := re.search(r"([^\W_]+)[\s-]+$", self.flat[:start]):
            p = before[1]
            if lock_of(p):
                lock = lock_of(p)
            elif self.locale != "fr" and (t := trait(p)):
                words.append(t)
            else:
                break
            start = before.start(1)
        while True:
            rest = self.flat[end:]
            if (n := re.match(r"\s+(\d+)(?![\d.,:/%]|\s*\w)", rest)) or (
                n := re.match(r"\s+(\d+)(?=\s)(?!\s+(?:mm|cm|m|s|ms|min|ft|in|half|et|und)\b)", rest)
            ):
                # "camera 2", also when there is none.
                if any(w.isdigit() for w in near):
                    words.append(frozenset({n[1]}))
                    end += n.end()
                    continue
            if self.locale == "en":
                n = re.match(r",?\s+the\s+([^\W_]+)\s+one(?!\w)", rest)
            else:
                n = re.match(r"\s+((?:en|de|aus|du|de la)\s+[^\W_]+)(?!\w)", rest) or re.match(r"\s+([^\W_]+)(?!\w)", rest)
                if n and self.locale == "fr" and n[1] not in self.lex.traits and " " in n[1]:
                    n = None
            if n is None:
                break
            if lock_of(n[1]):
                lock = lock_of(n[1])
            elif t := trait(n[1]):
                words.append(t)
            else:
                break
            end += n.end()
        objects, cues = self.fitting(words, head)
        self.take(Thing(start, end, objects, cues, lock, bool(senses) and all(p for _, p in senses)))


#: Marks that carry nothing. Any other sign that is left over is something that was not understood.
_QUIET = re.compile(r"[\s:!?()\"'“”„«»\-/…]")


def read(text: str, locale: str, objects: list[Name], cues: list[Name]) -> list[Token]:
    r = _Reader(text, locale, objects, cues)
    r.quoted()
    r.whole_names()
    r.phrases()
    r.nouns()
    out = [Token(t.start, t.end, (("thing", ""),), thing=t) for t in r.things] + r.fixed
    for f in read_quantities(text, locale, lambda at: r.flat[at] == TAKEN):
        # "a" is an article where no unit follows, and the reader of amounts knows that already.
        out.append(Token(f.start, f.end, (("amount", ""),), amount=f))
        r.flat = r.flat[: f.start] + TAKEN * (f.end - f.start) + r.flat[f.end :]
    for pattern in (_AXIS, r.lex.pattern):
        for m in [*pattern.finditer(r.flat)]:
            if pattern is _AXIS:
                sign, axis = m["sign"] or "+", next(a for a in (m["a"], m["b"], m["c"]) if a)
                keys: tuple[tuple[str, str], ...] = (("dir", f"{sign}{axis}"),)
            else:
                keys = r.lex.meaning[m[0]]
            out.append(Token(m.start(), m.end(), keys))
        for t in out:
            r.flat = r.flat[: t.start] + TAKEN * (t.end - t.start) + r.flat[t.end :]
    for m in re.finditer(r"\w+|.", r.flat, re.S):
        if m[0] in ",;.\n":
            out.append(Token(m.start(), m.end(), (("and", ""),)))
        elif TAKEN not in m[0] and not _QUIET.fullmatch(m[0]):
            out.append(Token(m.start(), m.end(), (("unknown", ""),)))
    return sorted(out, key=lambda t: t.start)


#: "+x", "the -z direction", "x axis", "along x", "x-Achse", "l'axe x". A letter alone is no axis.
_AXIS = re.compile(
    r"(?<![\w+-])(?:(?P<sign>[+-])\s?(?P<a>[xyz])(?:[\s-](?:axis|achse|direction|richtung))?"
    r"|(?P<b>[xyz])(?:[\s-](?:axis|achse|direction|richtung))"
    r"|(?:(?:axe|achse|along|world|entlang|selon)\s(?:the\s)?(?:world\s)?)(?P<c>[xyz]))(?!\w)"
)
