// The service is killed at every place where it could matter, and started again
// on the same file. What counts is how often the worker was asked: one time.
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { installNetworkGuard } from '../../src/net/guard.ts';
import { HEADERS, MAX_LIFETIME_MS, readRequest, readResponse, sign, signatureMatches } from '../../src/service/contract.ts';
import { PATHS, SKEW_MS } from '../../src/service/service.ts';
import { ANSWER, cases, KEY, request } from './support.ts';

installNetworkGuard('local-only', { relax: true });

const START = readRequest(cases.request.text).issuedAtMs, CHILD = fileURLToPath(new URL('./restart.child.ts', import.meta.url));
interface Reply { readonly status: number; readonly body: string; readonly code: string | null; readonly signed: boolean }

function post(socketPath: string, path: string, headers: Record<string, string>, body: string, signal?: AbortSignal): Promise<Reply | null> {
  return new Promise((resolve) => {
    const req = http.request({ socketPath, method: 'POST', path, headers, agent: false, ...(signal ? { signal } : {}) }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (c: string) => { text += c; }).on('error', () => resolve(null)).on('close', () => {
        if (!res.complete) return resolve(null);
        const e = { keyId: headers[HEADERS.keyId]!, timestampMs: headers[HEADERS.timestampMs]!, nonce: headers[HEADERS.nonce]!, signature: String(res.headers[HEADERS.signature] ?? '') };
        resolve({ status: res.statusCode ?? 0, body: text, code: (JSON.parse(text) as { error?: { code?: string } }).error?.code ?? null, signed: signatureMatches(KEY, 'response', path, e, text) });
      });
    });
    req.on('error', () => resolve(null));
    req.end(body);
  });
}
const headers = (body: string, path: string, at = START): Record<string, string> => {
  const e = { keyId: 'k1', timestampMs: String(at), nonce: randomUUID() as string };
  return { [HEADERS.keyId]: e.keyId, [HEADERS.timestampMs]: e.timestampMs, [HEADERS.nonce]: e.nonce, [HEADERS.signature]: sign(KEY, 'request', path, e, body) };
};

class Host {
  readonly dir = mkdtempSync(join(tmpdir(), 'svc-'));
  readonly store = join(this.dir, 'replay.log');
  readonly worker = join(this.dir, 'worker');
  readonly #children: ChildProcess[] = [];
  #n = 0;
  socket = '';
  output = '';
  constructor(t: TestContext) { t.after(() => { for (const c of this.#children) c.kill('SIGKILL'); rmSync(this.dir, { recursive: true, force: true }); }); }

  async start({ die = null, now = null, hang = false }: { die?: string | null; now?: number | null; hang?: boolean } = {}): Promise<{ ended: Promise<string | null>; kill(): Promise<unknown> }> {
    this.socket = join(this.dir, `s${this.#n++}`);
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CHILD, JSON.stringify({ store: this.store, socket: this.socket, worker: this.worker, die, now, hang })], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.#children.push(child);
    const ended = new Promise<string | null>((resolve) => { child.once('exit', (_code, signal) => resolve(signal)); });
    const ready = new Promise<true>((resolve) => { child.stdout.on('data', (d: Buffer) => { this.output += d; if (String(d).includes('ready')) resolve(true); }); });
    child.stderr.on('data', (d: Buffer) => { this.output += d; });
    if (await Promise.race([ready, ended]) !== true) throw new Error(`it did not start: ${this.output}`);
    return { ended, kill: () => { child.kill('SIGKILL'); return ended; } };
  }
  get asked(): number { return existsSync(this.worker) ? readFileSync(this.worker, 'utf8').length / 'asked\n'.length : 0; }
  send(body: string, path: string = PATHS.request, h = headers(body, path)): Promise<Reply | null> { return post(this.socket, path, h, body); }
}

// Where it dies, how often the worker was asked by then, and what the next process says to the same request.
const PLACES: readonly (readonly [place: string, before: 0 | 1, then: 'answered' | string])[] = [
  ['claimed-before', 0, 'answered'], ['claimed-half', 0, 'answered'],
  // The line may be there although nobody was told. Then the request is taken, and nothing ran.
  ['claimed-written', 0, 'OUTCOME_UNKNOWN'], ['claimed-durable', 0, 'OUTCOME_UNKNOWN'],
  ['dispatch', 1, 'OUTCOME_UNKNOWN'],
  ['settled-before', 1, 'OUTCOME_UNKNOWN'], ['settled-half', 1, 'OUTCOME_UNKNOWN'], ['settled-written', 1, 'ALREADY_COMPLETED'], ['settled-durable', 1, 'ALREADY_COMPLETED'],
  ['response', 1, 'ALREADY_COMPLETED'], ['transmission', 1, 'ALREADY_COMPLETED'],
];

describe('killed and started again', { concurrency: 3 }, () => {
  for (const [place, before, then] of PLACES) it(`at ${place}: the worker is asked once at most`, async (t) => {
    const host = new Host(t), body = request(), h = headers(body, PATHS.request);
    const first = await host.start({ die: place });
    assert.equal(await host.send(body, PATHS.request, h), null, 'nobody got a whole answer');
    assert.equal(await first.ended, 'SIGKILL');
    assert.equal(host.asked, before);

    const second = await host.start();
    // The same message again: its nonce was used, if the line got that far.
    const replayed = (await host.send(body, PATHS.request, h))!;
    if (then !== 'answered') assert.deepEqual([replayed.status, replayed.code], [409, 'REPLAYED']);
    const again = (await host.send(body))!;
    if (then === 'answered') {
      assert.equal(readResponse(again.body, readRequest(body), body).output?.text, ANSWER);
      assert.equal(host.asked, 1);
    } else {
      assert.deepEqual([again.status, again.code, again.signed], [409, then, true]);
      assert.equal(host.asked, before);
    }
    // Other bytes under the same id are still another request, and a new one is served.
    assert.equal((await host.send(request([{ path: '/budget/maxOutputTokens', value: 500 }])))!.code, 'REQUEST_ID_REUSED');
    const other = request([{ path: '/requestId', value: randomUUID() }, { path: '/cancellationId', value: randomUUID() }]), asked = host.asked;
    assert.equal(readResponse((await host.send(other))!.body, readRequest(other), other).status, 'completed');
    assert.equal(host.asked, asked + 1);
    await second.kill();

    // And a third time, because the second start wrote to the file as well.
    await host.start();
    assert.match((await host.send(body))!.code!, /^(ALREADY_COMPLETED|OUTCOME_UNKNOWN)$/);
    assert.equal(host.asked, asked + 1);
  });

  const cancellation = (accountId = 'user-1'): string => JSON.stringify({ contract: 'scenographist.model-service/v1', kind: 'cancellation', cancellationId: readRequest(request()).cancellationId, accountId });

  it('a cancellation that came first still counts, for its own account only', async (t) => {
    const host = new Host(t), first = await host.start({ die: 'response' });
    assert.equal(await host.send(cancellation(), PATHS.cancel), null);
    await first.ended;
    await host.start();
    assert.equal((JSON.parse((await host.send(request()))!.body) as { status: string }).status, 'cancelled');
    assert.equal(host.asked, 0);
    const other = request([{ path: '/caller/accountId', value: 'user-2' }]);
    assert.equal((JSON.parse((await host.send(other))!.body) as { status: string }).status, 'completed');
  });

  it('a cancellation that was not written was not accepted', async (t) => {
    const host = new Host(t), first = await host.start({ die: 'cancelled-before' });
    assert.equal(await host.send(cancellation(), PATHS.cancel), null);
    await first.ended;
    await host.start();
    assert.equal((JSON.parse((await host.send(request()))!.body) as { status: string }).status, 'completed');
  });

  it('killed while the worker is busy: unknown, also after a late cancellation', async (t) => {
    const host = new Host(t), first = await host.start({ hang: true }), call = host.send(request());
    while (host.asked === 0) await new Promise((r) => { setTimeout(r, 10); });
    await first.kill();
    assert.equal(await call, null);
    await host.start();
    assert.equal((await host.send(cancellation(), PATHS.cancel))!.body, '{"accepted":true}');
    assert.equal((await host.send(request()))!.code, 'OUTCOME_UNKNOWN');
    assert.equal(host.asked, 1);
  });

  it('disconnect after dispatch keeps the claim across a real service restart', { timeout: 15_000 }, async (t) => {
    const host = new Host(t), first = await host.start({ hang: true });
    const body = request(), h = headers(body, PATHS.request), stop = new AbortController();
    const lost = post(host.socket, PATHS.request, h, body, stop.signal);
    while (host.asked === 0) await new Promise((r) => { setTimeout(r, 10); });
    stop.abort();
    assert.equal(await lost, null);
    while (!readFileSync(host.store, 'utf8').includes('"event":"settled"')) {
      await new Promise((r) => { setTimeout(r, 10); });
    }
    await first.kill();
    await host.start();
    const sameNonce = await host.send(body, PATHS.request, h), freshNonce = await host.send(body);
    assert.deepEqual([sameNonce?.code, freshNonce?.status, freshNonce?.code, freshNonce?.signed, host.asked], ['REPLAYED', 409, 'OUTCOME_UNKNOWN', true, 1]);
  });

  // A cancellation of a run that has begun is a line of its own, and the end of the run another one.
  for (const place of ['cancelled-before', 'cancelled-half', 'cancelled-written', 'cancelled-durable', 'settled-before', 'settled-half', 'settled-written', 'settled-durable']) it(`killed at ${place} while a running request is cancelled: it never runs again`, async (t) => {
    const host = new Host(t), first = await host.start({ hang: true, die: place }), call = host.send(request());
    while (host.asked === 0) await new Promise((r) => { setTimeout(r, 10); });
    const told = await host.send(cancellation(), PATHS.cancel);
    assert.equal(await first.ended, 'SIGKILL');
    // Whoever cancelled may read "accepted" only when that was written.
    if (place.startsWith('cancelled')) assert.equal(told, null);
    assert.equal(await call, null);
    for (let starts = 0; starts < 2; starts++) {
      const next = await host.start(), again = (await host.send(request()))!;
      // Only a written end tells how it ended. Before that it may have finished, and nobody guesses.
      assert.deepEqual([again.status, again.code, again.signed], [409, /^settled-(written|durable)/.test(place) ? 'ALREADY_CANCELLED' : 'OUTCOME_UNKNOWN', true]);
      assert.equal(host.asked, 1);
      await next.kill();
    }
  });

  it('two accounts with the same ids stay apart after a restart', async (t) => {
    const host = new Host(t), first = await host.start({ die: 'response' });
    await host.send(request());
    await first.ended;
    await host.start();
    const other = request([{ path: '/caller/accountId', value: 'user-2' }]);
    assert.equal((JSON.parse((await host.send(other))!.body) as { status: string }).status, 'completed');
    assert.equal((await host.send(request()))!.code, 'ALREADY_COMPLETED');
    assert.equal(host.asked, 2);
  });

  it('a request that is over does not run after a restart, and neither does one from before the clock went back', async (t) => {
    const host = new Host(t), body = request(), h = headers(body, PATHS.request), first = await host.start();
    assert.equal((await host.send(body, PATHS.request, h))!.status, 200);
    await first.kill();
    const late = START + MAX_LIFETIME_MS + 3 * SKEW_MS, second = await host.start({ now: late });
    assert.equal((await host.send(body, PATHS.request, headers(body, PATHS.request, late)))!.code, 'EXPIRED');
    await second.kill();
    // The clock is where it was at first. The signature would look fresh, and the nonce has been forgotten.
    await host.start({ now: START });
    assert.deepEqual([(await host.send(body, PATHS.request, h))!.status, (await host.send(body))!.status], [401, 401]);
    assert.equal(host.asked, 1);
  });

  it('nothing that was said is in the file or in the output', async (t) => {
    const host = new Host(t), secret = 'canary-7f3a', body = request([{ path: '/caller/accountId', value: `user-${secret}` }, { path: '/caller/sessionId', value: `session-${secret}` }]);
    await host.start();
    assert.equal((await host.send(body))!.status, 200);
    const file = readFileSync(host.store, 'utf8'), r = readRequest(body);
    for (const text of [secret, r.requestId, r.cancellationId, r.context[0]!.text, 'truss', KEY.toString('hex'), KEY.toString('base64'), 'k1"']) assert.ok(!file.includes(text) && !host.output.includes(text), text);
  });
});
