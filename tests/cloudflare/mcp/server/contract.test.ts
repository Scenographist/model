import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { contractFiles } from '../../../../src/cloudflare/mcp/server/publish.ts';

test('the published contract files match the code', async () => {
  for (const [name, text] of Object.entries(await contractFiles())) assert.equal(readFileSync(new URL(`../../../../contracts/cloudflare/mcp/server/${name}`, import.meta.url), 'utf8'), text, `${name}: run node src/cloudflare/mcp/server/publish.ts --write`);
});
