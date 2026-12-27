"""Damages the native crates on purpose, one change at a time, and checks that their tests notice.

Works on copies in a temporary folder; the checkout is never changed.
Run: python3 scripts/native-mutants.py [crate]
"""
import concurrent.futures, os, pathlib, shutil, subprocess, sys, tempfile
ROOT = pathlib.Path(__file__).resolve().parent.parent
# crate, file, text that is there exactly once, what replaces it
MUTANTS = [
    ('sceno-geometry', 'predicates.rs', 'if d.abs() > CCW_BOUND_A * (left.abs() + right.abs()) + UNDERFLOW {', 'if d != 0.0 {'),
    ('sceno-geometry', 'predicates.rs', 'if sum.abs() > O3D_BOUND_A * permanent + UNDERFLOW * (1.0 + wx.abs() + wy.abs() + wz.abs()) {', 'if sum != 0.0 {'),
    ('sceno-geometry', 'predicates.rs', '* (1.0 + wx.abs() + wy.abs() + wz.abs())', ''),
    ('sceno-geometry', 'predicates.rs', 'O3D_BOUND_A * permanent + UNDERFLOW * (1.0 + wx.abs() + wy.abs() + wz.abs())', 'O3D_BOUND_A * permanent'),
    ('sceno-geometry', 'predicates.rs', 'if sp != Sign::Zero && sp == sq {', 'if sp == sq {'),
    ('sceno-geometry', 'predicates.rs', 'return !mixed(turns) || ', 'return '),
    ('sceno-geometry', 'topology.rs', 't.duplicate_faces,\n        ] == [0; 6];', '0,\n        ] == [0; 6];'),
    ('sceno-geometry', 'topology.rs', 't.non_manifold_vertices,\n            t.inconsistent_edges,\n            t.deg', '0,\n            t.inconsistent_edges,\n            t.deg'),
    ('sceno-geometry', 'topology.rs', 'if a.2 == b.2 {', 'if a.2 != b.2 {'),
    ('sceno-geometry', 'topology.rs', 'if *n > 1 || crowded[v] {', 'if *n > 1 {'),
    ('sceno-geometry', 'topology.rs', 'if x[k] == x[NEXT[k]] {', 'if false {'),
    ('sceno-geometry', 'topology.rs', '(x + 0.0).to_bits()', 'x.to_bits()'),
    ('sceno-geometry', 'topology.rs', 'x.sort_unstable();\n', ''),
    ('sceno-geometry', 'solid.rs', '(true, _) => return no(Defect::NestedShell(first)),', '(true, _) => {}'),
    ('sceno-geometry', 'solid.rs', 'if p.above(a, b, c) == s[0].flip() {', 'if true {'),
    ('sceno-geometry', 'solid.rs', '3 => true,', '3 => false,'),
    ('sceno-geometry', 'solid.rs', '1 => side(f, in_f, g)? || side(g, in_g, f)?,', '1 => side(f, in_f, g)?,'),
    ('sceno-geometry', 'solid.rs', 'if t.coincident_vertices > 0\n', 'if t.components > 1\n'),
    ('sceno-geometry', 'solid.rs', 'Sign::Zero => 2,\n            Sign::Negative => 3,', 'Sign::Zero => 2,\n            Sign::Negative => 1,'),
    ('sceno-geometry', 'solid.rs', '.filter(|p| p.len() > 2)', '.filter(|p| p.len() > 4)'),
    ('sceno-geometry', 'solid.rs', 'if open.last().is_some_and(|o| o.0 == side) {', 'if open.iter().any(|o| o.0 == side) {'),
    ('sceno-geometry', 'solid.rs', 'i - before < n', 'i - before > n'),
    ('sceno-geometry', 'solid.rs', '== sign2(flat(s), flat(t), flat(b))', '!= sign2(flat(s), flat(t), flat(b))'),
    ('sceno-geometry', 'volume.rs', '.sub(q).mul(c[k]))', '.add(q).mul(c[k]))'),
    ('sceno-geometry', 'volume.rs', 'quick(p.0, p.1 + (self.0 * o.1 + self.1 * o.0))', 'Dd(p.0, 0.0)'),
    ('sceno-geometry', 'big.rs', 'carry = s >> 64;\n            }\n            mag.push', 'carry = 0;\n            }\n            mag.push'),
    ('sceno-geometry', 'big.rs', 'borrow = b1 || b2;', 'borrow = b1;'),
    ('sceno-geometry', 'tree.rs', 'if keep(&n.bounds) {', 'if keep(&n.bounds) && n.at != 4 {'),
    ('sceno-geometry', 'transform.rs', 'min[i] -= size * 4.0 * f64::EPSILON;', ''),
    ('sceno-geometry', 'transform.rs', 'multiply(&rz, &multiply(&ry, &rx))', 'multiply(&rx, &multiply(&ry, &rz))'),
    ('sceno-geometry', 'bounds.rs', 'self.min[k] <= o.max[k] && o.min[k] <= self.max[k]', 'self.min[k] < o.max[k] && o.min[k] < self.max[k]'),
    ('sceno-types', 'buffer.rs', 'if step < item {', 'if false {'),
    ('sceno-types', 'buffer.rs', 'if x as usize >= vertices {', 'if x as usize > vertices {'),
    ('sceno-types', 'buffer.rs', 'Some(end) if end <= bytes', 'Some(end) if end < bytes'),
    ('sceno-types', 'key.rs', 'self.revision != asked.revision || ', ''),
    ('sceno-types', 'limits.rs', 'if self.cancel.is_cancelled() {\n                return', 'if false {\n                return'),
]
def run(job):
    (crate, file, old, new), home = job
    path = home / 'native/crates' / crate / 'src' / file
    text = path.read_text()
    if text.count(old) != 1: return f'{crate}/{file}: the text is there {text.count(old)} times: {old!r}', False
    path.write_text(text.replace(old, new))
    try: r = subprocess.run(['cargo', 'test', '--locked', '-q', '-p', crate], cwd=home / 'native', capture_output=True, text=True, timeout=240); code = r.returncode
    except subprocess.TimeoutExpired: code, r = 'time', None
    path.write_text(text)
    built = r is None or 'could not compile' not in r.stderr
    said = 'survived' if code == 0 else 'noticed' if built else 'does not compile'
    return f'{said:16} {crate}/{file}: {old.strip()[:70]!r}', said == 'noticed'
def worker(jobs):
    with tempfile.TemporaryDirectory() as d:
        home = pathlib.Path(d)
        shutil.copytree(ROOT / 'native', home / 'native', ignore=shutil.ignore_patterns('target'))
        shutil.copytree(ROOT / 'contracts/native-compute', home / 'contracts/native-compute')
        return [run((j, home)) for j in jobs]
if __name__ == '__main__':
    jobs = [m for m in MUTANTS if len(sys.argv) < 2 or m[0] == sys.argv[1]]
    n = min(3, os.cpu_count() or 1)
    with concurrent.futures.ThreadPoolExecutor(n) as pool: results = [r for part in pool.map(worker, [jobs[i::n] for i in range(n)]) for r in part]
    print('\n'.join(sorted(r[0] for r in results)))
    good = sum(ok for _, ok in results)
    print(f'{good} of {len(results)} changes were noticed')
    sys.exit(good != len(results))
