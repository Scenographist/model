import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const doc = readFileSync('docs/cloudflare/changes/operations.md', 'utf8');

test('each command and file in the runbooks exists, and none of them can change anything outside', () => {
  const commands = [...doc.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]!.trim());
  assert.ok(commands.length >= 9);
  for (const c of commands) assert.match(c, /^(npm ci|npm run --silent cli -- doctor --offline --fixture|node bin\/run\.mjs src\/\S+\.ts|node bin\/run-tests\.mjs( tests\/\S+\.test\.ts)+)$/);
  for (const [path] of doc.matchAll(/(?:src|tests|contracts)\/[\w./-]+/g)) assert.ok(existsSync(path), path);
  for (const [, path] of doc.matchAll(/\]\(([^)#]+)\)/g)) assert.ok(existsSync(`docs/cloudflare/changes/${path}`), path);
});

test('each test that a runbook names exists', () => {
  const sources = globSync('tests/cloudflare/**/*.test.ts').map((f) => readFileSync(f, 'utf8')).join('\n'), named = [...doc.matchAll(/^Shown by: (.*)$/gm)].flatMap((m) => [...m[1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]!));
  assert.ok(named.length >= 15);
  for (const name of named) assert.ok(sources.includes(`test('${name}'`), name);
});
