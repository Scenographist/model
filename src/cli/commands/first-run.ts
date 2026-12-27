import { readFileSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ok, refused } from '../../core/result.ts';
import { checkFirstRun, EMPTY_PLAN } from '../../evaluation/commissioning/first-run.ts';
import { installNetworkGuard } from '../../net/guard.ts';
import { discoverHost } from '../../runtime/supervisor/capability.ts';
import { rehearseLifecycle } from '../../testing/no-weight-lifecycle.ts';
import type { Command } from '../command.ts';

const MAX_BYTES = 262_144;

const command: Command = {
  summary: 'Check the plan for a first real run, which is BLOCKED: first-run --offline [--plan <file>] | --offline --fixture',
  async run(args) {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { offline: { type: 'boolean' }, fixture: { type: 'boolean' }, plan: { type: 'string' } } });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    if (values.fixture && values.plan !== undefined) return refused('BAD_ARGUMENTS', '--fixture and --plan cannot be combined');
    installNetworkGuard('local-only');
    if (values.fixture) {
      const lifecycle = await rehearseLifecycle(), more = { fixture: true, fixtureStatus: 'synthetic', warnings: ['SYNTHETIC: real processes with no model in them', 'LIVE STATUS: BLOCKED'], data: { lifecycle } } as const;
      return lifecycle.passed ? ok(more) : refused('REHEARSAL_FAILED', 'a step did not end as it must', more);
    }
    let plan: unknown = EMPTY_PLAN;
    if (values.plan !== undefined) {
      try { if (!statSync(values.plan).isFile() || statSync(values.plan).size > MAX_BYTES) throw new Error('too large'); plan = JSON.parse(readFileSync(values.plan, 'utf8')); } catch { return refused('PLAN_UNREADABLE', 'the plan is not a small JSON file'); }
    }
    const host = discoverHost(), result = checkFirstRun(plan, host);
    return refused('BLOCKED', `${result.open.length} parts are undecided, ${result.problems.length} problems, ${result.gates.length} gates are closed`, { data: { result, empty: EMPTY_PLAN, here: { fingerprint: host.fingerprint, productFingerprint: host.productFingerprint, freeBytes: host.freeBytes } } });
  },
};

export default command;
