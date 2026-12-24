import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimateMemory, fitMemory, kvCacheBytes, type MemoryInput } from '../../../src/bench/hardware/memory.ts';
import { available, unavailable } from '../../../src/bench/hardware/observation.ts';
import { compareScenarios, HYPOTHETICAL_SCENARIOS } from '../../../src/bench/hardware/scenarios.ts';

const full = { kind: 'full-attention', layers: 32, kvHeads: 8, headDim: 128, bytesPerElement: 2 } as const;
const input = (o: Partial<MemoryInput> = {}): MemoryInput => ({
  residentWeightsBytes: 3_937_500_000, kvCache: available(full), contextTokens: 4096, concurrency: 1,
  visionEncoderBytes: available(0), temporaryBuffersBytes: available(536_870_912), coResidentBytes: available(0), ...o,
});

test('the total matches the product\'s hand-computed 7B example and scales with load', () => {
  // The product's local-runtime test: 3,937,500,000 + 536,870,912 KV + 536,870,912 overhead.
  assert.deepEqual(estimateMemory(input()).totalBytes, available(5_011_241_824));
  assert.equal(kvCacheBytes(full, 4096, 2), 2 * 536_870_912);
  assert.equal(kvCacheBytes(full, 32_768, 1), 8 * 536_870_912);
  // 100 bytes x 10 tokens x 2 sequences, plus 7 fixed bytes for each sequence.
  assert.equal(kvCacheBytes({ kind: 'declared', bytesPerToken: 100, fixedBytesPerSequence: 7 }, 10, 2), 2014);
});

test('an unknown component makes the total unknown, never zero', () => {
  const e = estimateMemory(input({ temporaryBuffersBytes: unavailable('not measured'), kvCache: unavailable('hybrid attention') }));
  assert.equal(e.lowerBoundBytes, 3_937_500_000);
  assert.deepEqual(e.totalBytes, unavailable('unknown: kvCache, temporaryBuffers'));
  assert.equal(fitMemory(e, available(1e12)).verdict, 'unknown');
  assert.equal(fitMemory(e, available(4e9)).verdict, 'does-not-fit', 'the known part alone is too large');
  assert.equal(fitMemory(e, unavailable('no GPU')).verdict, 'unknown');
});

test('headroom is kept free and the boundary is exact', () => {
  const e = estimateMemory(input({ residentWeightsBytes: 700, kvCache: available({ kind: 'declared', bytesPerToken: 0, fixedBytesPerSequence: 0 }), temporaryBuffersBytes: available(100) }));
  assert.equal(fitMemory(e, available(1000)).verdict, 'fits');
  assert.equal(fitMemory(e, available(999)).verdict, 'does-not-fit'); // 799 usable
  assert.throws(() => fitMemory(e, available(1000), 1), RangeError);
  assert.throws(() => estimateMemory(input({ residentWeightsBytes: 0 })), RangeError);
  assert.throws(() => estimateMemory(input({ coResidentBytes: available(-1) })), RangeError);
  assert.throws(() => estimateMemory(input({ residentWeightsBytes: Number.MAX_SAFE_INTEGER })), /safe integer/);
});

test('scenarios answer capacity only', () => {
  const results = compareScenarios(HYPOTHETICAL_SCENARIOS, input());
  assert.deepEqual(new Set(results.map((r) => r.recommendation)), new Set(['none']));
  assert.ok(results.every((r) => r.decodeTokensPerSecond.state === 'unavailable' && r.cost.state === 'unavailable' && r.basis === 'hypothetical'));
});
