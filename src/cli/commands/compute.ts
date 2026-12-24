import { parseArgs } from 'node:util';
import { digestJson } from '../../core/digest.ts';
import { Refusal } from '../../core/refusal.ts';
import { ok, refused } from '../../core/result.ts';
import { installNetworkGuard } from '../../net/guard.ts';
import { DECISION_SCHEMA } from '../../production/compute/contract.ts';
import { begin, finish, fixtureCompute, fixtureJob } from '../../testing/synthetic-compute.ts';
import type { Command } from '../command.ts';

const code = (run: () => unknown): string => { try { run(); return 'ACCEPTED'; } catch (e) { if (e instanceof Refusal) return e.code; throw e; } };

const command: Command = {
  summary: 'Replay fake GPU jobs: compute --offline --fixture',
  async run(args) {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { offline: { type: 'boolean' }, fixture: { type: 'boolean' } } });
    if (!values.offline) return refused('OFFLINE_REQUIRED', 'only offline operation is supported; pass --offline');
    if (!values.fixture) return refused('PROVIDER_DISABLED', 'there is no real compute provider; pass --fixture for the synthetic replay');
    installNetworkGuard('deny-all');

    const { clock, compute, digests } = fixtureCompute(['cuda']);
    const first = compute.submit(fixtureJob());
    const again = compute.submit(fixtureJob());
    const a = begin(compute);
    clock.advance(1_500);
    finish(compute, a, digests['fake-cuda']!);
    const { receipt } = compute.collect(first.jobId);
    const admitted = compute.recordDecision({ schema: DECISION_SCHEMA, jobId: first.jobId, receiptDigest: digestJson(receipt), decision: 'admit', reviewer: 'reviewer' });

    const second = compute.submit(fixtureJob({ idempotencyKey: 'fixture-key-2' }));
    const b = begin(compute);
    compute.cancel(second.jobId);
    const late = code(() => finish(compute, b, digests['fake-cuda']!));

    const cpu = fixtureCompute(['cpu']);
    const third = cpu.compute.submit(fixtureJob({ device: { class: 'cuda', minMemoryBytes: 1024, allowCpuFallback: true } }));
    finish(cpu.compute, begin(cpu.compute, 'fake-cpu'), cpu.digests['fake-cpu']!);
    const denied = code(() => compute.submit({ ...fixtureJob({ idempotencyKey: 'fixture-key-3' }), maxCostCents: 1 }));

    return ok({
      fixture: true, fixtureStatus: 'synthetic',
      warnings: ['SYNTHETIC: nothing ran on a GPU; device time comes from a manual clock'],
      data: {
        sameRequestSameJob: first.jobId === again.jobId, admitted, receipt, cancelled: compute.status(second.jobId), lateCompletion: late,
        cpuFallback: cpu.compute.collect(third.jobId).receipt, paidJob: denied, usage: compute.usage(), capabilities: compute.capabilities(),
      },
    });
  },
};

export default command;
