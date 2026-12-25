// Writes the JSON contracts from this folder. A test compares them.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { contracts } from './contracts.ts';

const dir = fileURLToPath(new URL('../../../../contracts/cloudflare/changes/state-changes/', import.meta.url));
for (const [name, body] of Object.entries(contracts())) writeFileSync(`${dir}${name}`, body);
