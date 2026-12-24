import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { systemClock } from '../../core/clock.ts';
import { ok, refused } from '../../core/result.ts';
import { livePreflight } from '../../evaluation/commissioning/preflight.ts';
import { STOP_PLAN } from '../../evaluation/commissioning/stop-plan.ts';
import { installNetworkGuard } from '../../net/guard.ts';
import { materialize } from '../../product/materialize.ts';
import { PRODUCT_SHA } from '../../product/pin.ts';
import { llamaCppBackend } from '../../runtime/backends/llama-cpp/backend.ts';
import { socketTransport } from '../../runtime/transport.ts';
import { FAKE_BUILD, llamaSettings } from '../../testing/fake-llama-server.ts';
import { commissioningProfile, runScenario, SCENARIOS } from '../../testing/synthetic-commissioning.ts';
import type { Command } from '../command.ts';
import { productPath } from '../local-config.ts';

const ADMISSION = 'schemas/intelligence/admission.v1.schema.json';

/** What the pinned admission contract can be about. */
function subjectKinds(product: string): readonly string[] {
  const files = materialize(product, PRODUCT_SHA, [ADMISSION]);
  try {
    const schema = JSON.parse(readFileSync(join(files.dir, ADMISSION), 'utf8')) as { properties?: { subject?: { properties?: { kind?: { enum?: unknown } } } } };
    const kinds = schema.properties?.subject?.properties?.kind?.enum;
    return Array.isArray(kinds) ? kinds.map(String) : [];
  } finally { files.dispose(); }
}

const command: Command = {
  summary: 'Preflight for a first real run, which is BLOCKED: commissioning --offline [--product <path>] | --offline --fixture',
  async run(args, context) {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { offline: { type: 'boolean' }, fixture: { type: 'boolean' }, product: { type: 'string' } } });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    if (values.fixture && values.product !== undefined) return refused('BAD_ARGUMENTS', '--fixture and --product cannot be combined');
    installNetworkGuard('deny-all');

    // The shape a real run would have: a GGUF file behind a loopback server. Nothing is contacted.
    const profile = { ...commissioningProfile(), format: 'gguf' as const };
    const backend = llamaCppBackend({ transport: socketTransport(profile.endpoint), settings: llamaSettings(), buildInfo: FAKE_BUILD, attest: null, clock: systemClock });
    const product = values.fixture ? null : productPath(values.product, context);
    const kinds = product === null ? null : subjectKinds(product);
    const live = livePreflight(profile, backend, kinds);
    if (!values.fixture) return refused('BLOCKED', `${live.missing.length} of ${live.items.length} preflight items are missing`, { productSha: PRODUCT_SHA, data: { live, admissionSubjectKinds: kinds } });

    const rehearsals = [];
    for (const scenario of SCENARIOS) rehearsals.push({ scenario, ...await runScenario(scenario) });
    const after = livePreflight(profile, backend, kinds);
    return ok({
      productSha: PRODUCT_SHA, fixture: true, fixtureStatus: 'synthetic',
      warnings: ['SYNTHETIC: approvals, server and answers are made up', `LIVE STATUS: ${after.status}`],
      data: { live: { status: after.status, eligible: after.eligible, missing: after.missing, unchangedByRehearsal: after.digest === live.digest }, rehearsals, stopPlan: STOP_PLAN },
    });
  },
};

export default command;
