"""What the layout solver misses, and what happens to a long list of layouts on its way to the set ranker (#341).

Three parts, all offline, with the standard library only:

1. The ten reported cases without an answer. Each gets a proof in exact fractions, and the solver is asked again.
2. New small rooms. Every place is tried in whole millimetres and compared with what the solver gives.
3. Lists of 1 to 1,024 edits. The set ranker sees the mean of all allowed edits, so its order can change if a list is
   cut. Chunks and a shortlist are compared with two exact passes over the whole list.

Inputs and limits are in contracts/native-compute/fixtures/layout-coverage/manifest.v1.json.

  python3 scripts/layout-coverage.py --offline [--program native/target/release/sceno-native] [--receipt FILE]
  python3 scripts/layout-coverage.py --write-cases     takes the ten cases from the frozen data set again
  ml/.venv/bin/python scripts/layout-coverage.py --offline --torch     also runs the real CompactRanker
"""
import argparse, concurrent.futures, hashlib, itertools, json, math, pathlib, platform, random, sys, time, tracemalloc
from dataclasses import replace
from fractions import Fraction

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from native_planner import CONFIRM, SOLVE, ask  # noqa: E402
from scenographist_ml.canonical import canonical, sha256_hex  # noqa: E402
from scenographist_ml.data.candidates import make  # noqa: E402
from scenographist_ml.data.features import CANDIDATE_FEATURES, SCENE_FEATURES, candidate_features, scene_features  # noqa: E402
from scenographist_ml.data.files import frozen  # noqa: E402
from scenographist_ml.data.scene import KINDS, Op, box, eye  # noqa: E402
from scenographist_ml.data.schema import MAX_CANDIDATES, judge, read_sample, sample_digest  # noqa: E402
from scenographist_ml.errors import Refusal  # noqa: E402
from scenographist_ml.planner.baseline import gate, plan, revision_of  # noqa: E402
from scenographist_ml.planner.check import request_of  # noqa: E402
from scenographist_ml.planner.layout import ask_about  # noqa: E402
from scenographist_ml.planner.score import WISHES, wishes  # noqa: E402

FOLDER = HERE.parent / 'contracts' / 'native-compute' / 'fixtures' / 'layout-coverage'
MANIFEST = json.loads((FOLDER / 'manifest.v1.json').read_text())
CASES, CORRECTIONS = FOLDER / 'cases.v1.json', FOLDER / 'corrections.v1.json'
#: The cases that #300 reports: an answer is expected, and the planner has none.
REPORTED = {
    'validation': ['w2e014cead705.v0', 'w2e014cead705.v1', 'w57da82c88b23.v1', 'w7599a08d401f.v0', 'wca37b3b2e4b0.v1'],
    'test': ['w42190cf66919.v0', 'w42190cf66919.v1', 'w653d9d560dd0.v0', 'w7f48ae5fe34d.v0', 'w7f48ae5fe34d.v1'],
}


def at(xs, q):
    return sorted(xs)[min(len(xs) - 1, int(len(xs) * q))]


# 1. The ten cases


def exact(x):
    """The decimal number as it is written, not the binary one next to it."""
    return Fraction(repr(x)) if isinstance(x, float) else Fraction(x)


def proof(task, slides):
    """Why no permitted move can keep the rules, in fractions. None if this has no proof. It shares no code with a solver.

    A stop has to stand further right than the one before it. If only the second may move, it gets at most its longest
    move further. Something is hidden only if a solid crosses the line of sight, so if no solid can get to that line at
    all, nothing hides it."""
    by = {o.id: o for o in task.scene.objects}
    reach = {i: exact(s.metres) for i, s in slides.items()}
    for c in task.constraints:
        if c.kind == 'route-order':
            for a, b in itertools.pairwise(c.objects):
                best = exact(by[b].position[0]) + reach.get(b, 0) - exact(by[a].position[0]) + reach.get(a, 0)
                if best <= 0:
                    return {'rule': 'route-order', 'objects': [a, b], 'neededMoreThanM': '0', 'bestM': str(best)}
        if c.kind == 'hidden':
            a, b = (by[i] for i in c.objects)
            head = [[exact(o.position[k]) + (exact(o.size[2]) / 2 - Fraction(1, 10) if k == 1 and o.kind == 'figure' else 0) for k in range(3)] for o in (a, b)]
            why = []
            for o in task.scene.objects:
                if o.id in (a.id, b.id) or not KINDS[o.kind][0]:
                    continue
                if any(o.rotation):
                    return None
                half = [exact(o.size[0]) / 2, exact(o.size[2]) / 2, exact(o.size[1]) / 2]
                for k, name in enumerate(('x', 'height', 'z')):
                    far = 0 if k == 1 or o.locked else reach.get(o.id, 0)
                    low, high = exact(o.position[k]) - half[k] - far, exact(o.position[k]) + half[k] + far
                    line = sorted(h[k] for h in head)
                    if high <= line[0] or low >= line[1] and not low == line[0] == line[1] == high:
                        why.append({'object': o.id, 'axis': name, 'reachesM': [str(low), str(high)], 'lineM': [str(line[0]), str(line[1])]})
                        break
                else:
                    return None
            return {'rule': 'hidden', 'objects': [a.id, b.id], 'solidsThatCannotGetThere': why}
    return None


def write_cases():
    samples, labels, manifest = frozen()
    by = {s.id: s for s in samples}
    out = []
    for split, ids in REPORTED.items():
        for i in ids:
            s = by[i]
            q = request_of(s)
            allowed = [c for c in s.task.candidates if judge(s.task, c).feasible]
            where = {o.id: o.position for o in s.task.scene.objects}
            far = min(max((math.dist(where[o.target], o.value) for o in c.ops if o.type == 'move'), default=0) for c in allowed)
            out.append({
                'id': i, 'split': split, 'sampleSha256': sample_digest(s), 'expected': labels[i].expected, 'reachM': next(iter(q.slides.values())).metres, 'mayMove': sorted(q.slides),
                'leastMoveOfAnAllowedWrittenEditM': round(far, 9), 'solverSaidAt6e838a77': 'alternatives' if any(c.kind == 'hidden' for c in s.task.constraints) else 'exhausted',
                'question': ask_about(q.task, q.slides, q.shifts, q.search).raw.decode(),
            })  # fmt: skip
    return {'schema': 'sceno.model.layout-coverage-cases/v1', 'about': 'The ten cases of #300 where an answer is expected and the planner has none, with the question that the solver got. Synthetic. Written by scripts/layout-coverage.py --write-cases.', 'dataSetSha256': manifest['sha256'], 'cases': out}


def reported(program):
    fixture = json.loads(CASES.read_text())
    assert canonical(fixture) == canonical(write_cases()), 'the ten cases are not those of the data set'
    log = {c['id']: c for c in json.loads(CORRECTIONS.read_text())['corrections']}
    samples = {s.id: s for s in frozen()[0]}
    said = ask(program, [(SOLVE, [c['question'].encode()]) for c in fixture['cases']])
    rows = []
    for c, answer in zip(fixture['cases'], said, strict=True):
        s = samples[c['id']]
        found = proof(s.task, request_of(s).slides)
        assert found is not None and log[c['id']]['proof'] == found, f"{c['id']}: {json.dumps(found)}"
        assert c['leastMoveOfAnAllowedWrittenEditM'] > c['reachM']
        # A rule that the solver is never told about cannot be in its proof.
        told = 'hidden' not in {k.kind for k in s.task.constraints}
        assert answer['status'] == ('infeasible' if told else 'alternatives'), (c['id'], answer['status'])
        rows.append({'id': c['id'], 'class': log[c['id']]['class'], 'proof': found['rule'], 'solverBefore': c['solverSaidAt6e838a77'], 'solverNow': answer['status'], 'conflicts': [[x['limit'], x['why']] for x in answer['conflicts']]})
    return rows


# 2. New small rooms, in whole millimetres


def rect(b):
    return [[x / 1000, z / 1000] for x, z in ((b[0], b[1]), (b[2], b[1]), (b[2], b[3]), (b[0], b[3]))]


def shifted(b, x, z):
    return (b[0] + x, b[1] + z, b[2] + x, b[3] + z)


def overlap(a, b):
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def apart2(a, b):
    return sum(max(0, a[k] - b[k + 2], b[k] - a[k + 2]) ** 2 for k in (0, 1))


def new_room(r, movers, narrow, places):
    """Boxes in a room. Everything is a multiple of 100 mm, and the places of an aligned grid are whole millimetres."""
    room = (0, 0, 8000, 6000)

    def put(w, d):
        x, z = r.randrange(0, room[2] - w + 1, 100), r.randrange(0, room[3] - d + 1, 100)
        return (x, z, x + w, z + d)

    still = {f's{i}': put(r.randrange(400, 1300, 100), r.randrange(400, 1300, 100)) for i in range(r.randrange(2, 5))}
    move = {}
    while len(move) < movers:
        b = put(1000, 1000)
        if not any(overlap(b, o) for o in [*still.values(), *move.values()]):
            move[f'm{len(move)}'] = b
    gaps, zones, longest = [], {}, 20_000
    for m in move:
        gaps += [(m, s, r.randrange(300, 2600 if narrow else 1500, 100)) for s in still if r.random() < 0.6]
        if narrow:
            w, d = r.randrange(1050, 1500, 50), r.randrange(1050, 1500, 50)
            x, z = r.randrange(0, room[2] - w + 1, 50), r.randrange(0, room[3] - d + 1, 50)
            zones[m] = (x, z, x + w, z + d)
    if movers == 2:
        gaps.append(('m0', 'm1', r.randrange(500, 4000, 100)))
    if narrow and r.random() < 0.5:
        longest = r.randrange(1500, 6000, 500)
    wish = {m: (r.randrange(0, 8001, 100), r.randrange(0, 6001, 100)) for m in move}
    solver = MANIFEST['solver']
    goals = [{'id': f'{m}-wish', 'kind': 'placement', 'object': m, 'at': [w / 1000 for w in wish[m]], 'weight': 1, 'scale': 1} for m in move]
    if movers == 1:
        goals.append({'id': 'still', 'kind': 'movement', 'weight': 1, 'scale': 1})
    question = {
        'scene': {
            'schema': 'sceno.model.route-scene/v1', 'id': 'coverage', 'revision': 1, 'units': 'm', 'scaleSource': 'authored', 'rooms': [{'id': 'room', 'outline': rect(room)}], 'portals': [], 'routes': [], 'cues': [],
            'solids': [{'id': n, 'role': 'object', 'outline': rect(b), 'base': 0, 'top': 1, 'opaque': True, 'locked': n in still} for n, b in {**still, **move}.items()],
        },
        'revision': 1, 'freedoms': [{'object': m, 'zone': rect(room), 'maxMoveM': longest / 1000} for m in move],
        'limits': [{'id': f'{a}-{b}', 'kind': 'separation', 'objects': [a, b], 'minM': g / 1000} for a, b, g in gaps] + [{'id': f'{m}-zone', 'kind': 'zone', 'object': m, 'zone': rect(z)} for m, z in zones.items()],
        'goals': goals, 'outputs': {}, 'seed': 1, 'budget': solver['budget'], 'grid': places, 'keep': solver['keep'],
    }  # fmt: skip
    return {'room': room, 'still': still, 'move': move, 'gaps': gaps, 'zones': zones, 'longest': longest, 'wish': wish, 'question': question}


def permitted(w, by):
    """The rules by their definition. An object that stays put may touch or overlap what it did before."""
    place = {**w['still'], **{m: shifted(b, *by.get(m, (0, 0))) for m, b in w['move'].items()}}
    for m, (x, z) in by.items():
        b = place[m]
        if (x or z) and (x * x + z * z > w['longest'] ** 2 or b[0] < 0 or b[1] < 0 or b[2] > w['room'][2] or b[3] > w['room'][3] or any(overlap(b, o) for n, o in place.items() if n != m)):
            return False
    if any(apart2(place[a], place[b]) < g * g for a, b, g in w['gaps']):
        return False
    return all(place[m][0] >= z[0] and place[m][1] >= z[1] and place[m][2] <= z[2] and place[m][3] <= z[3] for m, z in w['zones'].items())


def values(w, by):
    """Each goal in metres, less is better."""
    out = []
    for m, b in w['move'].items():
        x, z = by.get(m, (0, 0))
        out.append(math.hypot(b[0] + 500 + x - w['wish'][m][0], b[1] + 500 + z - w['wish'][m][1]) / 1000)
    if len(w['move']) == 1:
        out.append(math.hypot(*by.get('m0', (0, 0))) / 1000)
    return out


def beats(a, b):
    return all(x <= y + 1e-9 for x, y in zip(a, b, strict=True)) and any(x < y - 1e-9 for x, y in zip(a, b, strict=True))


def by_trying(w, step):
    """All permitted places of the lattice and of staying put, and those that no other one beats."""
    lists = []
    for b in w['move'].values():
        xs, zs = (range(-b[0], w['room'][2] - b[2] + 1, step[0]), range(-b[1], w['room'][3] - b[3] + 1, step[1]))
        lists.append([(0, 0)] + [(x, z) for x in xs for z in zs if x or z])
    good = []
    for at_ in itertools.product(*lists):
        by = dict(zip(w['move'], at_, strict=True))
        if permitted(w, by):
            good.append((values(w, by), by))
    good.sort(key=lambda g: (sum(g[0]), g[0]))
    front = []
    for v, by in good:
        if not any(beats(o, v) or o == v for o, _ in front):
            front.append((v, by))
    return len(good), [v for v, _ in front]


def at_once(program, texts, ways=4):
    """The answers in the order of the questions, from a few programs side by side."""
    with concurrent.futures.ThreadPoolExecutor(ways) as pool:
        parts = list(pool.map(lambda i: ask(program, [(SOLVE, [t]) for t in texts[i::ways]]), range(ways)))
    return [parts[i % ways][i // ways] for i in range(len(texts))]


def compare(name, program):
    spec, r = MANIFEST['rooms'][name], random.Random(MANIFEST['seed'] + len(name))
    narrow = name == 'narrow'
    places = MANIFEST['solver']['grid'] if narrow else spec['gridPlaces']
    rooms = [new_room(r, spec['movers'][i % len(spec['movers'])], narrow, places) for i in range(spec['count'])]
    digest = sha256_hex(canonical([w['question'] for w in rooms]))
    full = [{**w['question'], 'budget': (places * places + 1) ** len(w['move']), 'keep': 5000} for w in rooms]
    many = [{**w['question'], 'keep': 5000} for w in rooms]
    kinds = {'planner': [w['question'] for w in rooms], 'plannerAll': many, 'wholeGrid': full}
    texts = {k: [json.dumps(q).encode() for q in v] for k, v in kinds.items()}
    answers = {k: at_once(program, v) for k, v in texts.items()}
    # Each answer goes back once in reverse order, so that the solver checks its own layouts again.
    given = [(t, a) for t, a in zip(texts['planner'], answers['planner'], strict=True) if a['status'] == 'alternatives']
    again = ask(program, [(CONFIRM, [t, json.dumps({'problem': a['problem'], 'order': [{'id': x['id'], 'moves': x['moves']} for x in reversed(a['alternatives'])]}).encode()]) for t, a in given])
    ms = []
    for t in texts['planner']:
        start = time.perf_counter()
        ask(program, [(SOLVE, [t])])
        ms.append((time.perf_counter() - start) * 1000)
    step = (spec['latticeMm'],) * 2 if narrow else (7000 // (places - 1), 5000 // (places - 1))
    out = {'rooms': len(rooms), 'questionsSha256': digest, 'withAnAnswer': 0, 'bestChoices': 0, 'kept': dict.fromkeys(kinds, 0), 'answered': dict.fromkeys(kinds, 0), 'broken': 0, 'denied': 0, 'proved': 0, 'missedRooms': [], 'regretM': [], 'confirmed': sum('order' in a for a in again), 'asked': len(again)}
    for i, w in enumerate(rooms):
        count, front = by_trying(w, step)
        out['withAnAnswer'] += count > 0
        out['bestChoices'] += len(front)
        for kind in kinds:
            a = answers[kind][i]
            assert a['status'] in ('alternatives', 'infeasible', 'exhausted'), a
            got = []
            for x in a['alternatives']:
                by = {m['object']: tuple(1000 * v for v in m['by']) for m in x['moves']}
                # The solver works in nanometres, so a place is let in by a thousandth of a millimetre.
                out['broken'] += not nearly(w, by)
                got.append(values(w, by))
            out['denied'] += a['status'] == 'infeasible' and count > 0
            out['answered'][kind] += bool(got) and count > 0
            out['kept'][kind] += sum(any(all(g <= f + 1e-6 for g, f in zip(v, best, strict=True)) for v in got) for best in front)
            if kind == 'planner':
                out['proved'] += a['status'] == 'infeasible'
                if count and not got:
                    out['missedRooms'].append({'room': i, 'permittedPlaces': count, 'open': a['open']})
                if count and got:
                    out['regretM'].append(max(0.0, min(map(sum, got)) - sum(front[0])))
    regret = out.pop('regretM')
    return {**out, 'regretM': {'p50': round(at(regret, 0.5), 6), 'p95': round(at(regret, 0.95), 6), 'max': round(max(regret), 6)}, 'msWithANewProcess': {'p50': round(at(ms, 0.5), 2), 'p95': round(at(ms, 0.95), 2)}}


def nearly(w, by):
    """`permitted` for places that are not whole millimetres: every rule may be missed by a thousandth of one."""
    e = 1e-3
    place = {**w['still'], **{m: shifted(b, *by.get(m, (0, 0))) for m, b in w['move'].items()}}
    for m, (x, z) in by.items():
        b, small = place[m], None
        small = (b[0] + e, b[1] + e, b[2] - e, b[3] - e)
        if math.hypot(x, z) > w['longest'] + e or min(b[0], b[1]) < -e or b[2] > w['room'][2] + e or b[3] > w['room'][3] + e or any(overlap(small, o) for n, o in place.items() if n != m):
            return False
    if any(math.sqrt(apart2(place[a], place[b])) < g - e for a, b, g in w['gaps']):
        return False
    return all(place[m][0] >= z[0] - e and place[m][1] >= z[1] - e and place[m][2] <= z[2] + e and place[m][3] <= z[3] + e for m, z in w['zones'].items())


# 3. Long lists


class Sum:
    """A sum of floats without any rounding, whatever the order (Shewchuk). Two of them can be added."""

    def __init__(self):
        self.parts = []

    def add(self, x):
        kept = []
        for y in self.parts:
            if abs(x) < abs(y):
                x, y = y, x
            high = x + y
            low = y - (high - x)
            if low:
                kept.append(low)
            x = high
        self.parts = [*kept, x]

    def join(self, other):
        for x in other.parts:
            self.add(x)

    def value(self):
        return math.fsum(self.parts)


def gelu(x):
    return x * 0.5 * (1 + math.erf(x / math.sqrt(2)))


class SetRanker:
    """The formula of `CompactRanker` in float64, with random numbers. It has learned nothing and says nothing about taste.

    `encode` and `score` look at one edit. Only `around`, the mean over all allowed edits, looks at the list."""

    def __init__(self, seed, width):
        r, n, c, s = random.Random(seed), width, len(CANDIDATE_FEATURES), len(SCENE_FEATURES)

        def layer(rows, columns):
            bound = 1 / math.sqrt(columns)
            return [[r.uniform(-bound, bound) for _ in range(columns)] for _ in range(rows)], [r.uniform(-bound, bound) for _ in range(rows)]

        self.width = n
        self.scene, self.one, self.two, self.three, self.last = layer(n, s), layer(n, c), layer(n, n), layer(n, 3 * n), layer(1, n)

    @staticmethod
    def linear(layer, x):
        return [math.sumprod(row, x) + b for row, b in zip(*layer, strict=True)]

    def encode(self, features):
        return list(map(gelu, self.linear(self.two, list(map(gelu, self.linear(self.one, features))))))

    def room(self, features):
        return list(map(gelu, self.linear(self.scene, features)))

    def score(self, each, around, room):
        x = [*each, *around, *room]
        mean = math.fsum(x) / len(x)
        spread = math.sqrt(math.fsum((v - mean) ** 2 for v in x) / len(x) + 1e-5)
        return self.linear(self.last, list(map(gelu, self.linear(self.three, [(v - mean) / spread for v in x]))))[0]


def frozen_list(task, epoch, ids, features, allowed):
    """One value for everything that a score depends on, in an order of its own."""
    rows = sorted([i, list(map(repr, f)), a] for i, f, a in zip(ids, features, allowed, strict=True))
    return sha256_hex(canonical([task.scene.digest(), epoch, rows]))


def one_pass(ranker, room, features, allowed):
    each = [ranker.encode(f) if a else None for f, a in zip(features, allowed, strict=True)]
    rows = [e for e in each if e is not None]
    around = [math.fsum(column) / len(rows) for column in zip(*rows, strict=True)]
    return [None if e is None else ranker.score(e, around, ranker.room(room)) for e in each]


def two_passes(ranker, room, chunks, look):
    """`chunks()` gives the list again in pieces, and `look()` the digest of the list as it is now. Nothing is kept
    between the passes but one sum for each column."""
    before, total, count = look(), [Sum() for _ in range(ranker.width)], 0
    for ids, features, allowed in chunks():
        part = [Sum() for _ in range(ranker.width)]
        for f, a in zip(features, allowed, strict=True):
            if a:
                count += 1
                for column, v in zip(part, ranker.encode(f), strict=True):
                    column.add(v)
        for whole, column in zip(total, part, strict=True):
            whole.join(column)
    if not count:
        return {}
    around, about, out = [c.value() / count for c in total], ranker.room(room), {}
    for ids, features, allowed in chunks():
        for i, f, a in zip(ids, features, allowed, strict=True):
            if a:
                out[i] = ranker.score(ranker.encode(f), around, about)
    if look() != before:
        raise Refusal('STALE_REVISION', 'the list, the scene or the rights changed between the passes')
    return out


def pieces(rows, size):
    return [tuple(zip(*rows[i : i + size], strict=True)) for i in range(0, len(rows), size)]


def ordered(scores):
    """Best first. Equal scores go by id, so the order of arrival decides nothing."""
    return sorted(scores, key=lambda i: (-scores[i], i))


def long_list(task, size, r):
    """Edits that move one object of a made-up room: some are allowed, some are not. No id twice."""
    who = [o for o in task.scene.objects if not o.locked and KINDS[o.kind][0]]
    w, d = task.scene.bounds[0] / 2, task.scene.bounds[1] / 2
    found = {}
    while len(found) < size:
        o = r.choice(who)
        c = make([Op('move', o.id, (round(r.uniform(-w, w), 2), o.position[1], round(r.uniform(-d, d), 2)))])
        found[c.id] = c
    return list(found.values())


def lists():
    spec, out = MANIFEST['lists'], []
    samples, _, manifest = frozen()
    # A room of the training part, so that no list here says anything about a held-out task.
    train = {e['id'] for e in manifest['entries'] if e['split'] == 'train'}
    task = next(s.task for s in samples if s.id in train and len(s.task.objectives) == 2 and [c.kind for c in s.task.constraints] == ['min-clearance'] and sum(not o.locked and KINDS[o.kind][0] for o in s.task.scene.objects) == 3)
    top, r = spec['top'], random.Random(MANIFEST['seed'])
    for size in spec['sizes']:
        while True:
            edits = long_list(task, size, r)
            full = replace(task, candidates=tuple(edits))
            passed = {c.id for c in gate(full).passed}
            if passed:
                break
        ids, features = [c.id for c in edits], [candidate_features(task, c) for c in edits]
        rows = [(i, f, i in passed) for i, f in zip(ids, features, strict=True)]
        about, plain = scene_features(task), dict(zip(ids, wishes(task, edits), strict=True))
        try:
            plan(full, revision_of(full), wishes, WISHES)
            v1 = 'answers'
        except Refusal as refusal:
            v1 = refusal.code
        assert (v1 == 'answers') == (size <= MAX_CANDIDATES), (size, v1)
        row = {'size': size, 'allowed': len(passed), 'v1': v1, 'differentScores': 0, 'chunkWinners': {'kept': 0, 'first': 0, 'regret': []}, 'shortlist': {'kept': 0, 'first': 0, 'regret': []}, 'of': 0}
        ms, once, peak = [], [], 0
        for seed in range(spec['seeds']):
            ranker, epoch = SetRanker(seed, spec['width']), 1
            start = time.perf_counter()
            direct = dict(zip(ids, one_pass(ranker, about, features, [a for *_, a in rows]), strict=True))
            once.append((time.perf_counter() - start) * 1000)
            direct = {i: s for i, s in direct.items() if s is not None}
            look = lambda: frozen_list(task, epoch, *zip(*rows, strict=True))  # noqa: E731, B023
            start = time.perf_counter()
            twice = two_passes(ranker, about, lambda: pieces(rows, spec['chunk']), look)  # noqa: B023
            ms.append((time.perf_counter() - start) * 1000)
            # Another order and other pieces.
            mixed = random.Random(seed).sample(rows, len(rows))
            other = two_passes(ranker, about, lambda: pieces(mixed, 7), look)  # noqa: B023
            row['differentScores'] += sum(direct[i] != twice[i] or direct[i] != other[i] for i in direct) + (set(direct) != set(twice) or ordered(direct) != ordered(other))
            want = ordered(direct)[:top]
            row['of'] += len(want)
            # Each piece is ranked on its own, and the winners of all pieces are compared by those scores.
            alone = {}
            for piece in pieces(rows, spec['chunk']):
                if any(piece[2]):
                    alone.update({i: s for i, s in zip(piece[0], one_pass(ranker, about, piece[1], piece[2]), strict=True) if s is not None})
            # The best by the wishes, and the ranker sees only those.
            short = sorted(passed, key=lambda i: (-plain[i], i))[: spec['shortlist']]
            cut = [x for x in rows if x[0] in set(short)]
            few = dict(zip([x[0] for x in cut], one_pass(ranker, about, [x[1] for x in cut], [True] * len(cut)), strict=True))
            for name, scores in (('chunkWinners', alone), ('shortlist', few)):
                got = ordered(scores)[:top]
                row[name]['kept'] += len(set(got) & set(want))
                row[name]['first'] += got[0] == want[0]
                row[name]['regret'].append(direct[want[0]] - direct[got[0]])
        tracemalloc.start()
        try:
            measured = two_passes(ranker, about, lambda: pieces(rows, spec['chunk']), look)  # noqa: B023
            peak = tracemalloc.get_traced_memory()[1]
            live_allocations = len(tracemalloc.take_snapshot().traces)
            assert ordered(measured) == ordered(twice)
        finally:
            tracemalloc.stop()
        for name in ('chunkWinners', 'shortlist'):
            row[name]['regret'] = {'p50': round(at(row[name]['regret'], 0.5), 6), 'max': round(max(row[name]['regret']), 6)}
        row.update(onePassMs={'p50': round(at(once, 0.5), 2), 'p95': round(at(once, 0.95), 2)}, twoPassesMs={'p50': round(at(ms, 0.5), 2), 'p95': round(at(ms, 0.95), 2)}, twoPassesPeakBytes=peak, twoPassesLiveAllocations=live_allocations, listBytes=len(canonical([c.to_json() for c in edits]).encode()))
        out.append(row)
    return out, edge_cases(task)


def edge_cases(task):
    """What has to be the same, and what has to be refused."""
    ranker, r = SetRanker(341, 8), random.Random(7)
    edits = long_list(task, 130, r)
    passed = {c.id for c in gate(replace(task, candidates=tuple(edits))).passed}
    rows, about = [(c.id, candidate_features(task, c), c.id in passed) for c in edits], scene_features(task)
    now = {'rows': rows, 'epoch': 1, 'task': task}
    look = lambda: frozen_list(now['task'], now['epoch'], *zip(*now['rows'], strict=True))  # noqa: E731
    want = two_passes(ranker, about, lambda: pieces(rows, 64), look)
    # Places that are not allowed may hold anything: they are never read.
    padded = [x for row in rows for x in (row, (f'pad-{row[0]}', (math.nan,) * len(row[1]), False))]
    assert two_passes(ranker, about, lambda: pieces(padded, 64), look) == want
    # The same numbers get the same score, and the id decides.
    first = next(x for x in rows if x[2])
    twin = [*rows, ('cand-0000000000000000', first[1], True)]
    both = two_passes(ranker, about, lambda: pieces(twin, 64), look)
    assert both['cand-0000000000000000'] == both[first[0]]
    assert ordered(both) == ordered(dict(sorted(both.items(), reverse=True)))
    assert not two_passes(ranker, about, lambda: pieces([(i, f, False) for i, f, _ in rows], 64), look)
    refused = []

    def between(change):
        seen = []

        def chunks():
            seen.append(1)
            if len(seen) == 2:
                change()
            return pieces(now['rows'], 64)

        now.update(rows=rows, epoch=1, task=task)
        try:
            two_passes(ranker, about, chunks, look)
        except Refusal as refusal:
            refused.append(refusal.code)

    between(lambda: now.update(epoch=2))
    between(lambda: now.update(task=replace(task, scene=replace(task.scene, revision=task.scene.revision + 1))))
    # Somebody locks the object of an edit that was allowed.
    between(lambda: now.update(rows=[(i, f, a and i != first[0]) for i, f, a in rows]))
    between(lambda: now.update(rows=rows[1:]))
    assert refused == ['STALE_REVISION'] * 4, refused
    # v1 takes 64 and refuses 65, also when it reads a sample.
    sample = next(s for s in frozen()[0] if s.task.scene.id == task.scene.id)
    for size, ok in ((64, True), (65, False)):
        try:
            read_sample(json.loads(canonical(replace(sample, task=replace(sample.task, candidates=tuple(edits[:size]))).to_json())))
            assert ok
        except Refusal as refusal:
            assert not ok and refusal.code == 'SAMPLE_REFUSED'
    return {'invalidPlacesAreNeverRead': True, 'tiesGoById': True, 'refusedBetweenThePasses': refused, 'v1': 'takes 64 and refuses 65'}


def with_torch():
    """The real model with random numbers: the whole list at once, two passes, and pieces, in float32 as it runs."""
    import torch
    from scenographist_ml.ranker.batch import Batch, inputs
    from scenographist_ml.ranker.model import build

    torch.set_num_threads(1)
    spec, out = MANIFEST['lists'], []
    c, s = len(CANDIDATE_FEATURES), len(SCENE_FEATURES)
    for size in spec['sizes']:
        far, whole, twice, kept, first = 0.0, [], [], 0, 0
        for seed in range(spec['seeds']):
            model, g = build('compact-set/1', seed).eval(), torch.Generator().manual_seed(seed)
            batch = Batch(torch.randn((1, s), generator=g), torch.randn((1, size, c), generator=g), torch.rand((1, size), generator=g) < 0.7, torch.zeros((1, size), dtype=torch.int64))
            batch.mask[0, 0] = True
            with torch.inference_mode():
                for _ in range(spec['timingRepeats']):
                    start = time.perf_counter()
                    direct = model(batch)[0]
                    whole.append((time.perf_counter() - start) * 1000)
                    start = time.perf_counter()
                    allowed = batch.mask[0]
                    cut = [slice(i, i + spec['chunk']) for i in range(0, size, spec['chunk'])]
                    x, room = model._scaled('candidate', batch.candidates[0]), model.scene(model._scaled('scene', batch.scene))
                    total = sum((model.candidate(x[i][allowed[i]]).to(torch.float64).sum(0) for i in cut), torch.zeros(spec['width'], dtype=torch.float64))
                    around = (total / allowed.sum()).to(torch.float32)[None]
                    parts = []
                    for i in cut:
                        each = model.candidate(x[i])
                        parts.append(model.head(torch.cat([each, around.expand_as(each), room.expand_as(each)], -1)).squeeze(-1))
                    two = torch.cat(parts).masked_fill(~allowed, -torch.inf)
                    twice.append((time.perf_counter() - start) * 1000)
                alone = torch.cat([model(replace(batch, candidates=batch.candidates[:, i], mask=batch.mask[:, i], grades=batch.grades[:, i]))[0] for i in cut if bool(allowed[i].any())])
            far = max(far, float((two[allowed] - direct[allowed]).abs().max()))
            k = min(spec['top'], int(allowed.sum()))
            want = set(direct.topk(k).indices.tolist())
            kept += len(want & set(two.topk(k).indices.tolist())) / k
            if len(alone) == size:
                first += len(want & set(alone.topk(k).indices.tolist())) / k
        out.append({'size': size, 'largestDifference': far, 'topKeptByTwoPasses': kept / spec['seeds'], 'topKeptByChunkWinners': first / spec['seeds'], 'wholeMs': {'p50': round(at(whole, 0.5), 3), 'p95': round(at(whole, 0.95), 3)}, 'twoPassesMs': {'p50': round(at(twice, 0.5), 3), 'p95': round(at(twice, 0.95), 3)}})
    samples = frozen()[0]
    try:
        inputs([replace(samples[0].task, candidates=samples[0].task.candidates[:1] * 65)])
        raise AssertionError('65 edits were taken')
    except Refusal as refusal:
        assert refusal.code == 'BATCH_REFUSED'
    return {'torch': torch.__version__, 'lists': out, 'over64': 'BATCH_REFUSED'}


def main():
    parser = argparse.ArgumentParser(description=__doc__.partition('\n')[0])
    parser.add_argument('--offline', action='store_true', help='there is nothing else: it never uses a network')
    parser.add_argument('--program', default=str(HERE.parent / 'native/target/release/sceno-native'))
    parser.add_argument('--receipt', type=pathlib.Path)
    parser.add_argument('--torch', action='store_true')
    parser.add_argument('--parts', default='cases,rooms,lists', help='only some of the parts, so that they can run side by side')
    parser.add_argument('--write-cases', action='store_true')
    a = parser.parse_args()
    if a.write_cases:
        CASES.write_text(json.dumps(write_cases(), indent=1) + '\n')
        return
    limits = {k: v['value'] for k, v in MANIFEST['limits'].items()}
    parts = set(a.parts.split(','))
    assert parts and parts <= {'cases', 'rooms', 'lists'}, a.parts
    assert not a.receipt or len(parts) == 3, 'a receipt has all parts'
    ten = reported(a.program) if 'cases' in parts else 'not run'
    rooms = {k: compare(k, a.program) for k in MANIFEST['rooms']} if 'rooms' in parts else {}
    long, edges = lists() if 'lists' in parts else ([], 'not run')
    held = {}
    if rooms:
        aligned = rooms['aligned']
        held |= {
            'brokenLayouts': sum(r['broken'] for r in rooms.values()) <= limits['brokenLayouts'],
            'deniedPlaces': sum(r['denied'] for r in rooms.values()) <= limits['deniedPlaces'],
            'alignedRecallFullBudget': aligned['kept']['wholeGrid'] / aligned['bestChoices'] >= limits['alignedRecallFullBudget'],
        }
    if long:
        held['twoPassDifferentScores'] = sum(x['differentScores'] for x in long) <= limits['twoPassDifferentScores']
    said = {
        'schema': 'sceno.model.layout-coverage-receipt/v1', 'manifestSha256': hashlib.sha256((FOLDER / 'manifest.v1.json').read_bytes()).hexdigest(), 'programSha256': hashlib.sha256(pathlib.Path(a.program).read_bytes()).hexdigest(),
        'python': platform.python_version(), 'machine': platform.machine(), 'reported': ten, 'rooms': rooms, 'lists': long, 'edges': edges, 'limitsHeld': held, 'withTorch': with_torch() if a.torch else 'not run',
    }  # fmt: skip
    print(json.dumps(said, indent=1))
    if a.receipt:
        a.receipt.write_text(json.dumps(said, indent=1) + '\n')
    sys.exit(not all(held.values()))


if __name__ == '__main__':
    main()
