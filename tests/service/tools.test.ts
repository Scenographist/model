// The product offers tools with a request. The grant of the model decides whether it may ask for them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NativeAdmission } from '../../src/admission/native-grant.ts';
import { readRequest } from '../../src/service/contract.ts';
import { ModelService, PATHS } from '../../src/service/service.ts';
import { Gateway } from '../../src/runtime/gateway.ts';
import { fixtureBackend } from '../../src/testing/fixture-backend.ts';
import { MACHINE, nativeGrant, SCOPE, syntheticAuthority } from '../../src/testing/synthetic-authority.ts';
import { ANSWER, fresh, KEY, setup } from './support.ts';

test('a tool that the grant does not name is refused before a model runs', async () => {
  const s = await setup(() => ''), { profile } = s.gateway, offered = readRequest(fresh()).tools, now = s.clock.now();
  assert.ok(offered.length > 1);
  for (const [tools, status, code] of [[offered, 'completed', undefined], [offered.slice(1), 'refused', 'TOOL_NOT_GRANTED'], [[], 'refused', 'TOOL_NOT_GRANTED']] as const) {
    let asked = 0;
    const authority = syntheticAuthority(), signed = authority.issue(nativeGrant(profile, { tools, notBefore: now, expiresAt: now + 86_400_000 }));
    const gateway = new Gateway({ profile, clock: s.clock, epoch: () => 1, deviceBytes: 8192, grant: new NativeAdmission({ signed, authority, scope: SCOPE, purpose: 'evaluation', machine: MACHINE, clock: s.clock }), backend: fixtureBackend(profile, { clock: s.clock, respond: () => { asked++; return `{"answer":${ANSWER}}`; } }) });
    await gateway.load();
    const service = new ModelService({ gateway, clock: s.clock, keys: new Map([['k1', KEY]]) }), body = fresh();
    const r = JSON.parse((await service.handle({ method: 'POST', path: PATHS.request, headers: s.headers(body), body })).body) as { status: string; error?: { code: string } };
    assert.deepEqual([r.status, r.error?.code, asked], [status, code, status === 'completed' ? 1 : 0]);
  }
});
