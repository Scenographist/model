import assert from 'node:assert/strict';
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { sha256 } from '../../../../src/core/digest.ts';
import { readGguf } from '../../../../src/runtime/backends/llama-cpp/gguf.ts';
import { RANDOM_GGUF, RANDOM_TEMPLATE, randomGguf, randomPromptTokens, randomTokensOf } from '../../../../src/testing/random-gguf.ts';

test('the file of random numbers is always the same one, and our reader accepts it', () => {
  const bytes = randomGguf(), dir = mkdtempSync(join(tmpdir(), 'sceno-random-'));
  assert.deepEqual([bytes.length, sha256(bytes)], [RANDOM_GGUF.bytes, RANDOM_GGUF.sha256]);
  assert.notEqual(sha256(randomGguf(2)), RANDOM_GGUF.sha256);
  try {
    const path = join(dir, RANDOM_GGUF.name);
    writeFileSync(path, bytes);
    const fd = openSync(path, 'r'), f = readGguf(fd);
    closeSync(fd);
    assert.deepEqual([f.architecture, f.quantization, f.contextTokens, f.vocabulary, f.chatTemplateDigest, f.kvBytesPerToken], ['llama', 'F16', RANDOM_GGUF.contextTokens, 354, sha256(RANDOM_TEMPLATE), 4 * 8 * (32 + 32) * 2]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('its tokens can be worked out by hand', () => {
  assert.deepEqual(randomTokensOf('! ~é'), [260, 259, 353, 3 + 0xc3, 3 + 0xa9]);
  assert.equal(randomPromptTokens(''), 1 + 'user: \nassistant: '.length);
});
