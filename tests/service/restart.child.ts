// Started by restart.test.ts. The service of a fixture on a Unix socket, with
// its memory in a file. It ends itself, as the power would, at one named place.
// The "worker" is a second file: one line for each time that it was asked.
import { appendFileSync, writeSync } from 'node:fs';
import http from 'node:http';
import { FileJournal, fileOps, type FileOps } from '../../src/cloudflare/identity/audit/journal.ts';
import { listen } from '../../src/service/server.ts';
import type { ModelService } from '../../src/service/service.ts';
import { Replay } from '../../src/service/replay/replay.ts';
import { ANSWER, setup } from './support.ts';

const o = JSON.parse(process.argv[2]!) as { store: string; socket: string; worker: string; die: string | null; now: number | null; hang: boolean };
const die = (place: string): void => { if (o.die === place) process.kill(process.pid, 'SIGKILL'); };
let line = '';
const ops: FileOps = {
  ...fileOps,
  write(fd, data) {
    line = /"event":"(\w+)"/.exec(data.toString())?.[1] ?? 'header';
    die(`${line}-before`);
    if (o.die === `${line}-half`) { writeSync(fd, data, 0, data.length >> 1); die(`${line}-half`); }
    fileOps.write(fd, data);
    die(`${line}-written`);
  },
  sync(fd) { fileOps.sync(fd); die(`${line}-durable`); },
};
const made = await setup(() => {
  appendFileSync(o.worker, 'asked\n');
  die('dispatch');
  return o.hang ? [{ hang: 'polite' }] : `{"answer":${ANSWER}}`;
}, {
  ...(o.now === null ? {} : { now: o.now }),
  replay: (clock) => Replay.open({ store: new FileJournal(o.store, { ops, takeOver: true }), clock, create: true }),
});
const service = { handle: async (...a: Parameters<ModelService['handle']>) => { const out = await made.service.handle(...a); if (a[0].path !== '/v1/health') die('response'); return out; } } as ModelService;
if (o.die === 'transmission') {
  // Half of the answer leaves, then nothing.
  const { end } = http.ServerResponse.prototype;
  http.ServerResponse.prototype.end = function (this: http.ServerResponse, body?: unknown) {
    if (typeof body !== 'string' || body.length < 100) return Reflect.apply(end, this, [body]);
    this.write(body.slice(0, body.length >> 1), () => setTimeout(() => die('transmission'), 20));
    return this;
  } as typeof end;
}
await listen(service, `unix:${o.socket}`);
process.stdout.write('ready\n');
