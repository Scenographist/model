import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { installNetworkGuard } from '../../src/net/guard.ts';
import { MAX_BODY_BYTES } from '../../src/service/contract.ts';
import { listen } from '../../src/service/server.ts';
import { PATHS } from '../../src/service/service.ts';
import { ANSWER, request, setup } from './support.ts';

installNetworkGuard('local-only', { relax: true });

function post(target: http.RequestOptions, body: string, headers: Record<string, string>): { answer: Promise<{ status: number; body: string }>; leave(): void } {
  const req = http.request({ ...target, method: 'POST', path: PATHS.request, headers, agent: false });
  const answer = new Promise<{ status: number; body: string }>((resolve, reject) => {
    req.on('error', reject);
    req.on('response', (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (c: string) => { text += c; }).on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
    });
  });
  req.end(body);
  return { answer, leave: () => { req.destroy(); } };
}

test('the same answers come over loopback and over a socket only its owner can open', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'svc-'));
  try {
    for (const endpoint of ['http://127.0.0.1:0', `unix:${join(dir, 's')}`]) {
      const s = await setup(() => `{"answer":${ANSWER}}`), server = await listen(s.service, endpoint), body = request();
      const target = endpoint.startsWith('unix:') ? { socketPath: join(dir, 's') } : { host: '127.0.0.1', port: Number(new URL(server.endpoint).port) };
      if (endpoint.startsWith('unix:')) assert.equal(statSync(join(dir, 's')).mode & 0o777, 0o600);
      const r = await post(target, body, s.headers(body)).answer;
      assert.equal(r.status, 200);
      assert.equal((JSON.parse(r.body) as { output: { text: string } }).output.text, ANSWER);
      assert.equal((await post(target, body, {}).answer).status, 401);
      await server.close();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a closed connection stops the run', async () => {
  const s = await setup(() => [{ hang: 'polite' }]), server = await listen(s.service, 'http://127.0.0.1:0'), body = request();
  const call = post({ host: '127.0.0.1', port: Number(new URL(server.endpoint).port) }, body, s.headers(body));
  call.answer.catch(() => {});
  const until = async (state: string): Promise<void> => { while (s.gateway.state !== state) await new Promise((r) => { setTimeout(r, 5); }); };
  await until('generating');
  call.leave();
  await until('ready');
  await server.close();
});

test('an oversized body is refused, and no open address is accepted', async () => {
  const s = await setup(() => 'x'), server = await listen(s.service, 'http://127.0.0.1:0');
  const r = await post({ host: '127.0.0.1', port: Number(new URL(server.endpoint).port) }, 'x'.repeat(MAX_BODY_BYTES + 1), {}).answer;
  assert.equal(r.status, 413);
  await server.close();
  for (const e of ['http://0.0.0.0:8080', 'http://10.0.0.5:8080', 'http://localhost:8080', 'inproc:fixture']) await assert.rejects(listen(s.service, e), { code: 'ENDPOINT_REFUSED' });
});
