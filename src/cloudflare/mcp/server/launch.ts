/** Starts the server on two streams for one named profile. The model never chooses any of this. */
import type { Readable, Writable } from 'node:stream';
import { systemClock } from '../../../core/clock.ts';
import { Refusal } from '../../../core/refusal.ts';
import { fixtureWorld, PROFILES, randomId } from './fixtures.ts';
import { frame, LineReader } from './framing.ts';
import { McpServer } from './protocol.ts';

const CREDENTIAL = /^(CLOUDFLARE|CF|WRANGLER)_.*(TOKEN|KEY|SECRET|EMAIL|PASSWORD|ACCOUNT)/i;
const DRAIN_MS = 2_000;

export function parseLaunch(args: readonly string[], env: Readonly<Record<string, string | undefined>>): string {
  if (args.length !== 2 || args[0] !== '--profile') throw new Refusal('LAUNCH_ARGS', 'use exactly: --profile <name>');
  const name = args[1]!;
  if (!Object.hasOwn(PROFILES, name)) throw new Refusal('PROFILE_UNKNOWN', `known profiles: ${Object.keys(PROFILES).join(', ')}`);
  // This process talks to a model. A provider credential has no business here.
  const found = Object.keys(env).filter((k) => CREDENTIAL.test(k) && env[k]);
  if (found.length) throw new Refusal('CREDENTIAL_PRESENT', `remove from the environment of this process: ${found.sort().join(', ')}`);
  return name;
}

/** Resolves after the input ends and the work in progress has finished or been stopped. */
export function serve(profile: string, input: Readable, output: Writable): Promise<void> {
  const world = fixtureWorld({ profile, clock: systemClock, newId: randomId });
  const server = new McpServer({ gateway: world.gateway, send: (m) => {
    // A client that does not read gets no more work done until it does.
    if (!output.write(frame(m)) && !input.isPaused()) { input.pause(); output.once('drain', () => { input.resume(); }); }
  } });
  const reader = new LineReader(), busy = new Set<Promise<void>>();
  return new Promise((done) => {
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      reader.end();
      let stopTimer = (): void => {};
      const late = new Promise<void>((r) => { stopTimer = systemClock.after(DRAIN_MS, r); });
      void Promise.race([Promise.all(busy), late]).then(() => { stopTimer(); server.close(); done(); });
    };
    input.on('data', (chunk: Buffer) => {
      for (const f of reader.push(chunk)) {
        if (!f.ok) { server.unreadable(f.problem); continue; }
        const work = server.receive(f.message);
        busy.add(work);
        void work.then(() => busy.delete(work));
      }
    });
    input.once('end', end); input.once('error', end); output.once('error', end);
  });
}
