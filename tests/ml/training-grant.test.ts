// A training grant signed here has to mean the same in ml/. The case file was signed once by a key that was thrown
// away. Python reads the same file in ml/tests/ranker/test_authority.py.
import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { digestJson } from '../../src/core/digest.ts';
import { canonicalJson } from '../../src/core/json-schema.ts';

interface Case { note: string; publicKey: string; grantSha256: string; signed: { schema: string; keyId: string; grant: Record<string, unknown>; signature: string } }
const file = JSON.parse(readFileSync(new URL('../../contracts/ml/training/grant-case.v1.json', import.meta.url), 'utf8')) as Case;
const { signed } = file;
const message = (grant: unknown): Buffer => Buffer.from(`sceno.model.training-grant/v1\n${canonicalJson(grant)}`, 'utf8');
const der = Buffer.from(file.publicKey, 'base64'), key = createPublicKey({ key: der, format: 'der', type: 'spki' });
const signature = Buffer.from(signed.signature, 'base64');

test('the signed training case is genuine, and only for what it says', () => {
  assert.equal(key.asymmetricKeyType, 'ed25519');
  assert.equal(createHash('sha256').update(der).digest('hex'), signed.keyId);
  assert.equal(digestJson(signed.grant), file.grantSha256);
  assert.ok(verify(null, message(signed.grant), key, signature));
  assert.ok(!verify(null, message({ ...signed.grant, purpose: 'serving' }), key, signature));
  // A native grant has another first line, so neither signature counts for the other kind.
  assert.ok(!verify(null, Buffer.from(`sceno.model.native-grant/v1\n${canonicalJson(signed.grant)}`), key, signature));
});

test('the case names nothing real', () => {
  assert.match(file.note, /^Made up/);
  const request = signed.grant['request'] as Record<string, string>;
  assert.ok(Object.values(request).every((v) => v === null || /^(.)\1+$/.test(v)), 'digests of one repeated digit belong to no file');
});
