"""The compact ranker on a list of any length, in two passes over parts of it (#341). An experiment, for offline use.

`compact-set/1` (ml/src/scenographist_ml/ranker/model.py) gives each candidate a score that also depends on the mean
over all allowed candidates. Whoever ranks parts of a list and then the winners of the parts asks another question:
each part has a mean of its own. Here the first pass only adds up that mean over the whole list, and the second one
scores each candidate with it. So parts of any size give the numbers of the whole list, bit for bit.

The list is frozen between the passes: a digest over ids, permissions and numbers has to be the same in both. A
candidate that is not allowed is never read beyond that, and never given. The planner's limit of 64 stays as it is.
Only the standard library is used, so that this is a reference and no second runtime.
"""
import hashlib, heapq, itertools, math, struct
from dataclasses import dataclass

#: Bits behind the point for the sum. Whole numbers have no rounding, so neither the order nor the parts matter.
BITS = 60
FARTHEST = 10.0


class Refused(ValueError):
    def __init__(self, code, why):
        super().__init__(f'{code}: {why}')
        self.code = code


@dataclass(frozen=True)
class Item:
    id: str
    features: tuple
    allowed: bool


@dataclass(frozen=True)
class Weights:
    """The parameters by the names that the model gives them, as lists of rows, in float64."""
    values: dict
    width: int

    @staticmethod
    def drawn(rng, scene, candidate, width=32):
        """Random numbers. They have learned nothing, so they say nothing about which layout is good."""
        def table(rows, columns):
            r = 1 / math.sqrt(columns)
            return [[rng.uniform(-r, r) for _ in range(columns)] for _ in range(rows)]

        def layer(name, rows, columns):
            return {f'{name}.weight': table(rows, columns), f'{name}.bias': table(1, rows)[0]}

        head = {'head.0.weight': [rng.uniform(0.5, 1.5) for _ in range(3 * width)], 'head.0.bias': [rng.uniform(-0.5, 0.5) for _ in range(3 * width)]}
        scale = {f'{n}_{k}': [rng.uniform(*(-1, 1) if k == 'mean' else (0.5, 2)) for _ in range(size)] for n, size in (('scene', scene), ('candidate', candidate)) for k in ('mean', 'scale')}
        return Weights({**layer('scene.0', width, scene), **layer('candidate.0', width, candidate), **layer('candidate.2', width, width), **head, **layer('head.1', width, 3 * width), **layer('head.3', 1, width), **scale}, width)

    def _linear(self, name, x):
        return [math.sumprod(row, x) + b for row, b in zip(self.values[f'{name}.weight'], self.values[f'{name}.bias'])]

    def _scaled(self, name, x):
        return [max(-FARTHEST, min(FARTHEST, (v - m) / s)) for v, m, s in zip(x, self.values[f'{name}_mean'], self.values[f'{name}_scale'], strict=True)]

    def room(self, scene):
        return _gelu(self._linear('scene.0', self._scaled('scene', scene)))

    def each(self, features):
        return _gelu(self._linear('candidate.2', _gelu(self._linear('candidate.0', self._scaled('candidate', features)))))

    def score(self, each, around, room):
        x = [*each, *around, *room]
        mean = math.fsum(x) / len(x)
        spread = math.sqrt(math.fsum((v - mean) ** 2 for v in x) / len(x) + 1e-5)
        x = [(v - mean) / spread * w + b for v, w, b in zip(x, self.values['head.0.weight'], self.values['head.0.bias'])]
        return self._linear('head.3', _gelu(self._linear('head.1', x)))[0]


def _gelu(x):
    return [v * 0.5 * math.erfc(-v / math.sqrt(2)) for v in x]


def _checked(parts, size):
    """Item for item, with the digest of all that came so far."""
    digest, seen = hashlib.sha256(), set()
    for item in itertools.chain.from_iterable(parts):
        name = item.id.encode()
        digest.update(struct.pack('<I?', len(name), item.allowed) + name)
        if (short := hashlib.sha256(name).digest()[:16]) in seen:
            raise Refused('TWICE', f'{item.id} is there twice')
        seen.add(short)
        if item.allowed:
            if len(item.features) != size or not all(map(math.isfinite, item.features)):
                raise Refused('NOT_FINITE', f'{item.id} has a feature that is no number, or too few')
            digest.update(struct.pack(f'<{size}d', *item.features))
        yield item, digest


def rank(weights, scene, parts, best, still_allowed=lambda _: True):
    """The `best` allowed candidates as (score, id), highest first and at the same score the lower id first, and the
    digest of the list. `parts` is called for each pass and gives the list in parts. `still_allowed` is asked about
    each one at the end; one no is enough for no answer, because the list was made for another scene."""
    size, total, many, first = len(weights.values['candidate_mean']), [0] * weights.width, 0, hashlib.sha256()
    if best < 1:
        raise Refused('NOTHING_ASKED', 'at least one place')
    for item, first in _checked(parts(), size):
        if item.allowed:
            many += 1
            for i, v in enumerate(weights.each(item.features)):
                total[i] += int(math.ldexp(v, BITS))
    if not many:
        return [], first.hexdigest()
    around, room = [math.ldexp(t / many, -BITS) for t in total], weights.room(scene)
    top, second = [], hashlib.sha256()
    for item, second in _checked(parts(), size):
        if item.allowed:
            entry = _Entry(weights.score(weights.each(item.features), around, room), item.id)
            if len(top) < best:
                heapq.heappush(top, entry)
            elif top[0] < entry:
                heapq.heapreplace(top, entry)
    if first.digest() != second.digest():
        raise Refused('LIST_CHANGED', 'the second pass saw another list than the first one')
    out = [(e.score, e.id) for e in sorted(top, reverse=True)]
    if not all(still_allowed(i) for _, i in out):
        raise Refused('STALE', 'something is not allowed any more')
    return out, first.hexdigest()


class _Entry:
    """Greater is better: the higher score, and at the same one the lower id."""
    __slots__ = ('id', 'score')

    def __init__(self, score, name):
        self.score, self.id = score, name

    def __lt__(self, other):
        return (self.score, other.id) < (other.score, self.id)


def whole(weights, scene, items):
    """The same by the book, with the whole list in memory and an exact sum. For comparison."""
    allowed = [i for i in items if i.allowed]
    if not allowed:
        return []
    each = [weights.each(i.features) for i in allowed]
    around, room = [math.fsum(c) / len(each) for c in zip(*each)], weights.room(scene)
    return sorted(((weights.score(e, around, room), i.id) for e, i in zip(each, allowed)), key=lambda x: (-x[0], x[1]))


def winners_of_parts(weights, scene, items, part, best):
    """What must not be done: rank each part by itself, then its winners. Only to show the difference."""
    if len(items) <= part:
        return whole(weights, scene, items)[:best]
    kept = {n for i in range(0, len(items), part) for _, n in whole(weights, scene, items[i:i + part])[:best]}
    return whole(weights, scene, [i for i in items if i.id in kept])[:best]
