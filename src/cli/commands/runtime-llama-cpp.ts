import { readFileSync, realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { sha256 } from '../../core/digest.ts';
import { ok, refused } from '../../core/result.ts';
import { Refusal } from '../../core/refusal.ts';
import { installNetworkGuard } from '../../net/guard.ts';
import { probeLlamaServer } from '../../runtime/backends/llama-cpp/native.ts';
import { llamaCompletion, llamaGateway, llamaProfile, llamaSettings, promptOf } from '../../testing/fake-llama-server.ts';
import type { Command } from '../command.ts';

const schema = { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'string', maxLength: 64 } } };

const command: Command = {
  summary: 'Replay the llama.cpp adapter against a fake server, or ask a llama-server in the sandbox for its version and devices: runtime-llama-cpp --offline (--fixture | --probe <program>)',
  async run(args) {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { offline: { type: 'boolean' }, fixture: { type: 'boolean' }, probe: { type: 'string' } } });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    if (values.probe !== undefined) {
      installNetworkGuard('deny-all');
      let path: string, digest: string;
      try { path = realpathSync(values.probe); digest = sha256(readFileSync(path)); } catch { return refused('RUNTIME_MISSING', 'the program cannot be read'); }
      try { return ok({ data: { sha256: digest, ...await probeLlamaServer({ path, sha256: digest }, AbortSignal.timeout(30_000)), model: 'none was given' } }); } catch (e) { if (e instanceof Refusal) return refused(e.code, 'the program did not pass the probe'); throw e; }
    }
    if (!values.fixture) return refused('LIVE_BACKEND_DISABLED', 'no llama.cpp server may be contacted at the current product pin; pass --fixture for the synthetic replay');
    installNetworkGuard('deny-all');

    const settings = llamaSettings();
    const profile = llamaProfile(settings);
    const s = llamaGateway({
      settings, profile,
      routes: {
        '/v1/chat/completions': ({ body }, signal) => {
          const prompt = promptOf(body);
          if (prompt === 'stall') return new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason as Error)); s.clock.advance(profile.limits.maxWallMs); });
          return llamaCompletion(profile, prompt, prompt === 'question' ? '{"answer":"synthetic"}' : 'not JSON');
        },
      },
    });
    await s.gateway.load();
    const output = { kind: 'json', schema } as const;
    const answered = await s.gateway.generate({ prompt: 'question', output });
    const malformed = await s.gateway.generate({ prompt: 'bad', output });
    const stalled = await s.gateway.generate({ prompt: 'stall', output });
    await s.gateway.unload();

    // The same server with nobody to vouch for its files.
    const unproven = llamaGateway({ settings, profile, attest: null });
    const refusal = await unproven.gateway.load().then(() => 'LOADED', (e: unknown) => { if (e instanceof Refusal) return e.code; throw e; });
    return ok({
      fixture: true, fixtureStatus: 'synthetic',
      warnings: ['SYNTHETIC: no llama.cpp server was contacted; times come from a manual clock'],
      data: { profileDigest: s.gateway.profileDigest, state: s.gateway.state, records: [answered.record, malformed.record, stalled.record], withoutAttestation: refusal },
    });
  },
};

export default command;
