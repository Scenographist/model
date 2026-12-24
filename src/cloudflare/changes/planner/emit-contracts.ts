// Writes the JSON contracts from the schemas in this folder. A test compares them.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { contracts } from './contracts.ts';

const dir = fileURLToPath(new URL('../../../../contracts/cloudflare/changes/planner/', import.meta.url));
mkdirSync(dir, { recursive: true });
for (const [name, body] of Object.entries(contracts())) writeFileSync(`${dir}${name}`, body);
