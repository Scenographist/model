import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { assertValid, type JsonObject } from '../../../../src/core/json-schema.ts';
import { contractFiles, stories } from '../../../../src/cloudflare/mcp/jobs/publish.ts';
import { JOB, outputSchema } from '../../../../src/cloudflare/mcp/server/contract.ts';

test('the published job contracts are current', async () => {
  for (const [name, text] of Object.entries(await contractFiles())) assert.equal(readFileSync(new URL(`../../../../contracts/cloudflare/mcp/jobs/${name}`, import.meta.url), 'utf8'), text, name);
});

test('every answer in the stories fits the job schema', async () => {
  const steps = await stories();
  for (const s of steps) assertValid(outputSchema(JOB), s['result'] as JsonObject, 'story');
  assert.deepEqual(steps.map((s) => ((s['result'] as JsonObject)['data'] as JsonObject)['state']), ['queued', 'done', 'queued', 'unknown', 'unknown']);
});
