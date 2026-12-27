"""When a moving box meets a box, and a segment a triangle (#223), from Python's rational numbers.

Shares no code with the Rust crates or the TypeScript reference. Coordinates are the 16 hexadecimal digits of an f64.
Run: python3 scripts/native-exact-sweeps.py > contracts/native-compute/fixtures/sweeps.v1.json
"""
import json, math, random, struct
from fractions import Fraction as F

rnd = random.Random(223)
bits = lambda x: struct.pack('>d', x).hex()
flat = lambda c: ''.join(bits(float(x)) for p in c for x in p)

def number(kind):
    """Whole numbers meet all the time, tenths nearly, and far away the last digits are coarse."""
    return [lambda: float(rnd.randrange(-4, 5)), lambda: rnd.randrange(-40, 41) / 10, lambda: rnd.uniform(-4, 4),
            lambda: 9990 + rnd.randrange(-40, 41) / 10, lambda: rnd.uniform(-1, 1) * 10.0 ** rnd.randrange(-12, 4)][kind]()
def point(kind): return [number(kind) for _ in range(3)]
def box(kind):
    a, b = point(kind), point(kind)
    flatten = rnd.randrange(6)  # some are plates
    if flatten < 3: b[flatten] = a[flatten]
    return [min(x, y) for x, y in zip(a, b)], [max(x, y) for x, y in zip(a, b)]

def sweep(lo, hi, v, far, blo, bhi):
    closed, opened, inside = [F(0), F(far)], [F(0), F(far)], True
    for k in range(3):
        a, b, c, d, w = F(lo[k]), F(hi[k]), F(blo[k]), F(bhi[k]), F(v[k])
        if w == 0:
            if a > d or c > b: return None
            inside = inside and a < d and c < b
            continue
        s, t = sorted([(c - b) / w, (d - a) / w])
        closed = [max(closed[0], s), min(closed[1], t)]
    if closed[0] > closed[1]: return None
    return [bits(float(closed[0])), not inside or closed[0] == closed[1]]
def segment(p, q, a, b, c):
    """All conditions are linear in t, also for a segment in the plane of the triangle."""
    p, q, a, b, c = ([F(x) for x in y] for y in (p, q, a, b, c))
    sub = lambda x, y: [i - j for i, j in zip(x, y)]
    dot = lambda x, y: sum(i * j for i, j in zip(x, y))
    cross = lambda x, y: [x[1]*y[2]-x[2]*y[1], x[2]*y[0]-x[0]*y[2], x[0]*y[1]-x[1]*y[0]]
    n, d, lo, hi = cross(sub(b, a), sub(c, a)), sub(q, p), F(0), F(1)
    if not any(n): return None
    s, m = dot(n, sub(p, a)), dot(n, d)
    if m == 0:
        if s: return None
    else: lo, hi = max(lo, -s / m), min(hi, -s / m)
    for x, y in ((a, b), (b, c), (c, a)):
        inward = cross(n, sub(y, x))
        s, m = dot(inward, sub(p, x)), dot(inward, d)
        if m == 0:
            if s < 0: return None
        elif m > 0: lo = max(lo, -s / m)
        else: hi = min(hi, -s / m)
    return bits(float(lo)) if lo <= hi else None

sweeps, segments = [], []
for i in range(720):
    k = i % 5
    a, b, v, far = box(k), box(k), [number(k % 3) if rnd.randrange(4) else 0.0 for _ in range(3)], rnd.choice([1.0, 1.0, 2.5])
    if i % 7 == 0: a = (a[0], a[0])  # a ray
    if k == 4 and i % 2: b = ([math.nextafter(a[1][j] + v[j], rnd.choice([-1e9, 1e9])) for j in range(3)],) * 2  # corner to corner, or just past it
    sweeps.append([flat([a[0], a[1], v, [far], b[0], b[1]]), sweep(*a, v, far, *b)])
for i in range(720):
    k = i % 5
    p, q, a, b, c = (point(k) for _ in range(5))
    if i % 3 == 0: # towards a corner, or a middle of a side that is a number
        t = [(x + y) / 2 for x, y in zip(a, b)] if i % 2 else a
        q = [2 * y - x for x, y in zip(p, t)]
    if i % 4 == 0: # in one plane
        j, h = rnd.randrange(3), number(k)
        for x in (p, q, a, b, c): x[j] = h
    segments.append([flat([p, q, a, b, c]), segment(p, q, a, b, c)])
print(json.dumps({
    'source': 'scripts/native-exact-sweeps.py', 'how': 'Python fractions; coordinates and times as the bits of an f64',
    'sweeps': sweeps, 'segments': segments,
}, separators=(',', ':')).replace('],[\"', '],\n[\"'))
