"""Does the layout solver find what there is, and does it say "proved" only where that is true? (#341)

1. The ten tasks with an answer for which the planner gave none, judged with whole fractions.
2. New small scenes. For one box the reference is complete, for two it tries every place of a coarse grid. Both work
   in whole numbers and share no code with the solver.
3. What each stage loses: the search, the list that is kept, and the 64 that a ranker may see.
4. Lists of 1 to 4,096 candidates with `wide_scorer.py`, against the whole list and against the wrong way.

Run: python3 scripts/layout-coverage.py --offline [--program native/target/release/sceno-native] [--json out.json]
     [--with-torch]     compare the scorer with the model itself, with the packages of ml/uv.lock
It opens no connection. `--offline` says so and is needed, so that nobody takes it for a check of a live scene.
"""
import argparse, copy, hashlib, itertools, json, math, pathlib, random, statistics, sys, time, tracemalloc
from fractions import Fraction as F

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from native_planner import SOLVE, ask  # noqa: E402
from wide_scorer import Item, Refused, Weights, rank, whole, winners_of_parts  # noqa: E402

FOLDER = HERE.parent / 'contracts/native-compute/fixtures/layout-coverage'
#: What an answer can say. Only the first two say something about the scene.
OUTCOMES = ('proved-feasible', 'proved-infeasible', 'search-exhausted', 'unsupported', 'missing-information')
KNOWN = {'alternatives', 'infeasible', 'exhausted', 'cannot-measure', 'stale'}


def outcome(answer, not_sent=()):
    """`open` came with a later build of the same contract. An answer without it does not say why a search ended, and
    none of its values is a proof. A rule that was not sent leaves a yes open; a proof about the others stays one."""
    if 'refused' in answer:
        return 'unsupported'
    status, why = answer['status'], answer.get('open')
    if status not in KNOWN or (why is not None) and (status != 'exhausted' or why not in ('unmeasured', 'grid-tried', 'budget')):
        raise ValueError(f'an answer that this does not know: {status}, {why}')
    if status == 'infeasible':
        assert answer['conflicts'], 'a proof has to name what decides it'
        return 'proved-infeasible'
    if status in ('cannot-measure', 'stale') or why == 'unmeasured':
        return 'missing-information'
    if not_sent:
        return 'unsupported'
    return 'proved-feasible' if status == 'alternatives' else 'search-exhausted'


# 1. The ten cases -------------------------------------------------------------------------------------------------

def box(o, at=None):
    assert not any(o['rotation']), 'these boxes are not turned'
    (x, y, z), (w, d, h) = at or o['position'], o['size']
    return [(x - F(w) / 2, x + F(w) / 2), (y - F(h) / 2, y + F(h) / 2), (z - F(d) / 2, z + F(d) / 2)]


def eye(o):
    x, y, z = o['position']
    return (x, y + F(o['size'][2]) / 2 - F(1, 10), z) if o['kind'] == 'figure' else (x, y, z)


def crossed(a, b, sides):
    """Whether the straight line from a to b passes through a box, and not only along it."""
    enter, leave = F(0), F(1)
    for p, q, (low, high) in zip(a, b, sides):
        if p == q:
            if not low < p < high:
                return False
            continue
        near, far = sorted(((low - p) / (q - p), (high - p) / (q - p)))
        enter, leave = max(enter, near), min(leave, far)
    return leave > enter


def broken(case, moves):
    """The rules that a layout breaks, for the kinds that the ten cases have."""
    objects = {o['id']: {**o, 'position': moves.get(o['id'], o['position'])} for o in case['objects']}
    sides, (w, d, h), out = {i: box(o) for i, o in objects.items()}, case['room'], []
    limits = [(-F(w) / 2, F(w) / 2), (F(0), F(h)), (-F(d) / 2, F(d) / 2)]
    out += [f'outside {i}' for i, s in sides.items() if any(a < lo or b > hi for (a, b), (lo, hi) in zip(s, limits))]
    solid = [i for i, o in objects.items() if o['kind'] != 'figure']
    out += [f'overlap {a} {b}' for a, b in itertools.combinations(solid, 2) if all(min(p[1], q[1]) > max(p[0], q[0]) for p, q in zip(sides[a], sides[b]))]
    for r in case['rules']:
        a, b = (objects[i] for i in r['objects'][:2])
        if r['kind'] == 'route-order':
            line = [objects[i]['position'][0] for i in r['objects']]
            ok = all(p < q for p, q in itertools.pairwise(line))
        elif r['kind'] == 'min-clearance':
            gap = [max(F(0), sides[a['id']][k][0] - sides[b['id']][k][1], sides[b['id']][k][0] - sides[a['id']][k][1]) for k in (0, 2)]
            ok = sum(g * g for g in gap) >= F(r['metres']) ** 2
        elif r['kind'] == 'hidden':
            ok = any(crossed(eye(a), eye(b), sides[i]) for i in solid if i not in r['objects'])
        else:
            raise ValueError(r['kind'])
        if not ok:
            out.append(r['kind'])
    return out


def cannot(case, reach):
    """Why no layout is allowed if nothing moves farther than `reach`, or None. Each reason needs one rule only, and
    gives everything else away: the other rules, the walls, and that things may not stand in each other."""
    by, free = {o['id']: o for o in case['objects']}, case['allowed']['objects']
    for r in case['rules']:
        if r['kind'] == 'route-order':
            for a, b in itertools.pairwise(r['objects']):
                far = by[b]['position'][0] + (reach if b in free else 0)
                near = by[a]['position'][0] - (reach if a in free else 0)
                if far <= near:
                    return f'{b} gets to x = {float(far)} at most and has to be right of {a}, which is at {float(near)} or more'
        if r['kind'] == 'hidden' and not set(r['objects']) & set(free):
            a, b = (eye(by[i]) for i in r['objects'])
            wide = {i: [(lo - (reach if i in free and k != 1 else 0), hi + (reach if i in free and k != 1 else 0)) for k, (lo, hi) in enumerate(box(o))] for i, o in by.items() if o['kind'] != 'figure'}
            if not any(crossed(a, b, s) for s in wide.values()):
                return f'nothing that may move gets into the line from {r["objects"][0]} to {r["objects"][1]}'
    return None


def least_reach(case):
    """Between which two reaches the proof ends, to a millimetre."""
    low, high = 0, 100_000
    while high - low > 1:
        middle = (low + high) // 2
        low, high = (middle, high) if cannot(case, F(middle, 1000)) else (low, middle)
    return F(low, 1000)


def ten(program):
    exact = lambda name: json.loads((FOLDER / name).read_text(), parse_float=F)
    cases, log = exact('cases.v1.json')['cases'], exact('corrections.v1.json')
    assert log['cases'] == hashlib.sha256((FOLDER / 'cases.v1.json').read_bytes()).hexdigest(), 'the log is about other cases'
    plain = {c['id']: c['question'] for c in json.loads((FOLDER / 'cases.v1.json').read_text())['cases']}
    asked = []
    for c in cases:
        farther = copy.deepcopy(plain[c['id']])
        for f in farther['freedoms']:
            f['maxMoveM'] = 7
        asked += [plain[c['id']], farther]
    answers, rows = ask(program, [(SOLVE, [json.dumps(q).encode()]) for q in asked]), []
    entries = {e['case']: e for e in log['entries']}
    assert sorted(entries) == sorted(c['id'] for c in cases)
    for c, now, then in zip(cases, answers[::2], answers[1::2]):
        e, allowed = entries[c['id']], F(c['allowed']['metres'])
        assert not c['written'] == [] and c['label'] == e['originalLabel'], 'an original label is never changed'
        why, least = cannot(c, allowed), least_reach(c)
        assert why and least >= allowed, (c['id'], why)
        by = {o['id']: o['position'] for o in c['objects']}
        ways = []
        for w in c['written']:
            assert not broken(c, w['moves']), (c['id'], w, broken(c, w['moves']))
            ways.append(max(sum((F(p) - F(q)) ** 2 for p, q in zip(at, by[i])) for i, at in w['moves'].items()))
        # A witness from elsewhere, and it goes farther than is allowed here.
        assert all(w > allowed ** 2 for w in ways)
        rows.append({'case': c['id'], 'solver': outcome(now, c['notSent']), 'proof': why, 'reachNeededMetres': float(least), 'shortestWrittenMetres': round(math.sqrt(min(ways)), 3), 'withSevenMetres': outcome(then, c['notSent'])})
        assert (rows[-1]['solver'], rows[-1]['reachNeededMetres']) == (e['solver'], float(e['reachNeededMetres'])), (rows[-1], e)
        assert then['status'] == 'alternatives'
    return rows


# 2. New scenes ------------------------------------------------------------------------------------------------------

UNIT = 4  # quarters of a metre


def corners(b):
    return [[x / UNIT for x in p] for p in ((b[0], b[1]), (b[2], b[1]), (b[2], b[3]), (b[0], b[3]))]


def shifted(b, by):
    return (b[0] + by[0], b[1] + by[1], b[2] + by[0], b[3] + by[1])


def meets(a, b):
    return all(a[k] < b[k + 2] and b[k] < a[k + 2] for k in (0, 1))


def gap2(a, b):
    return sum(max(0, a[k] - b[k + 2], b[k] - a[k + 2]) ** 2 for k in (0, 1))


def inside(a, b):
    return a[0] >= b[0] and a[1] >= b[1] and a[2] <= b[2] and a[3] <= b[3]


def drawn(rng, room, movers):
    def rect(least, most):
        w, d = rng.randint(least, most), rng.randint(least, most)
        x, z = rng.randint(0, room[2] - w), rng.randint(0, room[3] - d)
        return x, z, x + w, z + d
    boxes = []
    while len(boxes) < movers:
        b = rect(2, 6)
        if not any(meets(b, o) for o in boxes):
            boxes.append(b)
    others = [o for o in (rect(2, 14) for _ in range(rng.randint(0, 6))) if not any(meets(o, b) for b in boxes)]
    return {'room': room, 'movers': boxes, 'others': others, 'zone': rect(4, 20), 'reach': rng.randint(2, 40), 'apart': rng.randint(1, 12) if movers > 1 else None}


def layout_question(s, goals=(), grid=15, budget=2000, keep=64):
    names = [f'box-{i}' for i in range(len(s['movers']))]
    solid = lambda name, b, locked: {'id': name, 'role': 'object', 'outline': corners(b), 'base': 0, 'top': 1, 'opaque': True, 'locked': locked}
    return {
        'scene': {'schema': 'sceno.model.route-scene/v1', 'id': 'small', 'revision': 1, 'units': 'm', 'scaleSource': 'authored', 'rooms': [{'id': 'room', 'outline': corners(s['room'])}], 'portals': [], 'routes': [],
                  'solids': [solid(n, b, False) for n, b in zip(names, s['movers'])] + [solid(f'other-{i}', b, True) for i, b in enumerate(s['others'])]},
        'revision': 1, 'freedoms': [{'object': n, 'zone': corners(s['room']), 'maxMoveM': s['reach'] / UNIT} for n in names],
        'limits': [{'id': 'in', 'kind': 'zone', 'object': names[0], 'zone': corners(s['zone'])}] + ([{'id': 'apart', 'kind': 'separation', 'objects': names, 'minM': s['apart'] / UNIT}] if s['apart'] else []),
        'goals': [{'id': 'still', 'kind': 'movement', 'weight': 1, 'scale': 1}, *goals], 'outputs': {}, 'seed': 1, 'budget': budget, 'grid': grid, 'keep': keep,
    }


def fits(s, at):
    """All rules, in whole numbers. What did not move may stand where it stands."""
    boxes = [shifted(b, by) for b, by in zip(s['movers'], at)]
    if not inside(boxes[0], s['zone']) or any(x * x + z * z > s['reach'] ** 2 for x, z in at):
        return False
    if s['apart'] and gap2(*boxes) < s['apart'] ** 2:
        return False
    return all(not any(at[i]) or (inside(b, s['room']) and not any(meets(b, o) for o in [*s['others'], *boxes[:i], *boxes[i + 1:]])) for i, b in enumerate(boxes))


def nearest(s):
    """Complete for one box: the nearest permitted place is the start, the foot of a square on a side, or a corner."""
    b = s['movers'][0]
    lists = [{0, *(z[k] - b[k] for z in (s['zone'], s['room'])), *(z[k + 2] - b[k + 2] for z in (s['zone'], s['room'])), *(o[k] - b[k + 2] for o in s['others']), *(o[k + 2] - b[k] for o in s['others'])} for k in (0, 1)]
    ways = [x * x + z * z for x in lists[0] for z in lists[1] if fits(s, [(x, z)])]
    return min(ways, default=None)


def somewhere(s):
    """For two boxes: a permitted pair of places on half metres. To find none says nothing."""
    places = [[(x - b[0], z - b[1]) for x in range(0, s['room'][2] - b[2] + b[0] + 1, 2) for z in range(0, s['room'][3] - b[3] + b[1] + 1, 2)] + [(0, 0)] for b in s['movers']]
    first = [a for a in places[0] if inside(shifted(s['movers'][0], a), s['zone']) and a[0] ** 2 + a[1] ** 2 <= s['reach'] ** 2]
    return next((at for at in itertools.product(first, places[1]) if fits(s, at)), None)


def kept_in_fractions(s, answer):
    """Each layout that the solver gives, checked with its own numbers. Its places are rounded to a nanometre."""
    slack = F(4, 10 ** 9)
    for a in answer['alternatives']:
        by = {m['object']: [F(v) * UNIT for v in m['by']] for m in a['moves']}
        at = [by.get(f'box-{i}', [F(0), F(0)]) for i in range(len(s['movers']))]
        boxes = [shifted(b, m) for b, m in zip(s['movers'], at)]
        z, r = s['zone'], s['room']
        assert all(boxes[0][k] >= z[k] - slack * UNIT and boxes[0][k + 2] <= z[k + 2] + slack * UNIT for k in (0, 1)), a
        assert all(m[0] ** 2 + m[1] ** 2 <= (s['reach'] + slack * UNIT) ** 2 for m in at), a
        for i, (b, m) in enumerate(zip(boxes, at)):
            if any(m):
                assert all(b[k] >= r[k] - slack * UNIT and b[k + 2] <= r[k + 2] + slack * UNIT for k in (0, 1)), a
                for o in [*s['others'], *boxes[:i], *boxes[i + 1:]]:
                    assert not all(min(b[k + 2], o[k + 2]) - max(b[k], o[k]) > slack * UNIT for k in (0, 1)), a
        if s['apart']:
            assert gap2(*boxes) >= (s['apart'] - slack * UNIT) ** 2, a


def small(program, many=600, pairs=150):
    rng, out = random.Random(20261228), {}
    for name, movers, room, n in (('one box', 1, (0, 0, 44, 36), many), ('two boxes', 2, (0, 0, 24, 20), pairs)):
        scenes = [drawn(rng, room, movers) for _ in range(n)]
        times, answers = [], []
        for part in range(0, n, 50):
            start = time.perf_counter()
            answers += ask(program, [(SOLVE, [json.dumps(layout_question(s)).encode()]) for s in scenes[part:part + 50]])
            times.append((time.perf_counter() - start) * 1000 / 50)
        c = {'scenes': n, 'withALayout': 0, 'found': 0, 'withoutOne': 0, 'proved': 0, 'notDecidedByTheReference': 0, 'wrong': 0}
        farther, missed = [], []
        for s, a in zip(scenes, answers):
            said = outcome(a)
            kept_in_fractions(s, a)
            there = nearest(s) if movers == 1 else somewhere(s)
            if there is not None:
                c['withALayout'] += 1
                c['found'] += said == 'proved-feasible'
                c['wrong'] += said == 'proved-infeasible'
                if said != 'proved-feasible':
                    assert a.get('open') == 'budget', ('a miss that does not say that the tries ran out', s)
                    missed.append(s)
                if movers == 1 and a['alternatives']:
                    farther.append(a['alternatives'][0]['loss'] - math.sqrt(there) / UNIT)
                    assert farther[-1] > -1e-8, 'nearer than the nearest'
            elif movers == 1:
                c['withoutOne'] += 1
                c['proved'] += said == 'proved-infeasible'
                c['wrong'] += said == 'proved-feasible'
            else:
                c['notDecidedByTheReference'] += 1
        farther.sort()
        c['msPerQuestion'] = round(statistics.median(times), 2)
        if farther:
            c['fartherThanNeededMetres'] = {'p50': round(farther[len(farther) // 2], 3), 'p95': round(farther[int(len(farther) * 0.95)], 3), 'most': round(farther[-1], 3), 'over25cm': sum(x > 0.25 for x in farther)}
        # A miss is no error if the answer says that its tries ran out. With ten times as many it has to find them.
        again = ask(program, [(SOLVE, [json.dumps(layout_question(s, budget=20_000)).encode()]) for s in missed]) if missed else []
        c['foundWithTenTimesTheTries'] = c['found'] + sum(outcome(a) == 'proved-feasible' for a in again)
        assert c['wrong'] == 0 and c['foundWithTenTimesTheTries'] == c['withALayout'] and (movers > 1 or not missed), c
        out[name] = c
    return out


# 3. What each stage loses -------------------------------------------------------------------------------------------

def stages(program, many=30):
    """Two wishes that pull apart: move little, and be at a point. On half metres every place is tried, and those that
    no other one beats in both wishes are the front. A front place is covered if the list has one that is no more than
    `NEAR` worse in either."""
    near, rng, rows = 0.1, random.Random(5), []
    scenes = []
    while len(scenes) < many:
        s = {**drawn(rng, (0, 0, 40, 32), 1), 'zone': (0, 0, 40, 32), 'reach': 200}
        target = (rng.randint(4, 36), rng.randint(4, 28))
        b = s['movers'][0]
        if abs(b[0] + b[2] - 2 * target[0]) + abs(b[1] + b[3] - 2 * target[1]) > 40:
            scenes.append((s, target))
    wish = lambda t: [{'id': 'there', 'kind': 'placement', 'object': 'box-0', 'at': [t[0] / UNIT, t[1] / UNIT], 'weight': 1, 'scale': 1}]
    answers = ask(program, [(SOLVE, [json.dumps(layout_question(s, wish(t), grid=41, budget=4000, keep=100_000)).encode()]) for s, t in scenes])
    for (s, t), a in zip(scenes, answers):
        b = s['movers'][0]
        def values(x, z):
            return math.hypot(x, z) / UNIT, math.hypot((b[0] + b[2]) / 2 + x - t[0], (b[1] + b[3]) / 2 + z - t[1]) / UNIT
        places = sorted(values(x, z) for x in range(-b[0], 40 - b[2] + 1, 2) for z in range(-b[1], 32 - b[3] + 1, 2) if fits(s, [(x, z)]))
        front, least = [], math.inf
        for still, there in places:
            if there < least - 1e-12:
                front.append((still, there))
                least = there
        given = [(v['values']['still'], v['values']['there']) for v in a['alternatives']]
        assert a['leftOut'] == 0
        covered = lambda some: sum(any(g[0] <= f[0] + near and g[1] <= f[1] + near for g in some) for f in front)
        # The same number of layouts, but spread evenly from the least movement to the most. It uses no reference.
        line = sorted(given)
        spread = lambda n: line if len(line) <= n else [line[round(i * (len(line) - 1) / (n - 1))] for i in range(n)]
        rows.append({'front': len(front), 'layouts': len(given), 'afterTheSearch': covered(given), 'after64': covered(given[:64]), 'after24': covered(given[:24]), 'after64Spread': covered(spread(64)), 'after24Spread': covered(spread(24))})
    total = {k: sum(r[k] for r in rows) for k in rows[0]}
    return {**total, 'scenes': many, 'mostLayouts': max(r['layouts'] for r in rows), 'nearMetres': near}


# 4. Long lists -------------------------------------------------------------------------------------------------------

SCENE, CANDIDATE, SIZES, TOP = 16, 28, (1, 16, 63, 64, 65, 128, 4096), 5


def drawn_list(rng, n):
    return [Item(f'cand-{rng.getrandbits(48):012x}', tuple(rng.uniform(-3, 3) for _ in range(CANDIDATE)), rng.random() > 0.1 or n == 1) for _ in range(n)]


def refused(code, f):
    try:
        f()
    except Refused as e:
        assert e.code == code, e
        return
    raise AssertionError(f'{code} was expected')


def long_lists():
    rng, rows = random.Random(64), []
    weights, scene = Weights.drawn(rng, SCENE, CANDIDATE), [rng.uniform(-2, 2) for _ in range(SCENE)]
    for n in SIZES:
        times, lists = [], [drawn_list(rng, n) for _ in range(20 if n < 1000 else 3)]
        same = capture = regret = 0
        for k, items in enumerate(lists):
            parts = lambda size, items=items: lambda: (items[i:i + size] for i in range(0, len(items), size))
            start = time.perf_counter()
            got, digest = rank(weights, scene, parts(64), TOP)
            times.append((time.perf_counter() - start) * 1000)
            want = whole(weights, scene, items)
            assert [i for _, i in got] == [i for _, i in want[:TOP]] and all(abs(a - b) <= 1e-12 for (a, _), (b, _) in zip(got, want))
            if n <= 128 and k < 5:
                # Parts of any size, and any order, give the very same numbers.
                assert all(rank(weights, scene, parts(size), TOP) == (got, digest) for size in (1, 7, n))
                mixed = rng.sample(items, n)
                assert rank(weights, scene, lambda: [mixed], TOP)[0] == got
            same += [i for _, i in winners_of_parts(weights, scene, items, 64, TOP)] == [i for _, i in got]
            # The first 64 in the order that they came, as a cut before the ranker would take them.
            cut, first = {i.id for i in items[:64]}, next((s for s, i in want if i in {x.id for x in items[:64]}), None)
            capture += sum(i in cut for _, i in got) / len(got)
            regret += want[0][0] - first if first is not None else 0
        tracemalloc.start()
        rank(weights, scene, parts(64), TOP)
        peak = tracemalloc.get_traced_memory()[1]
        tracemalloc.stop()
        times.sort()
        rows.append({'candidates': n, 'lists': len(lists), 'p50Ms': round(times[(len(times) - 1) // 2], 2), 'p95Ms': round(times[math.ceil(0.95 * len(times)) - 1], 2) if len(times) >= 20 else None, 'peakBytes': peak, 'bytesOfNumbers': 8 * CANDIDATE * n,
                     'winnersOfPartsAreRight': same, 'topOfTheFirst64': round(capture / len(lists), 3), 'regretOfTheFirst64': round(regret / len(lists), 4)})
    # What has to be refused, and what must not matter.
    items = drawn_list(rng, 65)
    good, _ = rank(weights, scene, lambda: [items], TOP)
    padded = [Item(i.id, i.features if i.allowed else (math.nan,) * 3, i.allowed) for i in items] + [Item('padding', (1e308,) * CANDIDATE, False)]
    assert rank(weights, scene, lambda: [padded], TOP)[0] == good, 'numbers of something forbidden count for nothing'
    twins = [Item(name, items[0].features, True) for name in ('b', 'c', 'a')]
    assert [i for _, i in rank(weights, scene, lambda: [twins], 3)[0]] == ['a', 'b', 'c']
    assert rank(weights, scene, lambda: [[Item('no', (), False)]], 1)[0] == [] and rank(weights, scene, lambda: [], 1)[0] == []
    refused('TWICE', lambda: rank(weights, scene, lambda: [[items[0], items[0]]], 1))
    refused('NOT_FINITE', lambda: rank(weights, scene, lambda: [[Item('x', (math.inf,) * CANDIDATE, True)]], 1))
    refused('STALE', lambda: rank(weights, scene, lambda: [items], TOP, lambda i: i != good[2][1]))
    refused('NOTHING_ASKED', lambda: rank(weights, scene, lambda: [items], 0))
    k = next(k for k, i in enumerate(items) if i.allowed)
    for other in (items[:-1], items[::-1], [*items[:k], Item(items[k].id, items[k].features, False), *items[k + 1:]], [*items[:k], Item(items[k].id, (9.0, *items[k].features[1:]), True), *items[k + 1:]]):
        passes = iter(([items], [other]))
        refused('LIST_CHANGED', lambda: rank(weights, scene, lambda: next(passes), TOP))
    return rows


def the_limit_stands():
    """Version 1 of the planner takes 64 and no more."""
    from scenographist_ml.data.schema import MAX_CANDIDATES
    from scenographist_ml.errors import Refusal
    from scenographist_ml.planner.layout import Search
    assert MAX_CANDIDATES == 64
    for keep in (1, 16, 63, 64):
        Search(keep=keep)
    for keep in (0, 65, 128, 4096):
        try:
            Search(keep=keep)
        except Refusal:
            continue
        raise AssertionError(f'{keep} layouts were taken')
    return MAX_CANDIDATES


def with_torch():
    """The model itself, in float64, with the same weights."""
    import torch
    from scenographist_ml.data.features import CANDIDATE_FEATURES, SCENE_FEATURES
    from scenographist_ml.ranker.batch import Batch
    from scenographist_ml.ranker.model import build
    assert (len(SCENE_FEATURES), len(CANDIDATE_FEATURES)) == (SCENE, CANDIDATE)
    rng, most = random.Random(7), 0.0
    for n in SIZES:
        w, scene, items = Weights.drawn(rng, SCENE, CANDIDATE), [rng.uniform(-2, 2) for _ in range(SCENE)], drawn_list(rng, n)
        model = build('compact-set/1', 1, torch.float64)
        model.load_state_dict({k: torch.tensor(v, dtype=torch.float64) for k, v in w.values.items()})
        mask = torch.tensor([[i.allowed for i in items]])
        batch = Batch(torch.tensor([scene], dtype=torch.float64), torch.tensor([[i.features for i in items]], dtype=torch.float64), mask, torch.zeros((1, n), dtype=torch.int64))
        with torch.inference_mode():
            theirs = dict(zip((i.id for i in items), model(batch)[0].tolist()))
        ours = rank(w, scene, lambda: [items], n)[0]
        assert [i for _, i in ours] == [i for i in sorted((i.id for i in items if i.allowed), key=lambda i: (-theirs[i], i))], n
        most = max([most, *(abs(s - theirs[i]) for s, i in ours)])
    assert most < 1e-12, most
    return most


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--offline', action='store_true', required=True)
    p.add_argument('--program', default=str(HERE.parent / 'native/target/release/sceno-native'))
    p.add_argument('--json', type=pathlib.Path)
    p.add_argument('--with-torch', action='store_true')
    a = p.parse_args()
    if not pathlib.Path(a.program).is_file():
        sys.exit(f'{a.program} is not there: cargo build --release --locked in native/')
    report = {'schema': 'sceno.model.layout-coverage/v1', 'programSha256': hashlib.sha256(pathlib.Path(a.program).read_bytes()).hexdigest()}
    for name, run in (('ten', lambda: ten(a.program)), ('small', lambda: small(a.program)), ('stages', lambda: stages(a.program)), ('lists', long_lists), ('plannerLimit', the_limit_stands), *([('mostDifferenceToTheModel', with_torch)] if a.with_torch else [])):
        start = time.perf_counter()
        report[name] = run()
        print(f'{name} ({time.perf_counter() - start:.1f} s)')
        for row in report[name] if isinstance(report[name], list) else [report[name]]:
            print('  ', json.dumps(row))
    if a.json:
        a.json.write_text(json.dumps(report, indent=1) + '\n')


if __name__ == '__main__':
    main()
