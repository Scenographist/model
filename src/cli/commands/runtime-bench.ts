import { parseArgs } from 'node:util';
import { nativeSubjects } from '../../bench/hardware/native-subjects.ts';
import { compareRuntimes, runServing, SERVING_PLAN } from '../../bench/hardware/serving.ts';
import { ok, refused } from '../../core/result.ts';
import { installNetworkGuard } from '../../net/guard.ts';
import { discoverHost } from '../../runtime/supervisor/capability.ts';
import { servingStandIns } from '../../testing/serving-subjects.ts';
import type { Command } from '../command.ts';

const command: Command = {
  summary: 'Show for every runtime, context and load whether it can be measured here, or measure the stand-ins: runtime-bench --offline [--fixture]',
  async run(args) {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { offline: { type: 'boolean' }, fixture: { type: 'boolean' } } });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    installNetworkGuard('local-only');
    const host = discoverHost();
    if (!values.fixture) return ok({ data: { receipt: await runServing(nativeSubjects(host), SERVING_PLAN, host.fingerprint) } });
    const receipt = await runServing(servingStandIns(), { ...SERVING_PLAN, outputTokens: 16, repetitions: 5, cancellations: 1 }, host.fingerprint);
    return ok({ fixture: true, fixtureStatus: 'synthetic', warnings: ['SYNTHETIC: real processes ran, with no model in them; the times say nothing about a runtime'], data: { receipt, comparisons: compareRuntimes(receipt) } });
  },
};

export default command;
