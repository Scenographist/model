/**
 * Tasks written by somebody outside this work. See docs/holdout-handoff.md.
 *   node bin/run.mjs scripts/holdout-offer.ts make DRAFTS.json NEW-FOLDER   for the custodian, on their own machine
 *   node bin/run.mjs scripts/holdout-offer.ts check OFFER.json INSIDER...   for this side; names everyone who builds or runs the system
 *   node bin/run.mjs scripts/holdout-offer.ts status                        what is missing today
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { insideGit } from '../src/evaluation/contracts/oracle.ts';
import { assessOffer, currentOffer, makeOffer, type OfferReport } from '../src/evaluation/holdout/index.ts';

const [mode, path, ...rest] = process.argv.slice(2), read = (p: string): any => JSON.parse(readFileSync(p, 'utf8'));
const show = (r: OfferReport): void => {
  console.log(`${r.status}. This qualifies nothing.`);
  for (const p of r.problems) console.log(`problem  ${p.code} at ${p.at}${p.detail ? `: ${p.detail}` : ''}`);
  for (const m of r.missing) console.log(`missing  ${m}`);
  if (r.status !== 'ready-for-a-person') process.exitCode = 1;
};

if (mode === 'make' && path && rest.length === 1) {
  const dir = resolve(rest[0]!);
  if (insideGit(dir)) throw new Error('The folder must be outside every Git checkout, because it will hold the answers');
  const { drafts, people, declaration } = read(path), { offer, vault, prompts } = makeOffer(drafts, people, declaration ?? null, randomBytes(32).toString('hex'));
  mkdirSync(dir, { mode: 0o700 });
  for (const [name, value] of [['offer.json', offer], ['vault.json', vault], ['prompts.json', Object.fromEntries(prompts)]] as const) writeFileSync(join(dir, name), `${JSON.stringify(value, null, 1)}\n`, { flag: 'wx', mode: 0o600 });
  console.log(`Send only ${join(dir, 'offer.json')}. Keep vault.json and prompts.json.`);
} else if (mode === 'check' && path && rest.length) show(assessOffer(read(path), rest));
else if (mode === 'status') show(currentOffer());
else { console.error('Use make DRAFTS.json NEW-FOLDER, check OFFER.json INSIDER..., or status.'); process.exitCode = 2; }
