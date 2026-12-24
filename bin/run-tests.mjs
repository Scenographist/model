// Runs every tests/**/*.test.ts, or the files given, with outbound network denied.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nodeVersionProblem } from './node-version.mjs';

const problem = nodeVersionProblem(process.versions.node);
if (problem) {
  console.error(problem);
  process.exit(2);
}
// Imported only now: older Node versions have no globSync and would fail before the check.
const { globSync } = await import('node:fs');
const root = fileURLToPath(new URL('../', import.meta.url));
const given = process.argv.slice(2);
const files = given.length ? given : globSync('tests/**/*.test.ts', { cwd: root }).sort();
if (!files.length) {
  console.error('No test files found.');
  process.exit(1);
}
const r = spawnSync(process.execPath, [
  '--disable-warning=ExperimentalWarning',
  '--import', new URL('../src/testing/deny-network.ts', import.meta.url).href,
  '--test', '--test-reporter=spec', '--test-timeout=60000', ...files,
], { cwd: root, stdio: 'inherit', env: { ...process.env, TZ: 'UTC', LANG: 'C.UTF-8' } });
process.exit(r.status ?? 1);
