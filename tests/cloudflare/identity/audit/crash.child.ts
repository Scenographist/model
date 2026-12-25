// Started by crash.test.ts, which kills it. It writes one line to stdout per
// step, and the "provider" is a second file that it appends to.
import { appendFileSync } from 'node:fs';
import { ManualClock } from '../../../../src/core/clock.ts';
import { FileJournal, Ledger } from '../../../../src/cloudflare/identity/audit/index.ts';
import { syntheticReservation } from '../../../../src/cloudflare/identity/audit/synthetic.ts';
import { seededIds } from '../../../../src/cloudflare/identity/profile/synthetic.ts';

const [, , journal, provider] = process.argv as [string, string, string, string];
const ledger = await Ledger.open({ store: new FileJournal(journal), project: 'alpha-stage', environment: 'production', clock: new ManualClock(), elapsed: () => performance.now(), ids: seededIds('child') });
process.stdout.write('ready\n');
for (let n = 0; ; n++) {
  const id = (await ledger.reserve(syntheticReservation(n)))!;
  await ledger.start(id);
  appendFileSync(provider, `${n}\n`);
  await ledger.finalize(id, { status: 'succeeded' });
  // Lets the kill land between any two steps.
  if (n % 7 === 0) await new Promise((r) => setImmediate(r));
}
