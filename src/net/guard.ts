// A process-wide block on outbound connections. Defence in depth for tests and
// `--offline`: it stops this thread's own sockets, DNS and UDP. It does not
// reach worker threads, child processes or native add-ons, so it is not a sandbox.
import dgram from 'node:dgram';
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

/** `deny-all`: nothing. `local-only`: Unix sockets and the literals 127.0.0.1 and ::1. */
export type NetworkPolicy = 'deny-all' | 'local-only';

export class NetworkDenied extends Error {
  readonly code = 'NETWORK_DENIED';
  constructor(target: string) {
    super(`NETWORK_DENIED: ${target}`);
    this.name = 'NetworkDenied';
  }
}

interface Target { readonly path?: string; readonly host?: string; readonly port?: string }

let policy: NetworkPolicy | null = null;
const denied: string[] = [];

/** What has been refused so far, oldest first. */
export const deniedTargets = (): readonly string[] => [...denied];
export const networkPolicy = (): NetworkPolicy | null => policy;

/** Mirrors the argument forms of net.Socket.prototype.connect, including which values Node treats as a pipe path. */
function targetOf(args: readonly unknown[]): Target {
  const [first, second] = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
  if (first !== null && typeof first === 'object') {
    const o = first as { path?: unknown; host?: unknown; port?: unknown };
    if (typeof o.path === 'string' && o.path !== '') return { path: o.path };
    return { host: typeof o.host === 'string' ? o.host : 'localhost', port: String(o.port) };
  }
  if (typeof first === 'string' && !(Number(first) >= 0)) return { path: first };
  return { host: typeof second === 'string' ? second : 'localhost', port: String(first) };
}

const allowed = (t: Target): boolean => policy === 'local-only' && (t.path !== undefined || t.host === '127.0.0.1' || t.host === '::1');

function refuse(target: string): NetworkDenied {
  denied.push(target);
  return new NetworkDenied(target);
}

/** Installs the guard. Later calls may only tighten the policy, unless `relax` is set (tests). */
export function installNetworkGuard(next: NetworkPolicy, { relax = false }: { relax?: boolean } = {}): void {
  if (policy !== null) {
    if (next === 'local-only' && policy === 'deny-all' && !relax) throw new Error('the network policy cannot be relaxed');
    policy = next;
    return;
  }
  policy = next;

  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]): net.Socket {
    const t = targetOf(args);
    if (allowed(t)) return Reflect.apply(connect, this, args) as net.Socket;
    const error = refuse(t.path === undefined ? `tcp:${t.host}:${t.port}` : `unix:${t.path}`);
    // Fail like a real connection does: still connecting now, then an error once
    // the caller has attached its handlers.
    Reflect.set(this, 'connecting', true);
    process.nextTick(() => this.destroy(error));
    return this;
  } as typeof connect;

  // Names never resolve, under either policy. An address literal needs no
  // query, and net.Server.listen() passes one through lookup().
  type Callback = (error: Error) => void;
  const lookup = dns.lookup as (...args: unknown[]) => void;
  const callbackStyle = (name: string) => (...args: unknown[]): void => {
    if (name === 'lookup' && net.isIP(String(args[0]))) return lookup(...args);
    const cb = args.at(-1);
    const error = refuse(`dns:${name}:${String(args[0])}`);
    if (typeof cb !== 'function') throw error;
    process.nextTick(cb as Callback, error);
  };
  const promiseStyle = (name: string) => (...args: unknown[]): Promise<never> => Promise.reject(refuse(`dns:${name}:${String(args[0])}`));
  const patch = (target: object, make: (name: string) => unknown): void => {
    for (const name of Object.getOwnPropertyNames(target)) {
      if (/^(lookup|lookupService|reverse|resolve\w*)$/.test(name)) Reflect.set(target, name, make(name));
    }
  };
  patch(dns, callbackStyle);
  patch(dns.promises, promiseStyle);
  patch(dns.Resolver.prototype, callbackStyle);
  patch(Object.getPrototypeOf(dns.Resolver.prototype) as object, callbackStyle);
  patch(dns.promises.Resolver.prototype, promiseStyle);
  patch(Object.getPrototypeOf(dns.promises.Resolver.prototype) as object, promiseStyle);

  for (const name of ['send', 'connect', 'bind'] as const) {
    Reflect.set(dgram.Socket.prototype, name, () => { throw refuse(`udp:${name}`); });
  }
  syncBuiltinESMExports();
}
