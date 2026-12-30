"""The layouts of the gallery, from the solver to operations of the product, in Python (#290).

It works out the question, the places in the scene and the ids with its own arithmetic, asks the built program, and
tries every place of the grid in whole millimetres. It shares no code with the TypeScript that does the same, so
tests/native/layout-roundtrip.test.ts can compare the two, byte for byte. The product decides in the end.

Run: python3 scripts/native-layout-roundtrip.py native/target/release/sceno-native
"""
import copy, hashlib, json, math, pathlib, sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from native_planner import CONFIRM, SOLVE, ask  # noqa: E402
from scenographist_ml.canonical import canonical  # noqa: E402
from scenographist_ml.data.candidates import make  # noqa: E402
from scenographist_ml.data.scene import read_op  # noqa: E402

CASES = HERE.parent / 'contracts' / 'native-compute' / 'layout-cases.v1.json'


def compass(turn):
    """The unit steps of a frame as complex numbers: x is the real part, and z the imaginary one, turned against it."""
    exact = {0: 1, 90: -1j, 180: -1, 270: 1j}
    return complex(exact.get(turn % 360, complex(math.cos(math.radians(turn)), -math.sin(math.radians(turn)))))


def clean(x):
    return round(x, 9) + 0.0


def pair(c):
    return [clean(c.real), clean(c.imag)]


def frame(scene, name):
    if name is None:
        return 0j, 1 + 0j
    o = next(o for o in scene['objects'] if o['id'] == name)
    return complex(o['position']['x'], o['position']['z']), compass(o['rotation']['y'])


def rectangle(at, turn, width, depth):
    return [at + complex(x * width / 2, z * depth / 2) * turn for x, z in ((-1, -1), (1, -1), (1, 1), (-1, 1))]


def question(scene, brief):
    origin, turn = frame(scene, brief['frame'])

    def inside(corners):
        return [pair((c - origin) * turn.conjugate()) for c in corners]

    solids = []
    for o in scene['objects']:
        if o['kind'] in ('opening', 'volume', 'camera', 'world'):
            continue
        p, s = o['position'], o['size']
        solids.append({
            'id': o['id'], 'role': 'wall' if o['kind'] == 'wall' else 'object', 'outline': inside(rectangle(complex(p['x'], p['z']), compass(o['rotation']['y']), s['width'], s['depth'])),
            'base': clean(p['y'] - s['height'] / 2), 'top': clean(p['y'] + s['height'] / 2), 'opaque': True if o['material'] is None else None, 'locked': o['locked'],
        })
    b = scene['bounds']
    return {
        'scene': {
            'schema': 'sceno.model.route-scene/v1', 'id': scene['id'], 'revision': scene['revision'], 'units': 'm' if brief['scale'] else None, 'scaleSource': brief['scale'] or 'unknown',
            'rooms': [{'id': 'floor', 'outline': inside(rectangle(0j, 1, b['width'], b['depth']))}], 'portals': [], 'routes': brief['routes'], 'cues': brief['cues'], 'solids': solids,
        },
        'revision': scene['revision'], 'outputs': {}, **{k: brief[k] for k in ('freedoms', 'limits', 'goals', 'seed', 'budget', 'grid', 'keep')},
    }


def operations(scene, brief, moves):
    """None where the product has no operation for it. A cue is not turned into something else."""
    if any('cue' in m for m in moves):
        return None
    _, turn = frame(scene, brief['frame'])
    out = []
    for m in moves:
        p, by = next(o for o in scene['objects'] if o['id'] == m['object'])['position'], complex(*m['by']) * turn
        out.append({'type': 'move', 'id': m['object'], 'position': {'x': clean(p['x'] + by.real), 'y': p['y'], 'z': clean(p['z'] + by.imag)}})
    return out


def by_hand(cases):
    """All places of the grid in the frame of the wing, in whole millimetres. Only the numbers in `byHand` go in."""
    places = [500 * i for i in range(-4, 5) if i]
    route = [z for z in places if max(0, abs(z) - 500) >= 450]
    lamp = [z for z in route if max(0, abs(z) - 500 - 100) >= 900]
    clear = [z for z in lamp if abs(z) + 500 <= 2900]
    least = min(abs(z) for z in clear)
    # The two variants without a permitted place, millimetre by millimetre.
    return {
        'feasible': len(clear), 'best': [[0, z / 1000] for z in clear if abs(z) == least],
        'impossible': sum(abs(z) - 600 >= 3000 for z in range(-2000, 2001)), 'short-move': sum(abs(z) - 600 >= 900 for z in range(-1400, 1401)),
        'route-only': sum(abs(z) - 500 >= 450 for z in range(-700, 701)),
    }


def main():
    program, cases = sys.argv[1], json.loads(CASES.read_text())
    variants = [{'id': 'gallery', 'brief': {}}, *cases['variants']]
    briefs = [{**copy.deepcopy(cases['brief']), **v['brief']} for v in variants]
    asked = [json.dumps(question(cases['scene'], b)).encode() for b in briefs]
    solved, out = ask(program, [(SOLVE, [q]) for q in asked]), []
    for v, brief, q, a in zip(variants, briefs, asked, solved):
        layouts = []
        for x in a.get('alternatives', []):
            ops = operations(cases['scene'], brief, x['moves'])
            text = None if ops is None else canonical(sorted(ops, key=lambda o: o['id']))
            layouts.append({'layout': x['id'], 'id': ops and make([read_op(o) for o in ops], {}).id, 'operations': text, 'sha256': text and hashlib.sha256(text.encode()).hexdigest(), 'witnesses': x['witnesses']})
        if layouts:
            order = json.dumps({'problem': a['problem'], 'order': [{k: x[k] for k in ('id', 'moves')} for x in a['alternatives']]}).encode()
            assert [c['id'] for c in ask(program, [(CONFIRM, [q, order])])[0]['order']] == [x['layout'] for x in layouts]
        assert a['problem'] == hashlib.sha256(q).hexdigest()
        out.append({'id': v['id'], 'question': hashlib.sha256(canonical(json.loads(q)).encode()).hexdigest(), 'status': a['status'], 'open': a.get('open'), 'gridFeasible': a.get('effort', {}).get('baseline', {}).get('feasible'), 'layouts': layouts})
    print(json.dumps({'byHand': by_hand(cases), 'variants': out}, indent=1))


if __name__ == '__main__':
    main()
