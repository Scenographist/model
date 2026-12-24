import { parseArgs } from 'node:util';
import { describeHost } from '../../bench/hardware/host.ts';
import { available, unavailable } from '../../bench/hardware/observation.ts';
import { buildReceipt, compareWithReference } from '../../bench/hardware/receipt.ts';
import { compareScenarios, HYPOTHETICAL_SCENARIOS, NAMED_SCENARIOS } from '../../bench/hardware/scenarios.ts';
import { ok, refused } from '../../core/result.ts';
import { installNetworkGuard } from '../../net/guard.ts';
import { syntheticHost, syntheticPlan, syntheticResults } from '../../testing/synthetic-bench.ts';
import type { Command } from '../command.ts';

const command: Command = {
  summary: 'Build a synthetic hardware benchmark receipt: bench-hardware --offline --fixture',
  async run(args) {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { offline: { type: 'boolean' }, fixture: { type: 'boolean' } } });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    installNetworkGuard('deny-all');
    if (!values.fixture) {
      return refused('LIVE_BENCHMARK_DISABLED', 'no runtime, model or benchmark run is authorized; pass --fixture for the synthetic harness', { data: { host: describeHost() } });
    }
    const plan = syntheticPlan();
    const receipt = buildReceipt(plan, syntheticHost(), syntheticResults(plan));
    const scenarios = compareScenarios([...NAMED_SCENARIOS, ...HYPOTHETICAL_SCENARIOS], {
      residentWeightsBytes: 16_000_000_000, kvCache: available({ kind: 'full-attention', layers: 48, kvHeads: 8, headDim: 128, bytesPerElement: 2 }),
      contextTokens: 32_768 + plan.outputTokens, concurrency: 2, visionEncoderBytes: available(0), temporaryBuffersBytes: unavailable('not measured'), coResidentBytes: available(0),
    });
    return ok({
      fixture: true, fixtureStatus: 'synthetic',
      warnings: ['SYNTHETIC: every timing is invented to test the harness; no hardware was measured', 'Scenario sizes are hypothetical and support no purchase decision'],
      data: { plan, receipt, comparisons: compareWithReference(plan, receipt), scenarios },
    });
  },
};

export default command;
