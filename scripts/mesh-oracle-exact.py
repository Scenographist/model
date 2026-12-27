#!/usr/bin/env python3
"""What is true about a triangle mesh, worked out in another way than by the kernels (#61, #221, #23).

The TypeScript reference, the Rust kernel and the product all count edges and use Euler's formula, and the first two cast
rays. If that idea were wrong, all of them would be wrong together. Here

- parts and genus are Betti numbers: ranks of the boundary matrices over GF(2),
- one direction means that the sum of all faces has no boundary over the whole numbers,
- a vertex is good if the sides opposite to it form exactly one ring,
- two faces are cut with each other in fractions, and what is left must be the corner or side they share,
- on the outer side of every face the mesh encloses a point 0 times and on the inner side once, counted with signed
  tetrahedra from a point in general position and not with rays. Every region touches a face, so this leaves none out.

Only the standard library. `python3 scripts/mesh-oracle-exact.py` writes the cases, and `--check` compares.
"""
import itertools
import json
import random
import sys
from fractions import Fraction as F
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / 'contracts/native-compute/fixtures/mesh-truth.v1.json'
sub = lambda a, b: (a[0] - b[0], a[1] - b[1], a[2] - b[2])
dot = lambda a, b: a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
cross = lambda a, b: (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])
det = lambda a, b, c: dot(a, cross(b, c))
sign = lambda x: (x > 0) - (x < 0)


def rank(rows):
    """Of a matrix over GF(2) whose rows are whole numbers."""
    pivots = {}
    for r in rows:
        while r and (h := r.bit_length()) in pivots:
            r ^= pivots[h]
        if r:
            pivots[r.bit_length()] = r
    return len(pivots)


def topology(points, faces):
    used = sorted({i for t in faces for i in t})
    at = {v: k for k, v in enumerate(used)}
    walks = {}
    for t in faces:
        for a, b in zip(t, t[1:] + t[:1]):
            if a != b:
                walks.setdefault((min(a, b), max(a, b)), []).append(1 if a < b else -1)
    edges = {e: k for k, e in enumerate(sorted(walks))}
    flat = [len(set(t)) < 3 or not any(cross(sub(points[t[1]], points[t[0]]), sub(points[t[2]], points[t[0]]))) for t in faces]
    repeated = len(faces) - len({tuple(sorted(t)) for t in faces})
    ring = {v: [] for v in used}
    for t in faces:
        for k in range(3):
            ring[t[k]].append((t[(k + 1) % 3], t[(k + 2) % 3]))

    def one_ring(sides):
        next_to = {}
        for a, b in sides:
            next_to.setdefault(a, []).append(b)
            next_to.setdefault(b, []).append(a)
        seen, todo = set(), [sides[0][0]]
        while todo:
            if (x := todo.pop()) not in seen:
                seen.add(x)
                todo += next_to[x]
        return len(seen) == len(next_to) and all(len(n) == 2 for n in next_to.values())

    complex_ = not any(flat) and repeated == 0 and bool(faces)
    closed = complex_ and all(len(w) == 2 for w in walks.values())
    cycle = closed and all(sum(w) == 0 for w in walks.values())
    good = cycle and all(one_ring(s) for s in ring.values())
    r1 = rank([1 << at[a] | 1 << at[b] for a, b in edges])
    parts = len(used) - r1
    genus = None
    if good:
        r2 = rank([sum(1 << edges[(min(a, b), max(a, b))] for a, b in zip(t, t[1:] + t[:1])) for t in faces])
        b1, b2 = len(edges) - r1 - r2, len(faces) - r2
        assert b2 == parts and b1 % 2 == 0, 'a closed surface with one direction has one cavity for each part'
        genus = b1 // 2
    out = {'vertices': len(used), 'edges': len(edges), 'faces': len(faces), 'boundaryEdges': sum(len(w) == 1 for w in walks.values()), 'nonManifoldEdges': sum(len(w) > 2 for w in walks.values()),
           'inconsistentEdges': sum(len(w) == 2 and sum(w) != 0 for w in walks.values()), 'degenerateFaces': sum(flat), 'duplicateFaces': repeated, 'watertight': good, 'genus': genus}
    # The kernels count parts by sides and this counts them by corners. On a closed surface both are the same.
    return {**out, 'components': parts} if good else out


def cut(poly, n, at):
    """The part of a convex polygon, segment or point with n·(x − at) ≥ 0."""
    out, d = [], [dot(n, sub(p, at)) for p in poly]
    for k, p in enumerate(poly):
        q, e = poly[(k + 1) % len(poly)], d[(k + 1) % len(poly)]
        if d[k] >= 0:
            out.append(p)
        if d[k] * e < 0:
            t = d[k] / (d[k] - e)
            out.append(tuple(p[i] + t * (q[i] - p[i]) for i in range(3)))
    return list(dict.fromkeys(out))


def common(s, t):
    """The corners of what two triangles have in common."""
    n = cross(sub(t[1], t[0]), sub(t[2], t[0]))
    left = cut(cut(list(s), n, t[0]), tuple(-x for x in n), t[0]) if s else []
    for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
        left = cut(left, cross(n, sub(b, a)), a) if left else left
    return left


def proper(s, t):
    shared = [p for p in s if p in t]
    if len(shared) == 3:
        # Two solids that touch along a whole face are a definition and not mathematics: the kernels refuse them.
        return False
    left = common(s, t)
    if len(shared) < 2:
        return set(left) == set(shared)
    a, b = shared[:2]
    return all(not any(cross(sub(p, a), sub(b, a))) for p in left)


EYE = (F(100003, 7), F(-70001, 11), F(90007, 13))


def winding(tri, p):
    """How often the closed faces enclose p, which is on none of them: signed tetrahedra from a far point that contain it."""
    for shift in itertools.count():
        eye, total = tuple(x + F(shift * (k + 3), 17) for k, x in enumerate(EYE)), 0
        for a, b, c in tri:
            u, v, w, x = sub(a, eye), sub(b, eye), sub(c, eye), sub(p, eye)
            s = [sign(det(u, v, x)), sign(det(v, w, x)), sign(det(w, u, x))]
            if 1 in s and -1 in s:
                continue
            if 0 in s:
                break
            if sign(det(sub(b, a), sub(c, a), sub(p, a))) != sign(det(sub(b, a), sub(c, a), sub(eye, a))):
                continue
            total += s[0]
        else:
            return total


def solid(points, faces, t):
    """Whether the mesh is the surface of a solid with its faces outward, or the kind of reason why not."""
    for name, bad in (('empty', not faces), ('degenerate-face', t['degenerateFaces']), ('duplicate-face', t['duplicateFaces']), ('open', t['boundaryEdges'])):
        if bad:
            return name
    if t['nonManifoldEdges'] or t['inconsistentEdges'] == 0 and not t['watertight']:
        return 'non-manifold'
    if t['inconsistentEdges']:
        return 'inconsistent-orientation'
    tri = [tuple(points[i] for i in f) for f in faces]
    if any(not proper(a, b) for a, b in itertools.combinations(tri, 2)):
        return 'self-intersection'
    for a, b, c in tri:
        n = cross(sub(b, a), sub(c, a))
        # So close that no other face comes between: the numbers here are small.
        mid, eps = tuple((a[k] + b[k] + c[k]) / 3 for k in range(3)), F(1, 2**120)
        if [winding(tri, tuple(mid[k] + s * eps * n[k] for k in range(3))) for s in (1, -1)] != [0, 1]:
            return 'inside-out-or-nested'
    return None


CUBE = [(x, y, z) for z in (0, 1) for y in (0, 1) for x in (0, 1)]
CUBE_T = [(0, 4, 6), (0, 6, 2), (1, 3, 7), (1, 7, 5), (0, 1, 5), (0, 5, 4), (2, 6, 7), (2, 7, 3), (0, 2, 3), (0, 3, 1), (4, 5, 7), (4, 7, 6)]
TET, TET_T = [(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1)], [(0, 2, 1), (0, 1, 3), (0, 3, 2), (1, 2, 3)]


def join(*parts):
    v, t = [], []
    for pv, pt in parts:
        t += [tuple(i + len(v) for i in f) for f in pt]
        v += pv
    return v, t


place = lambda v, size, to: [tuple(p[k] * size[k] + to[k] for k in range(3)) for p in v]
back = lambda t: [f[::-1] for f in t]


def voxels(cells):
    """The surface of a set of unit cubes, welded."""
    v, t = {}, []
    for c in sorted(cells):
        for axis, up in itertools.product(range(3), (0, 1)):
            d = [0, 0, 0]
            d[axis] = 2 * up - 1
            if tuple(c[k] + d[k] for k in range(3)) in cells:
                continue
            i, j = (axis + 1) % 3, (axis + 2) % 3
            ring = []
            for a, b in ((0, 0), (1, 0), (1, 1), (0, 1)):
                p = list(c)
                p[axis] += up
                p[i] += a
                p[j] += b
                ring.append(v.setdefault(tuple(p), len(v)))
            ring = ring if up else ring[::-1]
            t += [(ring[0], ring[1], ring[2]), (ring[0], ring[2], ring[3])]
    return list(v), t


def cases():
    r = random.Random(61)
    three = [(0, 0, 0), (3, 0, 0), (0, 3, 0)]
    for p in itertools.permutations(range(3)):
        s = ''.join(map(str, p))
        yield f'two-copies/{s}', three, [(0, 1, 2), p]
        yield f'two-copies-other-numbers/{s}', three * 2, [(0, 1, 2), tuple(i + 3 for i in p)]
        yield f'cube-beside-two-copies/{s}', *join((CUBE, CUBE_T), (place(three, (1, 1, 1), (5, 0, 0)), [(0, 1, 2), p]))
        for f in range(0, 12, 5):
            yield f'cube-with-face-{f}-again/{s}', CUBE, CUBE_T + [tuple(CUBE_T[f][i] for i in p)]
    yield 'three-copies', three, [(0, 1, 2), (2, 1, 0), (1, 2, 0)]
    yield 'repeated-number', three, [(0, 1, 1)]
    yield 'corners-on-a-line', [(0, 0, 0), (1, 1, 1), (3, 3, 3)], [(0, 1, 2)]
    yield 'cube', CUBE, CUBE_T
    yield 'cube-inward', CUBE, back(CUBE_T)
    prism = [(0, 0, 0), (2, 0, 0), (0, 2, 0), (0, 0, 3), (2, 0, 3), (0, 2, 3)], [(0, 2, 1), (3, 4, 5), (0, 1, 4), (0, 4, 3), (1, 2, 5), (1, 5, 4), (2, 0, 3), (2, 3, 5)]
    yield 'prism', *prism
    ring3 = lambda n: {(x, y, 0) for x in range(2 * n + 1) for y in range(3)} - {(2 * k + 1, 1, 0) for k in range(n)}
    for n in range(4):
        yield f'plate-with-{n}-holes', *voxels(ring3(n))
    yield 'room-in-a-block', *voxels({c for c in itertools.product(range(3), repeat=3)} - {(1, 1, 1)})
    # A point of one side lies in the middle of another: open by number, although it looks closed.
    v, t = CUBE + [(F(1, 2), 0, 0)], [f for f in CUBE_T if f not in ((0, 1, 5), (0, 5, 4))]
    yield 't-junction', v, t + [(0, 8, 5), (8, 1, 5), (0, 5, 4)]
    yield 't-junction-closed-by-a-flat-face', v, t + [(0, 8, 5), (8, 1, 5), (0, 5, 4), (0, 1, 8)]
    # Closed and manifold, but a corner of one part lies in the middle of a face or a side of the other.
    tip = [(0, 0, 0), (-1, 1, 1), (-1, -1, 1), (-1, 0, -1)]
    tip_t = [(0, 1, 2), (0, 2, 3), (0, 3, 1), (1, 3, 2)]
    for name, to in (('face', (0, F(1, 2), F(1, 3))), ('side', (0, 0, F(1, 2))), ('corner', (0, 0, 0)), ('nothing', (-1, 0, 0)), ('inside', (F(1, 2), F(1, 2), F(1, 3)))):
        yield f'tip-at-{name}', *join((CUBE, CUBE_T), (place(tip, (1, 1, 1), to), tip_t))
    for k, (size, to) in enumerate([((1, 1, 1), (1, 0, 0)), ((1, 1, 1), (1, F(1, 2), 0)), ((F(1, 2),) * 3, (1, F(1, 4), F(1, 4))), ((F(1, 2),) * 3, (F(1, 4),) * 3), ((1, 1, 1), (1, 1, 0)), ((1, 1, 1), (1, 1, 1)), ((1, 1, 1), (0, 0, 0)), ((1, 1, 1), (F(1, 2), 0, 0)), ((F(1, 2), 1, 1), (0, 0, 0))]):
        yield f'two-boxes/{k}', *join((CUBE, CUBE_T), (place(CUBE, size, to), CUBE_T))
        yield f'two-boxes-one-inward/{k}', *join((CUBE, CUBE_T), (place(CUBE, size, to), back(CUBE_T)))
    for k in range(60):
        yield f'voxels/{k}', *voxels({c for c in itertools.product(range(3), range(3), range(2)) if r.random() < .55})
    for k in range(120):
        n = r.choice((2, 3, 4))
        a, b = [[tuple(r.randrange(n + 1) for _ in range(3)) for _ in range(4)] for _ in range(2)]
        parts = []
        for v in (a, b):
            d = det(sub(v[1], v[0]), sub(v[2], v[0]), sub(v[3], v[0]))
            parts.append((v, TET_T if d > 0 or r.random() < .1 else back(TET_T)))
        yield f'two-tetrahedra/{k}', *join(*parts)
    for k in range(60):
        v = [tuple(r.randrange(4) for _ in range(3)) for _ in range(6)]
        yield f'soup/{k}', v, [tuple(r.randrange(6) for _ in range(3)) for _ in range(r.randrange(2, 9))]


def volume6(points, faces):
    o = (F(3, 7), F(5, 11), F(-2, 13))
    return sum(det(*(sub(points[i], o) for i in f)) for f in faces)


def by_hand():
    """The method itself has to give the 30 cases that a person counted."""
    for c in json.loads((OUT.parent / 'topology-cases.v1.json').read_text())['cases']:
        got = topology([tuple(map(F, p)) for p in c['mesh']['vertices']], [tuple(f) for f in c['mesh']['triangles']])
        wrong = {k: (v, c['expected'][k]) for k, v in got.items() if v != c['expected'][k]}
        if wrong:
            sys.exit(f"{c['id']}: {wrong}")


def main():
    by_hand()
    rows, r = [], random.Random(23)
    for name, v, faces in cases():
        faces = [tuple(f) for f in faces]
        exact = [tuple(F(x) for x in p) for p in v]
        t = topology(exact, faces)
        why = solid(exact, faces, t)
        row = {'id': name, 'vertices': [[float(x) for x in p] for p in v], 'triangles': [list(f) for f in faces], 'expected': t, 'solid': why}
        # What a case is about must be what the file says, so thirds are rounded first and judged after.
        if any(F(float(x)) != x for p in exact for x in p):
            exact = [tuple(F(float(x)) for x in p) for p in v]
            t = row['expected'] = topology(exact, faces)
            why = row['solid'] = solid(exact, faces, t)
        if why is None:
            row['volume6'] = str(volume6(exact, faces))
            tri, row['points'] = [tuple(exact[i] for i in f) for f in faces], []
            for _ in range(12):
                # Between two corners: often inside, on a side or on a face.
                a, b = r.choice(exact), r.choice(exact)
                p = tuple(F(float((3 * x + y) / 4 + r.choice((0, 0, F(1, 8))))) for x, y in zip(a, b))
                on = any(len(common((p,), x)) for x in tri)
                row['points'].append([*map(float, p), 'boundary' if on else ('outside', 'inside')[winding(tri, p)]])
        rows.append(row)
    text = '{"note":"Written by scripts/mesh-oracle-exact.py. Do not edit.","cases":[\n' + ',\n'.join(json.dumps(x, separators=(',', ':')) for x in rows) + '\n]}\n'
    if '--check' in sys.argv:
        if OUT.read_text() != text:
            sys.exit('mesh-truth.v1.json is not what the script writes')
    else:
        OUT.write_text(text)
    count = {}
    for x in rows:
        count[x['solid']] = count.get(x['solid'], 0) + 1
    print(len(rows), 'cases', count)


if __name__ == '__main__':
    main()
