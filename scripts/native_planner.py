"""A small planner in Python on top of sceno-native, and an independent check of its answers.

It asks for layouts, puts them in an order of its own, and has that order confirmed: what this script does by a
rule, a model does by a score (#230). It shares no code with the solver. The check tries every place of the grid in
whole millimetres and ticks, so it has no rounding, and compares what is permitted and what is best.

Run: python3 scripts/native_planner.py native/target/release/sceno-native
"""
import hashlib, itertools, json, math, os, pathlib, subprocess, sys, uuid

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / 'ml' / 'src'))
from scenographist_ml.protocol import PROTOCOL, FrameReader, Tensor, describe, encode_frame  # noqa: E402

SOLVE, CONFIRM = 'layout.solve', 'layout.confirm'


def ask(program, requests, steps=0):
    """Each request is an operation and its texts, which go as the buffers text_1, text_2. docs/native/interface.md."""
    key, none, answers = os.urandom(32), {'schemaId': 'steps', 'schemaSha256': '0' * 64}, []
    with subprocess.Popen([program], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as p:
        p.stdin.write(key)
        p.stdin.flush()
        reader = FrameReader(p.stdout, key)
        assert reader.read().control['runtime']['name'] == 'sceno-native'
        for number, (what, texts) in enumerate(requests, 1):
            tensors = [Tensor(f'text_{i}', 'u8', (len(t),), t) for i, t in enumerate(texts, 1)]
            request = {
                'protocol': PROTOCOL, 'kind': 'request', 'requestId': str(uuid.uuid4()), 'cancellationId': str(uuid.uuid4()), 'caller': {'accountId': 'planner', 'projectId': None}, 'scene': None,
                'capability': {'name': what, 'version': 1}, 'profile': {'id': 'none', 'revision': '1', 'sha256': '0' * 64}, 'budget': {'maxWallMs': 120_000, 'maxMemoryBytes': 2**32, 'maxOutputBytes': 2**28},
                'input': {**none, 'text': json.dumps({'steps': steps}, separators=(',', ':'))}, 'output': none, 'buffers': describe(tensors),
            }
            p.stdin.writelines(encode_frame(request, tensors, key, number))
            p.stdin.flush()
            answer = reader.read()
            assert answer.control['requestId'] == request['requestId']
            error = answer.control['error']
            answers.append({'refused': error['code'], 'why': error['message']} if error else json.loads(bytes(answer.tensors[0].data)))
    return answers


def rect(x0, z0, x1, z1):
    return [[x / 1000 for x in p] for p in ((x0, z0), (x1, z0), (x1, z1), (x0, z1))]


def solid(name, box, locked=False):
    return {'id': name, 'role': 'object', 'outline': rect(*box), 'base': 0, 'top': 1, 'opaque': True, 'locked': locked}


ROOM, COLUMN = (0, 0, 10000, 8000), (4500, 3500, 5500, 4500)
SIZE = 1000


def furniture(names, grid, gaps, wishes, cues=(), shifts=(), windows=()):
    """Boxes of 1 m in a room of 10 x 8 m with a column. All numbers are whole millimetres or ticks."""
    start = {n: (1000 + 1500 * i, 1000) for i, n in enumerate(names)}
    return {
        'scene': {
            'schema': 'sceno.model.route-scene/v1', 'id': 'planner', 'revision': 1, 'units': 'm', 'scaleSource': 'authored',
            'rooms': [{'id': 'room', 'outline': rect(*ROOM)}], 'portals': [], 'routes': [],
            'solids': [solid('column', COLUMN, True)] + [solid(n, (x, z, x + SIZE, z + SIZE)) for n, (x, z) in start.items()],
            'cues': [{'id': n, 'startTick': s, 'ticks': t, 'tracks': tracks} for n, s, t, tracks in cues],
        },
        'revision': 1,
        'freedoms': [{'object': n, 'zone': rect(*ROOM), 'maxMoveM': 20} for n in names] + [{'cue': n, 'earliestTick': a, 'latestTick': b} for n, a, b in shifts],
        'limits': [{'id': f'{a}-{b}', 'kind': 'separation', 'objects': [a, b], 'minM': m / 1000} for a, b, m in gaps] + [{'id': f'{n}-window', 'kind': 'window', 'cue': n, 'fromTick': a, 'toTick': b} for n, a, b in windows],
        'goals': [{'id': f'{n}-wish', 'kind': 'placement', 'object': n, 'at': [x / 1000, z / 1000], 'weight': 1, 'scale': 1} for n, x, z in wishes]
        + ([{'id': 'still', 'kind': 'retiming', 'weight': 1, 'scale': 1}] if shifts else []),
        'outputs': {}, 'seed': 1, 'budget': 20000, 'grid': grid, 'keep': 50,
    }


def by_hand(names, grid, gaps, wishes, cues=(), shifts=(), windows=()):
    """How many layouts of the grid are permitted, and the least loss. The layout as it stands is not one of them."""
    step = [(ROOM[2] - SIZE) / (grid - 1), (ROOM[3] - SIZE) / (grid - 1)]
    assert all(s == int(s) for s in step), 'the grid has to be whole millimetres'
    places = [(int(step[0]) * i, int(step[1]) * j) for i in range(grid) for j in range(grid)]
    ticks = []
    for n, a, b in shifts:
        assert (b - a) % (grid - 1) == 0
        ticks.append([a + (b - a) // (grid - 1) * i for i in range(grid)])
    start = {n: (1000 + 1500 * i, 1000) for i, n in enumerate(names)}
    # The places of the grid, and to stay.
    lists = [sorted(set(places) | {start[n]}) for n in names]
    lists += [sorted(set(t) | {next(c[1] for c in cues if c[0] == s[0])}) for t, s in zip(ticks, shifts)]
    permitted, best = 0, math.inf
    stay = tuple(start[n] for n in names) + tuple(next(c[1] for c in cues if c[0] == s[0]) for s in shifts)
    for at in itertools.product(*lists):
        if at == stay:
            continue
        box = {'column': COLUMN, **{n: (*p, p[0] + SIZE, p[1] + SIZE) for n, p in zip(names, at)}}
        time = {c[0]: c[1] for c in cues}
        time.update({s[0]: t for s, t in zip(shifts, at[len(names):])})

        def gap2(a, b):
            a, b = box[a], box[b]
            return sum(max(0, a[k] - b[k + 2], b[k] - a[k + 2]) ** 2 for k in (0, 1))

        def overlap(a, b):
            a, b = box[a], box[b]
            return all(a[k] < b[k + 2] and b[k] < a[k + 2] for k in (0, 1))

        def clash(c, d):
            return bool(set(c[3]) & set(d[3])) and time[c[0]] < time[d[0]] + d[2] and time[d[0]] < time[c[0]] + c[2]

        moved = [n for n, p in zip(names, at) if p != start[n]]
        shifted = [s[0] for s, t in zip(shifts, at[len(names):]) if t != next(c[1] for c in cues if c[0] == s[0])]
        ok = all(not overlap(a, b) for a in moved for b in box if a != b) and all(gap2(a, b) >= m * m for a, b, m in gaps)
        ok = ok and not any(clash(c, d) for c in cues if c[0] in shifted for d in cues if c is not d)
        ok = ok and all(time[n] >= a and time[n] + next(c[2] for c in cues if c[0] == n) <= b for n, a, b in windows)
        if ok:
            permitted += 1
            loss = sum(math.dist((box[n][0] + 500, box[n][1] + 500), (x, z)) / 1000 for n, x, z in wishes)
            best = min(best, loss + sum(abs(time[s[0]] - next(c[1] for c in cues if c[0] == s[0])) for s in shifts))
    return permitted, best


CASES = [
    dict(names=['a'], grid=101, gaps=[('a', 'column', 1200)], wishes=[('a', 5000, 4000)]),
    dict(names=['a'], grid=51, gaps=[('a', 'column', 2500)], wishes=[('a', 6000, 4300)]),
    dict(names=['a', 'b'], grid=11, gaps=[('a', 'column', 1200), ('b', 'column', 1200), ('a', 'b', 1000)], wishes=[('a', 7100, 4600), ('b', 5300, 6900)]),
    dict(names=['a', 'b'], grid=11, gaps=[('a', 'b', 6000)], wishes=[('a', 5000, 2000), ('b', 5000, 6000)]),
    dict(names=['a'], grid=11, gaps=[('a', 'column', 600)], wishes=[('a', 5000, 6000)], cues=[('dawn', 0, 40, ['lamp']), ('noon', 20, 30, ['lamp']), ('dusk', 80, 40, ['lamp'])], shifts=[('noon', 0, 100)], windows=[('noon', 0, 125)]),
]

# Two boxes cannot be farther apart than 10 m here. No proof covers two that may both move, so only trying shows it.
NOWHERE = dict(names=['a', 'b'], grid=11, gaps=[('a', 'b', 10001)], wishes=[('a', 5000, 4000)])


def main(program):
    questions = [json.dumps(furniture(**c)).encode() for c in CASES]
    answers = ask(program, [(SOLVE, [q]) for q in questions])
    for case, got in zip(CASES, answers):
        permitted, best = by_hand(**case)
        e = got['effort']['baseline']
        assert e['complete'], 'the grid was not tried to its end'
        assert e['feasible'] == permitted, (e, permitted)
        assert abs(e['bestLoss'] - best) < 1e-9, (e, best)
        # The search is not bound to the grid, so it may only be as good or better.
        found = got['alternatives'][0]['loss']
        assert found <= best + 1e-9
        print(f"{e['tried']} places, {permitted} permitted, best {best:.6f}, with the search {found:.6f}")

    assert by_hand(**NOWHERE)[0] == 0
    whole = furniture(**NOWHERE)
    tried, short = ask(program, [(SOLVE, [json.dumps(q).encode()]) for q in (whole, {**whole, 'budget': 1000})])
    assert not any('refused' in x for x in (tried, short)), (tried, short)
    assert [(x['status'], x['open'], x['conflicts'], x['alternatives']) for x in (tried, short)] == [('exhausted', 'grid-tried', [], []), ('exhausted', 'budget', [], [])]
    print('where nothing is permitted, it says whether the grid or the tries ran out')

    # An order of its own: least movement first, whatever the solver thought.
    question, got = questions[2], answers[2]
    assert got['problem'] == hashlib.sha256(question).hexdigest()
    mine = sorted(got['alternatives'], key=lambda a: (sum(math.hypot(*m['by']) for m in a['moves']), a['id']))[:3]
    order = [{'id': a['id'], 'moves': a['moves']} for a in mine]
    say = lambda o, p=got['problem']: json.dumps({'problem': p, 'order': o}).encode()
    invented = [{'id': 'alt-0123456789ab', 'moves': order[0]['moves']}]
    pushed = [{'id': order[0]['id'], 'moves': [{'object': 'a', 'by': [0.001, 0]}]}]
    yes, *no = ask(program, [(CONFIRM, [question, say(o, p)]) for o, p in [(order, got['problem']), (invented, got['problem']), (pushed, got['problem']), (order, '0' * 64)]])
    assert [c['id'] for c in yes['order']] == [o['id'] for o in order]
    assert [n['refused'] for n in no] == ['NOT_FOUND', 'NOT_FOUND', 'STALE'], no
    print('an order of', len(order), 'was confirmed; an invented id, changed moves and another question were refused')


if __name__ == '__main__':
    main(*sys.argv[1:])
