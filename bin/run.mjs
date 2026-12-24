// Runs a repository TypeScript script after the Node version check.
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { nodeVersionProblem } from './node-version.mjs';

const problem = nodeVersionProblem(process.versions.node);
if (problem) {
  console.error(problem);
  process.exit(2);
}
const [script, ...args] = process.argv.slice(2);
const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', resolve(script), ...args], { stdio: 'inherit' });
process.exit(r.status ?? 1);
