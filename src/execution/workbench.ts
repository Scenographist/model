import type { Lease, Supervisor } from '../orchestration/index.ts';
import type { ProductModules } from '../policy/index.ts';
import { git } from '../policy/repository.ts';

interface Broker {
  handle(request: unknown): { allowed: true; result: unknown } | { allowed: false; reason: string };
  readonly log: readonly { readonly hash: string }[];
  close(): void;
}
interface Exec {
  createBroker(o: { root: string; policy: object; identity: string; clock?: () => string }): Broker;
  patchOf(dir: string, sha: string): { bytes: Buffer; digest: string };
  verifyAudit(log: readonly unknown[]): number;
}
export type WorkbenchAnswer = { readonly allowed: true; readonly result: unknown } | { readonly allowed: false; readonly reason: string };

/**
 * The writer's only way into its worktree: the product's audited broker, with
 * the lease, tool, path and budget checked before each request. It has no way
 * to run a command. Tests run through Engineering, from patches.
 */
export class Workbench {
  readonly #broker: Broker;
  readonly #exec: Exec;
  readonly #supervisor: Supervisor;
  readonly #lease: Lease;
  readonly #dir: string;
  #from: string;

  private constructor(exec: Exec, supervisor: Supervisor, lease: Lease, dir: string, writable: readonly string[], now: () => string) {
    this.#exec = exec;
    this.#supervisor = supervisor;
    this.#lease = lease;
    this.#dir = dir;
    this.#from = git(dir, ['rev-parse', 'HEAD']).stdout.toString('utf8').trim();
    this.#broker = exec.createBroker({ root: dir, identity: lease.agentId, clock: now, policy: { schema: 'sceno.intelligence.controlled-exec/v1', kind: 'policy', write: [...writable], deny: [], commands: {}, network: { mode: 'none', require: true } } });
  }

  static async open(product: ProductModules, supervisor: Supervisor, lease: Lease, repository: string, writable: readonly string[], now: () => string): Promise<Workbench | { readonly refused: string }> {
    const exec = await product.load<Exec>('scripts/intelligence/controlled-exec.mjs');
    const tree = supervisor.worktree(lease, repository);
    return tree.granted ? new Workbench(exec, supervisor, lease, tree.dir, writable, now) : { refused: tree.reason };
  }

  handle(request: { readonly tool?: unknown; readonly args?: { readonly path?: unknown } }): WorkbenchAnswer {
    const { tool, args } = request ?? {};
    if (tool !== 'read' && tool !== 'list' && tool !== 'write') return { allowed: false, reason: 'unknown-tool' };
    const ok = tool === 'write' ? this.#supervisor.use(this.#lease, 'propose_patch', { paths: [String(args?.path)] }) : this.#supervisor.use(this.#lease, 'read_repo');
    return ok.granted ? this.#broker.handle(request) : { allowed: false, reason: ok.reason };
  }

  /**
   * What changed since the last call, or since the base, as binary-safe bytes.
   * Take the regression test first and the fix second, and they are two patches.
   */
  take(): { readonly bytes: Buffer; readonly digest: string } | { readonly refused: string } {
    const ok = this.#supervisor.fence(this.#lease);
    if (!ok.granted) return { refused: ok.reason };
    try {
      const patch = this.#exec.patchOf(this.#dir, this.#from);
      this.#from = git(this.#dir, ['write-tree']).stdout.toString('utf8').trim();
      return patch;
    } catch {
      return { refused: 'no-usable-change' };
    }
  }

  get audit(): { readonly entries: number; readonly intact: boolean; readonly head: string | null } {
    const { log } = this.#broker;
    return { entries: log.length, intact: this.#exec.verifyAudit(log) === -1, head: log.at(-1)?.hash ?? null };
  }

  close(): void {
    this.#broker.close();
  }
}
