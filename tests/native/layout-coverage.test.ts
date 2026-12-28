// Does the solver find what there is (#341)? The references are in the script, in whole numbers and fractions.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const at = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const program = ['release', 'debug'].map((p) => at(`native/target/${p}/sceno-native`)).find((p) => existsSync(p) && (!process.env.SCENO_NATIVE_PROFILE || p.includes(`/${process.env.SCENO_NATIVE_PROFILE}/`)));
const skip = program ? false : 'native/target has no sceno-native; run "cargo build --locked" in native/', python = spawnSync('python3', ['--version']).status === 0;

test('the ten tasks without an answer, small scenes with a complete reference, and lists longer than 64', { skip: skip || (python ? false : 'there is no python3') }, () => {
  const r = spawnSync('python3', ['-B', at('scripts/layout-coverage.py'), '--offline', '--program', program!], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.match(/"solver": "proved-infeasible"/g)?.length, 8);
  assert.equal(r.stdout.match(/"solver": "unsupported"/g)?.length, 2);
  assert.match(r.stdout, /"withALayout": 383, "found": 383[^]*"foundWithTenTimesTheTries": 98[^]*"candidates": 4096[^]*plannerLimit[^]*64/);
});
