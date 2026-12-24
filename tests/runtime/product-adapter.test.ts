import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { main } from '../../src/cli/main.ts';
import { ManualClock } from '../../src/core/clock.ts';
import { digestJson } from '../../src/core/digest.ts';
import { materialize } from '../../src/product/materialize.ts';
import { Gateway } from '../../src/runtime/gateway.ts';
import { productAdapter } from '../../src/runtime/product-adapter.ts';
import { fixtureBackend, type FixtureBackendOptions, fixtureGrant, fixtureProfile } from '../../src/testing/fixture-backend.ts';
import { buildSyntheticRepo } from '../../src/testing/synthetic-repo.ts';

const profile = fixtureProfile();
const model = { id: profile.identity.modelId, format: 'fixture', weights: { sha256: profile.identity.modelDigest } };
const request = { prompt: 'p', seed: 42, maxTokens: 4, temperature: 0 };
function adapter(options: FixtureBackendOptions = {}) {
  const clock = new ManualClock();
  const backend = fixtureBackend(profile, options);
  return { backend, adapter: productAdapter(new Gateway({ profile, backend, grant: fixtureGrant(digestJson(profile), clock.now()), epoch: () => 1, deviceBytes: 8192, clock })) };
}

test('the product-shaped adapter passes text and token counts through', async () => {
  const { adapter: a } = adapter({ respond: () => 'one two' });
  assert.deepEqual(a.info(), { name: 'fixture-runtime', version: '1', endpoint: 'inproc:fixture' });
  await a.load(model);
  assert.deepEqual(await a.generate(request), { text: 'one two', outputTokens: 2 });
  await a.unload();
});

test('it refuses another model, sampling, assistance and an unconfirmed release', async () => {
  for (const other of [{ ...model, id: 'x' }, { ...model, format: 'gguf' }, { ...model, weights: { sha256: 'a'.repeat(64) } }]) {
    const { adapter: a, backend } = adapter();
    await assert.rejects(a.load(other), /IDENTITY_MISMATCH/);
    assert.deepEqual(backend.calls, []);
  }
  const { adapter: a } = adapter({ unload: async () => ({ released: false }) });
  await a.load(model);
  for (const bad of [{ temperature: 0.7 }, { seed: 1 }, { assistance: { docs: [] } }]) await assert.rejects(a.generate({ ...request, ...bad }), /INVALID_REQUEST/);
  await assert.rejects(a.unload(), /RELEASE_UNCONFIRMED/);
});

test('product files come from the commit, not the working tree, and are removed afterwards', () => {
  const repo = buildSyntheticRepo();
  try {
    const old = materialize(repo.dir, repo.commits[0] as string, ['shared/scene.ts']);
    assert.equal(readFileSync(join(old.dir, 'shared/scene.ts'), 'utf8'), 'export const revision = 1;\n');
    old.dispose();
    assert.equal(existsSync(old.dir), false);
    assert.throws(() => materialize(repo.dir, repo.head, ['none.ts']), /PRODUCT_FILE_MISSING/);
    assert.throws(() => materialize(repo.dir, repo.head, ['../x']), /INVALID_PATH/);
  } finally { repo.dispose(); }
});

test('conformance without a product repository is a refusal', async () => {
  let text = '';
  assert.equal(await main(['runtime-conformance', '--offline'], { print: (t) => { text = t; }, env: {}, root: '/nonexistent' }), 2);
  assert.equal(JSON.parse(text).code, 'PRODUCT_CHECKOUT_MISSING');
});
