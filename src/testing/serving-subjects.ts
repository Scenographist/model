// The three runtimes as subjects of the serving benchmark, each as a real
// confined process over a stand-in. Their times say how fast this harness is,
// and nothing about a model.
import type { ServingSession, ServingSubject } from '../bench/hardware/serving.ts';
import type { RuntimeProfile } from '../runtime/profile.ts';
import type { SupervisedBackend } from '../runtime/supervisor/backend.ts';
import type { Supervisor } from '../runtime/supervisor/process.ts';
import type { Gateway } from '../runtime/gateway.ts';
import { llamaRig } from './native-llama.ts';
import { mlxRig } from './native-mlx.ts';
import { vllmRig } from './native-vllm.ts';

const limits: RuntimeProfile['limits'] = { maxOutputTokens: 16, maxWallMs: 10_000, maxResponseBytes: 65_536, loadMs: 30_000, unloadMs: 10_000 };
const session = (gateways: readonly Gateway[], process: () => SupervisedBackend['process'], supervisor: Supervisor, grantDigest: string | null): ServingSession => ({ gateways, grantDigest, launchDigest: () => supervisor.receipts.at(-1)?.launchDigest ?? null, peakBytes: () => process()?.peakBytes ?? null });
const one = (concurrency: number) => (concurrency === 1 ? null : { state: 'unsupported', reason: 'this runtime answers one request at a time here' } as const);

export const servingStandIns = (mode = 'good'): readonly ServingSubject[] => [
  { id: 'llama.cpp-stand-in', runtime: 'llama.cpp', device: 'cpu', open: (contextTokens, concurrency) => one(concurrency) ?? (() => { const r = llamaRig({ mode, contextTokens, name: 'bench-llama', profile: { limits } }); return session([r.gateway], () => r.backend.process, r.supervisor, r.grantDigest); })() },
  { id: 'mlx-stand-in', runtime: 'mlx-lm', device: 'metal', open: (contextTokens, concurrency) => one(concurrency) ?? (() => { const r = mlxRig({ mode, contextTokens, name: 'bench-mlx', profile: { limits } }); return session([r.gateway], () => r.backend.process, r.supervisor, r.grantDigest); })() },
  { id: 'vllm-stand-in', runtime: 'vllm', device: 'cuda:0', open: (contextTokens, concurrency) => { const r = vllmRig({ mode, contextTokens, name: 'bench-vllm', batch: { sequences: concurrency }, profile: { limits } }); return session(r.gateways, () => r.vllm.process, r.supervisor, r.grantDigest); } },
];
