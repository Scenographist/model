import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { importsOf, partOf, readMap, ruleProblems, tracked, under } from '../../scripts/module-map.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const map = readMap(), source = tracked('src');
const issues = Object.values(map.sessions).flat();

test('every file of src belongs to exactly one part, and every path of a part exists', () => {
  assert.deepEqual(source.filter((f) => !partOf(map, f)), [], 'a new folder needs a line in docs/native-migration/module-map.json');
  const paths = map.responsibilities.flatMap((p) => p.paths);
  assert.equal(new Set(paths).size, paths.length, 'a path is listed twice');
  assert.deepEqual(paths.filter((p) => !source.some((f) => under(f, p)) && !map.pendingPaths.includes(p)), []);
  assert.deepEqual(map.responsibilities.filter((p) => !source.some((f) => partOf(map, f) === p)).map((p) => p.id), [], 'a part without a file');
});

test('every part has one owner, a known class and tests that exist', () => {
  const ids = [...map.responsibilities, ...map.planned].map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const p of map.responsibilities) {
    assert.ok(p.class in map.classes && p.system in map.systems, p.id);
    assert.ok(p.ownerIssue === 211 || issues.includes(p.ownerIssue), `${p.id}: ${p.ownerIssue}`);
    assert.ok(p.tests.length && p.tests.every((t) => existsSync(root + t)), `${p.id}: ${p.tests.join()}`);
    // A part that computes names what decides whether a replacement is right. A part that stays needs no gate.
    assert.equal(p.kind === 'compute', p.oracle !== undefined && p.gate !== undefined, p.id);
    if (p.oracle) assert.ok(existsSync(root + p.oracle), `${p.id}: ${p.oracle}`);
    if (p.class !== 'KEEP' && p.class !== 'BRIDGE') assert.equal(p.kind, 'compute', p.id);
  }
  for (const p of map.planned) assert.ok(p.system in map.systems && issues.includes(p.ownerIssue) && p.oracle && p.path, p.id);
});

test('all 36 issues have one session, and each is the owner of something or named as coordination', () => {
  assert.deepEqual([...issues].sort((a, b) => a - b), Array.from({ length: 36 }, (_, i) => 213 + i));
  const owners = new Set([...map.responsibilities, ...map.planned].map((p) => p.ownerIssue));
  assert.deepEqual(issues.filter((i) => !owners.has(i)).sort(), [213], 'only the map itself owns no module');
});

test('dependencies point the right way', () => {
  assert.deepEqual(source.filter((f) => f.endsWith('.ts')).flatMap((f) => ruleProblems(map.dependencyRules, f, importsOf(f, readFileSync(root + f, 'utf8')))), []);
});

test('a wrong dependency would be found', () => {
  const problems = (file: string, text: string): number => ruleProblems(map.dependencyRules, file, importsOf(file, text)).length;
  assert.equal(problems('src/spatial/geometry/mesh.ts', "import { x } from '../../native/worker.ts';"), 1);
  assert.equal(problems('src/evaluation/contracts/task.ts', "const m = await import('../../service/service.ts');"), 1);
  assert.equal(problems('src/native/frame.ts', "import type { Gateway } from '../runtime/gateway.ts';"), 1);
  assert.equal(problems('src/native/frame.ts', "import { parseStrictJson } from '../runtime/strict-json.ts';\nimport { x } from '../core/digest.ts';"), 0);
  assert.equal(problems('src/service/service.ts', "export { x } from '../cloudflare/mcp/server/index.ts';"), 1);
});
