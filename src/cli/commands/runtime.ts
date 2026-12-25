import { parseArgs } from 'node:util';
import { ManualClock } from '../../core/clock.ts';
import { digestJson } from '../../core/digest.ts';
import { ok, refused } from '../../core/result.ts';
import { installNetworkGuard } from '../../net/guard.ts';
import { Gateway } from '../../runtime/gateway.ts';
import { fixtureBackend, fixtureGrant, fixtureProfile } from '../../testing/fixture-backend.ts';
import type { Command } from '../command.ts';

const answerSchema = {
  type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'string', maxLength: 64 } },
};

const runtime: Command = {
  summary: 'Replay the gateway lifecycle: runtime --offline --fixture',
  async run(args) {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { offline: { type: 'boolean' }, fixture: { type: 'boolean' } } });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    if (!values.fixture) return refused('REAL_MODEL_DISABLED', 'no real model can run at the current product pin; pass --fixture for the synthetic replay');
    installNetworkGuard('deny-all');

    const clock = new ManualClock();
    const profile = fixtureProfile();
    const backend = fixtureBackend(profile, {
      clock,
      respond: ({ prompt }) => (prompt === 'stall' ? [{ work: 2000 }, { hang: 'polite' }] : [{ work: 25 }, { text: '{"answer":' }, { text: '"synthetic"}' }]),
    });
    const gateway = new Gateway({ profile, backend, grant: fixtureGrant(digestJson(profile), clock.now()), epoch: () => 1, deviceBytes: 8192, clock });
    await gateway.load();
    const answered = await gateway.generate({ prompt: 'question', output: { kind: 'json', schema: answerSchema } });
    const stalled = await gateway.generate({ prompt: 'stall', output: { kind: 'text' } });
    await gateway.unload();
    return ok({
      fixture: true, fixtureStatus: 'synthetic',
      warnings: ['SYNTHETIC: no model ran; times come from a manual clock'],
      data: { profileDigest: gateway.profileDigest, history: gateway.history, records: [answered.record, stalled.record] },
    });
  },
};

export default runtime;
