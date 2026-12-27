// Values that the native crates (#217) read from contracts/native-compute/fixtures. Here they are made again from their TypeScript source.
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { meshDigest } from '../../src/spatial/geometry/acceleration.ts';

const file = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

test('the mesh digest that the native interface has to give is the one of meshDigest', () => {
  const digest = meshDigest({ vertices: [[0, 0, 0], [1, 0, 0], [0, 0.1, -0]], triangles: [[0, 1, 2]] });
  assert.equal(file('contracts/native-compute/fixtures/triangle.sha256').trim(), digest);
});

test('each third-party crate is pinned to one version and has its reason and licence', () => {
  const listed = [...file('native/Cargo.toml').split('[workspace.lints')[0]!.matchAll(/^([\w-]+) = \{ version = "([^"]+)"/gm)].map((m) => [m[1]!, m[2]!] as const), notes = file('native/DEPENDENCIES.md');
  assert.ok(listed.length > 0);
  const used = globSync('native/crates/*/Cargo.toml', { cwd: new URL('../..', import.meta.url) }).map(file).join('\n');
  for (const [name, version] of listed) {
    assert.match(version, /^=\d+\.\d+\.\d+$/, name);
    // The manifest also lists crates of open branches. What no crate here names needs no reason yet.
    if (new RegExp(`^${name}(?:\\.workspace)? = `, 'm').test(used)) assert.ok(notes.includes(`| \`${name}\` ${version.slice(1)} |`), `${name} ${version} is not in native/DEPENDENCIES.md`);
  }
  const locked = [...file('native/Cargo.lock').matchAll(/\[\[package\]\]\nname = "([^"]+)"\nversion = "([^"]+)"\nsource = "registry/g)].map((m) => `${m[1]} ${m[2]}`);
  for (const p of locked) assert.ok(notes.includes(p.replace(/^(\S+) /, '`$1` ')), `${p} is locked and not in native/DEPENDENCIES.md`);
});
