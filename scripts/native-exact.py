"""Expected values for the native geometry kernel (#221), from Python's own rational numbers.

Shares no code with the Rust kernel or the TypeScript reference. Coordinates are
written as the 16 hexadecimal digits of their f64, so nothing is lost on the way.
Run: python3 scripts/native-exact.py > contracts/native-compute/fixtures/exact.v1.json
"""
import json, math, random, struct
from fractions import Fraction as F

rnd = random.Random(1997)
bits = lambda x: struct.pack('>d', x).hex()
sign = lambda x: (x > 0) - (x < 0)
def step(x, n):
    for _ in range(abs(n)): x = math.nextafter(x, math.inf if n > 0 else -math.inf)
    return x

def orient2(a, b, c):
    a, b, c = ([F(x) for x in p] for p in (a, b, c))
    return sign((b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]))
def det(a, b, c, d):
    a, b, c, d = ([F(x) for x in p] for p in (a, b, c, d))
    u, v, w = ([p[k]-a[k] for k in range(3)] for p in (b, c, d))
    return w[0]*(u[1]*v[2]-u[2]*v[1]) + w[1]*(u[2]*v[0]-u[0]*v[2]) + w[2]*(u[0]*v[1]-u[1]*v[0])

def near(dim, i):
    """Points almost on one line or plane, so that rounding decides wrongly."""
    kind = i % 6
    if kind == 0: return [[rnd.uniform(-9e3, 9e3) for _ in range(dim)] for _ in range(dim + 1)]
    if kind == 1: return [[float(rnd.randrange(-3, 4)) for _ in range(dim)] for _ in range(dim + 1)]
    size = 10.0 ** rnd.randrange(-6, 4)
    if kind == 5: size = 10.0 ** rnd.randrange(-320, -90)  # products underflow
    p = [[rnd.uniform(-size, size) for _ in range(dim)] for _ in range(dim)]
    w = [rnd.uniform(-2, 2) for _ in range(dim - 1)]
    last = [p[0][k] + sum(w[j] * (p[j + 1][k] - p[0][k]) for j in range(dim - 1)) for k in range(dim)]
    k = rnd.randrange(dim)
    last[k] = step(last[k], rnd.randrange(-2, 3))
    if kind == 3: p, last = [[round(x / size, 1) * size for x in q] for q in p], [round(x / size, 1) * size for x in last]
    if kind == 4: # exactly on it: midpoints of small dyadic numbers
        p = [[rnd.randrange(-999, 1000) / 64 for _ in range(dim)] for _ in range(dim)]
        last = [(p[0][k] + p[1][k]) / 2 for k in range(dim)]
    return p + [last]
planes = [near(3, i) for i in range(900)]
lines = [near(2, i) for i in range(900)]
# Kettner et al., "Classroom Examples of Robustness Problems", 2004: a grid around (0.5, 0.5) against the diagonal.
for i in range(0, 256, 17):
    for j in range(0, 256, 17): lines.append([[0.5 + i * 2.0**-53, 0.5 + j * 2.0**-53], [12.0, 12.0], [24.0, 24.0]])

def torus(n, m, r, offset, noise):
    v = [[(3 + math.cos(2*math.pi*j/m)) * math.cos(2*math.pi*i/n) * r + offset + rnd.uniform(-noise, noise),
          math.sin(2*math.pi*j/m) * r + rnd.uniform(-noise, noise),
          -(3 + math.cos(2*math.pi*j/m)) * math.sin(2*math.pi*i/n) * r + rnd.uniform(-noise, noise)] for i in range(n) for j in range(m)]
    t = []
    for i in range(n):
        for j in range(m):
            p, q, s, u = i*m+j, (i+1)%n*m+j, (i+1)%n*m+(j+1)%m, i*m+(j+1)%m
            t += [[p, q, s], [p, s, u]]
    return v, t
def volume(v, t): return sum((det(v[0], v[a], v[b], v[c]) for a, b, c in t), F(0)) / 6
meshes = [torus(12, 8, r, off, r * 0.01) for r, off in ((1, 0), (0.001, 0), (0.001, 9990), (2000, 0), (1e-7, 5000.5))]
# Loose triangles whose volumes nearly cancel.
for _ in range(20):
    v = [[rnd.uniform(-1e4, 1e4) for _ in range(3)] for _ in range(12)]
    t = [rnd.sample(range(12), 3) for _ in range(9)]
    meshes.append((v, t + [[c, b, a] for a, b, c in t] + [rnd.sample(range(12), 3)]))
print(json.dumps({
    'source': 'scripts/native-exact.py', 'how': 'Python fractions; coordinates and volumes as the bits of an f64',
    'orient2d': [[''.join(bits(x) for p in c for x in p), orient2(*c)] for c in lines],
    'orient3d': [[''.join(bits(x) for p in c for x in p), sign(det(*c))] for c in planes],
    'volumes': [{'vertices': ''.join(bits(x) for p in v for x in p), 'triangles': t, 'volume': bits(float(volume(v, t)))} for v, t in meshes],
}, separators=(',', ':')).replace('],[\"', '],\n[\"').replace('},{', '},\n{'))
