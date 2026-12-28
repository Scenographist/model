"""Damages the native crates on purpose, one change at a time, and checks that their tests notice.

Works on copies in a temporary folder; the checkout is never changed.
Run: python3 scripts/native-mutants.py [crate or file …]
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
    ('sceno-geometry', 'topology.rs', 'if a.up() == b.up() {', 'if a.up() != b.up() {'),
    # Without `a.up() == b.up()` there every test still passes: the count of rings refuses the same meshes. That is seen and not proven, so the check stays.
    ('sceno-geometry', 'topology.rs', '|| a.up() == b.up() || before == Some(x) {', '|| a.up() == b.up() {'),
    ('sceno-geometry', 'topology.rs', 'if x != y || a.up()', 'if a.up()'),
    ('sceno-geometry', 'topology.rs', 'if near[0] == near[1] && near[1] == near[2] {', 'if false {'),
    ('sceno-geometry', 'topology.rs', 'if corners != 3 * faces.len() {', 'if false {'),
    ('sceno-geometry', 'topology.rs', '|| side.len() != 3 * faces.len() {', '{'),
    ('sceno-geometry', 'topology.rs', '                    root[next as usize] = f;\n', '                    root[next as usize] = next;\n'),
    ('sceno-geometry', 'topology.rs', '[a, b] => again += usize::from(key(*a) == key(*b)),', '[_, _] => {}'),
    ('sceno-geometry', 'topology.rs', 'filter(|v| !spare || uses[*v as usize])', 'filter(|v| !spare || !uses[*v as usize])'),
    ('sceno-geometry', 'predicates.rs', '    !clear && normal(a, b, c) == [Sign::Zero; 3]', '    !clear'),
    ('sceno-geometry', 'predicates.rs', '.abs() > CCW_BOUND_A * (left.abs() + right.abs()) + UNDERFLOW\n    });', '.abs() > 0.0\n    });'),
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
    ('sceno-geometry', 'transform.rs', 'min[i] -= slack[i];', ''),
    ('sceno-geometry', 'transform.rs', 'multiply(&rz, &multiply(&ry, &rx))', 'multiply(&rx, &multiply(&ry, &rz))'),
    ('sceno-geometry', 'bounds.rs', 'self.min[k] <= o.max[k] && o.min[k] <= self.max[k]', 'self.min[k] < o.max[k] && o.min[k] < self.max[k]'),
    ('sceno-geometry', 'obb.rs', 'if s < -BAND * size {', 'if s < BAND * size {'),
    ('sceno-geometry', 'obb.rs', 'if l < 1e-9 {', 'if l < 0.9 {'),
    ('sceno-geometry', 'obb.rs', '(a * f - b * c) / d', '(a * f + b * c) / d'),
    ('sceno-geometry', 'obb.rs', 'a.iter().for_each(|p| offer(*p, o.closest(p)));', ''),
    ('sceno-geometry', 'obb.rs', '(inside(s) && inside(t))', '(inside(s) || inside(t))'),
    ('sceno-geometry', 'obb.rs', '.clamp(-self.half[k], self.half[k])', '.min(self.half[k])'),
    ('sceno-scene', 'scene.rs', 'w if w.origin[0].is_nan() => None,', ''),
    ('sceno-scene', 'scene.rs', '.filter(|_| !w.origin[0].is_nan())', ''),
    ('sceno-scene', 'scene.rs', 'if done < n {', 'if false {'),
    ('sceno-scene', 'scene.rs', 'input.objects.sort_by(|a, b| a.id.cmp(&b.id));', ''),
    ('sceno-scene', 'scene.rs', 'input.cues.sort_by(|a, b| (a.order, &a.id).cmp(&(b.order, &b.id)));', ''),
    ('sceno-scene', 'query.rs', 'if self.view() != view {', 'if false {'),
    ('sceno-scene', 'query.rs', 'self.key().require(key)?;', ''),
    ('sceno-scene', 'query.rs', 'complete: !self.partial()', 'complete: true'),
    ('sceno-scene', 'query.rs', 'l.beam_degrees / 2.0', 'l.beam_degrees'),
    ('sceno-scene', 'query.rs', 'if past < -EDGE_DEGREES', 'if past < EDGE_DEGREES'),
    ('sceno-types', 'cache.rs', 's.key() == key && s.view() == view', 's.key() == key'),
    ('sceno-types', 'cache.rs', 's.key().revision < k.revision || ', ''),
    ('sceno-types', 'cache.rs', "let s = self.kept.remove(i);\n        self.kept.push(s.clone());\n        Some(s)", 'Some(self.kept[i].clone())'),
    ('sceno-interop', 'scan.rs', 'if whole && extras.is_none()', 'if false && whole && extras.is_none()'),
    ('sceno-interop', 'scan.rs', 'if extras == Some(depth) {', 'if false {'),
    ('sceno-interop', 'scan.rs', 'if extras.is_some_and(|d| depth < d) {', 'if false {'),
    ('sceno-interop', 'scan.rs', 'records += 1;', ''),
    ('sceno-interop', 'glb.rs', 'if v.buffer.value() != 0 || b.uri.is_some() {', 'if v.buffer.value() != 0 {'),
    ('sceno-interop', 'glb.rs', 'if a.sparse.is_some() {', 'if false {'),
    ('sceno-interop', 'glb.rs', 'if v.buffer.value() != 0 || b.uri.is_some() {', 'if b.uri.is_some() {'),
    ('sceno-interop', 'glb.rs', 'if indices.is_some() { vertices } else { position }', 'if indices.is_some() { 0 } else { position }'),
    ('sceno-interop', 'glb.rs', 'root.scene.is_none_or(|s| s.value() == *i)', 'root.scene.is_none_or(|s| s.value() == *i || true)'),
    ('sceno-interop', 'scan.rs', '!FRACTIONS.contains(&key) && ', ''),
    ('sceno-interop', 'scan.rs', "b':' if extras.is_none() && open.last()", "b':' if open.last()"),
    ('sceno-interop', 'scan.rs', "up == Some(b'[') || named", 'named'),
    ('sceno-interop', 'glb.rs', 'x.len() != size', 'false'),
    ('sceno-interop', 'glb.rs', 'if stride.is_some() && !vertices {', 'if false {'),
    ('sceno-interop', 'glb.rs', '!start.is_multiple_of(item) || ', ''),
    ('sceno-interop', 'glb.rs', '*x == restart', 'false'),
    ('sceno-interop', 'glb.rs', 'take(&mut r.keys_left, positions.len(), "keys of movement")?;', ''),
    ('sceno-interop', 'glb.rs', 'check_point(&above.point(p), node)', 'check_point(p, node)'),
    ('sceno-interop', 'glb.rs', 'self.bounded(i, &[least], &[most]);', ''),
    ('sceno-interop', 'glb.rs', 'if own != c.perspective.is_some() || own == c.orthographic.is_some() {', 'if false {'),
    ('sceno-interop', 'glb.rs', 'if word(file, 8).map(|n| n as usize) != Some(file.len()) {', 'if false {'),
    ('sceno-interop', 'glb.rs', 'take(&mut self.vertices_left, layout.count, "points")?;\n        let name', 'let name'),
    ('sceno-interop', 'glb.rs', 'Limits::check("triangles in one mesh", faces.len() + t.count, self.limits.triangles)?;', ''),
    ('sceno-interop', 'glb.rs', 'm[4 * c + r]', 'm[4 * r + c]'),
    ('sceno-interop', 'glb.rs', 'up.after(&me.world)', 'me.world.after(&up)'),
    ('sceno-interop', 'glb.rs', '!slant && determinant(&axes) > 0.0', '!slant'),
    ('sceno-interop', 'glb.rs', 'if c >= n || parent[c].is_some() {', 'if c >= n {'),
    ('sceno-interop', 'glb.rs', 'if queue.len() < n {', 'if false {'),
    ('sceno-interop', 'glb.rs', 'Some(a) if a.value() < root.accessors.len() => {}', 'Some(_) => {}'),
    ('sceno-interop', 'glb.rs', 'if node >= root.nodes.len() {', 'if false {'),
    ('sceno-interop', 'glb.rs', 'skip(1).step_by(3)', 'step_by(3)'),
    ('sceno-interop', 'glb.rs', 'part != "." && part != ".."', 'part != "."'),
    ('sceno-interop', 'glb.rs', '(x + 0.0).to_bits()', 'x.to_bits()'),
    ('sceno-interop', 'glb.rs', 'if let Some(b) = n.mesh.and_then(|m| boxes[m as usize]) {', 'if let Some(b) = n.mesh.and_then(|m| boxes[m as usize]).filter(|_| false) {'),
    ('sceno-interop', 'glb.rs', '(length - 1.0).abs() > UNIT || !length.is_finite()', '!length.is_finite()'),
    ('sceno-interop', 'glb.rs', 'if times.len().checked_mul(each) != Some(positions.len()) {', 'if false {'),
    ('sceno-geometry', 'polygon.rs', '!(beside || one_side(Sign::Positive) || one_side(Sign::Negative))', '!beside'),
    ('sceno-geometry', 'polygon.rs', 'zone.locate(middle) != Location::Outside && ', ''),
    ('sceno-geometry', 'polygon.rs', 'points.reverse();', ''),
    ('sceno-constraints', 'problem.rs', 'if x - f >= 0.5 { f + 1.0 } else { f }', 'x.round_ties_even()'),
    ('sceno-constraints', 'way.rs', 'f.free[j] + more >= self.f.need()', 'f.free[j] >= self.f.need()'),
    ('sceno-constraints', 'way.rs', ' || (f.margin == 0.0 && near.spare <= CONTACT_M)', ''),
    ('sceno-constraints', 'way.rs', 'self.gaps(around, 4.0 * h, &mut narrow, work)?;', ''),
    ('sceno-constraints', 'way.rs', 'blocks == Some(true) && s.measured', 'blocks == Some(true)'),
    ('sceno-constraints', 'way.rs', 'plan.doors.iter().filter(|d| d.measured && d.rooms', 'plan.doors.iter().filter(|d| d.rooms'),
    ('sceno-constraints', 'sight.rs', '_ if !s.measured =>', '_ if false =>'),
    ('sceno-constraints', 'check.rs', 's >= *from && e <= *to', 's >= *from'),
    ('sceno-constraints', 'prove.rs', 'fold(now, |m, p|', 'fold(0.0f64, |m, p|'),
    ('sceno-constraints', 'prove.rs', '(start.min(*earliest), start.max(*latest))', '(*earliest, *latest)'),
    ('sceno-constraints', 'sight.rs', '_ if s.wall && vague.is_some()', '_ if false && vague.is_some()'),
    ('sceno-constraints', 'way.rs', 'd.width() / 2.0 + self.beside[i] <', 'd.width() / 2.0 <'),
    ('sceno-constraints', 'way.rs', '_ if s.top.is_some_and(|t| t <= 0.0) => Some(false),', ''),
    ('sceno-constraints', 'sight.rs', 'if !own.measured {', 'if false {'),
    ('sceno-constraints', 'sight.rs', 'orient2d(a, b, c)? == orient2d(a, b, d)? || ', ''),
    ('sceno-constraints', 'search.rs', 'reach + TOLERANCE_M', 'reach'),
    ('sceno-constraints', 'search.rs', 'rest.saturating_sub(behind)', '0'),
    ('sceno-constraints', 'plan.rs', 'nano(x * 0.0254)', 'x * 0.0254'),
    ('sceno-geometry', 'polygon.rs', '(x * 1e9).round() / 1e9', 'x'),
    ('sceno-constraints', 'sight.rs', '_ if s.opaque.is_none() =>', '_ if false =>'),
    ('sceno-constraints', 'sight.rs', 'undrawn_walls(plan, bodies, eye, *p, &mut doubt, work)?;', ''),
    ('sceno-constraints', 'check.rs', 'if b.over_or_under(o) {', 'if false {'),
    ('sceno-constraints', 'check.rs', 's0 < t1 && t0 < s1', 's0 <= t1 && t0 <= s1'),
    ('sceno-constraints', 'check.rs', '|| (s0 == t0)', ''),
    ('sceno-constraints', 'check.rs', '.filter(|b| !b.locked)', ''),
    ('sceno-constraints', 'prove.rs', 'm.max(other.distance(*p))', 'm.min(other.distance(*p))'),
    ('sceno-constraints', 'prove.rs', 'if !other.is_convex() {', 'if false {'),
    ('sceno-constraints', 'search.rs', 'if *asked != problem.digest {', 'if false {'),
    ('sceno-constraints', 'search.rs', 'if !c.permitted() {', 'if false {'),
    ('sceno-constraints', 'search.rs', 'if twice(moves) || ', 'if '),
    ('sceno-constraints', 'search.rs', 'if d < -TIE {', 'if d < TIE {'),
    ('sceno-geometry', 'sweep.rs', 'if s > enter {', 'if s >= enter {'),
    ('sceno-geometry', 'sweep.rs', '4.0 * f64::EPSILON * (p.abs() + q.abs()) + 1e-300', '0.0'),
    ('sceno-geometry', 'sweep.rs', '{ sign } else { sign.flip() }', '{ sign } else { sign }'),
    ('sceno-geometry', 'sweep.rs', 'inside &= self.moving.min[k] < b.max[k] && b.min[k] < self.moving.max[k];', ''),
    ('sceno-geometry', 'sweep.rs', 'grazing: !inside || o.is_eq()', 'grazing: !inside'),
    ('sceno-geometry', 'sweep.rs', 'let (motion, far) = if far == 0.0 { ([0.0; 3], 1.0) } else { (motion, far) };', ''),
    ('sceno-geometry', 'sweep.rs', 'b: self.moving.max[k], v };', 'b: self.moving.min[k], v };'),
    ('sceno-geometry', 'sweep.rs', '&& sign2(p, q, s) != sign2(p, q, e) {', '{'),
    ('sceno-geometry', 'tree.rs', 'at_least > w.0.1', 'at_least >= w.0.1'),
    ('sceno-geometry', 'tree.rs', '.then(self.0.0.cmp(&o.0.0))', ''),
    ('sceno-geometry', 'tree.rs', '.filter(|w| new < **w)', ''),
    ('sceno-geometry', 'sweep.rs', 'if enter < self.far { enter } else { self.far }', 'enter'),
    ('sceno-geometry', 'tree.rs', 'if self.cost() <= before * 1.5 {', 'if false {'),
    ('sceno-geometry', 'tree.rs', 'if self.cost() <= before * 1.5 {', 'if true {'),
    ('sceno-geometry', 'tree.rs', 'self.nodes[i + 1].bounds.union(&self.nodes[n.at as usize].bounds)', 'self.nodes[i + 1].bounds'),
    ('sceno-geometry', 'bounds.rs', '.max(o.min[k] - self.max[k])', ''),
    ('sceno-spatial', 'boxes.rs', 'if out.len() - from == cap {', 'if false {'),
    ('sceno-spatial', 'boxes.rs', '&& f.except != Some(i)', ''),
    ('sceno-spatial', 'boxes.rs', 'self.content = content(&boxes, &self.layers);', ''),
    ('sceno-spatial', 'boxes.rs', 'self.stamp = stamp;', ''),
    ('sceno-spatial', 'boxes.rs', 'if self.stamp.view != asked.view {', 'if false {'),
    ('sceno-spatial', 'boxes.rs', '.grown(clearance)', ''),
    ('sceno-spatial', 'faces.rs', '.filter(|x| *x <= t + SAME_PLACE)', '.filter(|x| *x <= t)'),
    ('sceno-spatial', 'faces.rs', '.map(|t| t - SAME_PLACE)', '.map(|t| t + 0.01)'),
    ('sceno-spatial', 'faces.rs', 'widest * f64::EPSILON', '-widest * f64::EPSILON'),
    ('sceno-types', 'buffer.rs', 'if step < item {', 'if false {'),
    ('sceno-types', 'buffer.rs', 'if x as usize >= vertices {', 'if x as usize > vertices {'),
    ('sceno-types', 'buffer.rs', 'Some(end) if end <= bytes', 'Some(end) if end < bytes'),
    ('sceno-types', 'key.rs', 'self.revision != asked.revision || ', ''),
    ('sceno-types', 'limits.rs', 'if self.cancel.is_cancelled() {\n                return', 'if false {\n                return'),
    ('sceno-scene', 'query.rs', 'if deep.iter().any(|(d, s)| *d < -s) {', 'if deep.iter().any(|(d, s)| *d < *s) {'),
    ('sceno-scene', 'query.rs', 'deep.iter().all(|(d, s)| d > s)', 'deep.iter().all(|(d, _)| *d > 0.0)'),
    ('sceno-scene', 'query.rs', 'room.take(self, &by)?;\n                answer(Fact::Objects(by', 'answer(Fact::Objects(by'),
    ('sceno-scene', 'query.rs', 'self.bytes = self.bytes.saturating_add(bytes);', ''),
]
# Files whose tests are in another crate.
TESTED_BY = {'polygon.rs': ['sceno-constraints'], 'obb.rs': ['sceno-scene'], 'sweep.rs': ['sceno-spatial'], 'tree.rs': ['sceno-geometry', 'sceno-spatial'], 'bounds.rs': ['sceno-geometry', 'sceno-spatial'], 'cache.rs': ['sceno-scene']}
def run(job):
    (crate, file, old, new), home = job
    path = home / 'native/crates' / crate / 'src' / file
    text = path.read_text()
    if text.count(old) != 1: return f'{crate}/{file}: the text is there {text.count(old)} times: {old!r}', False
    path.write_text(text.replace(old, new))
    try: r = subprocess.run(['cargo', 'test', '--locked', '-q', *(x for c in TESTED_BY.get(file, [crate]) for x in ('-p', c))], cwd=home / 'native', capture_output=True, text=True, timeout=240); code = r.returncode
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
    jobs = [m for m in MUTANTS if len(sys.argv) < 2 or set(sys.argv[1:]) & set(m[:2])]
    # With a test that fails anyway, every change would seem to be noticed.
    crates = sorted({c for m in jobs for c in TESTED_BY.get(m[1], [m[0]])})
    if subprocess.run(['cargo', 'test', '--locked', '-q', *(x for c in crates for x in ('-p', c))], cwd=ROOT / 'native', capture_output=True).returncode: sys.exit('the tests fail without any change')
    n = min(3, os.cpu_count() or 1)
    with concurrent.futures.ThreadPoolExecutor(n) as pool: results = [r for part in pool.map(worker, [jobs[i::n] for i in range(n)]) for r in part]
    print('\n'.join(sorted(r[0] for r in results)))
    good = sum(ok for _, ok in results)
    print(f'{good} of {len(results)} changes were noticed')
    sys.exit(good != len(results))
