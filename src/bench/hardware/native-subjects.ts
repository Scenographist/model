// What the three runtimes could be measured on here and now, with no model.
// Without an admitted one, a runtime that this machine supports is `blocked`.
import { REVIEWED_AUTHORITY } from '../../runtime/activation.ts';
import { checkCuda } from '../../runtime/backends/vllm/native.ts';
import type { HostCapability } from '../../runtime/supervisor/capability.ts';
import { Refusal } from '../../core/refusal.ts';
import type { ServingSubject } from './serving.ts';

type Answer = { readonly state: 'unsupported' | 'blocked'; readonly reason: string };
const BLOCKED: Answer = { state: 'blocked', reason: REVIEWED_AUTHORITY === null ? 'REAL_MODEL_DISABLED: the authority that could admit a model was not reviewed' : 'ADMISSION_MISSING: no model is admitted for this machine' };
const never = (reason: string): Answer => ({ state: 'unsupported', reason });

export function nativeSubjects(host: HostCapability): readonly ServingSubject[] {
  const subject = (runtime: string, device: string, hardware: string | null, lanes: number): ServingSubject => ({
    id: `${runtime}@${device}`, runtime, device,
    open: (_context, concurrency) => (hardware !== null ? never(hardware) : concurrency > lanes ? never(`${runtime} answers one request at a time here`) : host.sandbox.name === null || host.sandbox.missing.length ? { state: 'blocked', reason: 'ISOLATION_UNAVAILABLE: there is no working sandbox' } : BLOCKED),
  });
  const cuda = (device: string): string | null => { try { checkCuda(host, device); return null; } catch (e) { if (e instanceof Refusal) return e.message; throw e; } };
  const apple = host.apple.state === 'available' ? null : host.apple.reason, gpu = host.gpus.state === 'available' ? null : host.gpus.reason;
  return [
    subject('llama.cpp', 'cpu', host.system === 'linux' || host.system === 'darwin' ? null : 'no sandbox is known for this system', 1),
    subject('llama.cpp', 'metal', apple, 1), subject('llama.cpp', 'cuda:0', gpu, 1), subject('mlx-lm', 'metal', apple, 1), subject('vllm', 'cuda:0', cuda('cuda:0'), 2),
  ];
}
