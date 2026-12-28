import { parseArgs } from 'node:util';
import { ok, refused } from '../../core/result.ts';
import { Refusal } from '../../core/refusal.ts';
import { installNetworkGuard } from '../../net/guard.ts';
import { REVIEWED_AUTHORITY } from '../../runtime/activation.ts';
import { discoverHost } from '../../runtime/supervisor/capability.ts';
import { workerRig } from '../../testing/native-worker.ts';
import type { Command } from '../command.ts';

const command: Command = {
  summary: 'Show what this machine could run, and run the no-weight worker as a confined process: native --offline [--fixture]',
  async run(args) {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { offline: { type: 'boolean' }, fixture: { type: 'boolean' } } });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    installNetworkGuard('local-only');
    const host = discoverHost();
    const models = { reviewedAuthority: REVIEWED_AUTHORITY, realModels: 'refused' };
    if (!values.fixture) return ok({ data: { host, models } });

    const r = workerRig();
    let outcome: string;
    try {
      await r.gateway.load();
      const a = await r.gateway.generate({ prompt: 'a synthetic question', output: { kind: 'text' } });
      outcome = a.ok ? 'OK' : a.code;
    } catch (error) { if (!(error instanceof Refusal)) throw error; outcome = error.code; }
    await r.gateway.unload();
    const data = { host, models, worker: { outcome, state: r.gateway.state, receipts: r.supervisor.receipts } };
    const warnings = ['SYNTHETIC: a real process ran, with no model in it; its answer comes from a hash'];
    if (outcome !== 'OK') return refused(outcome, 'the no-weight worker did not run', { fixture: true, fixtureStatus: 'synthetic', data });
    return ok({ fixture: true, fixtureStatus: 'synthetic', warnings, data });
  },
};

export default command;
