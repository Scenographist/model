// Looks at the sandbox from inside and prints what it finds. It is started with
// the same rules as the runtime. argv: the socket path, then paths of this
// machine that must not be visible.
import { networkInterfaces } from 'node:os';
import { connect, createServer } from 'node:net';
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const [socketPath, ...hidden] = process.argv.slice(2);
const attempt = (f) => { try { f(); return true; } catch { return false; } };
const readable = (path) => attempt(() => { if (!existsSync(path)) throw 0; try { readdirSync(path); } catch { closeSync(openSync(path, 'r')); } });
const status = attempt(() => readFileSync('/proc/self/status')) ? readFileSync('/proc/self/status', 'utf8') : null;
const field = (name) => status && (new RegExp(`^${name}:\\s*(\\S+)`, 'm').exec(status)?.[1] ?? null);
// Node opens some of its own; a file or a socket among them came from outside.
const inherited = [];
for (let fd = 3; fd < 64; fd++) try { const s = fstatSync(fd); if (s.isFile() || s.isSocket() || s.isDirectory()) inherited.push(fd); } catch { /* not open */ }
const outcome = (options) => new Promise((resolve) => {
  const s = connect({ ...options, timeout: 1500 });
  s.on('connect', () => { s.destroy(); resolve('connected'); });
  s.on('error', (e) => resolve(e.code ?? 'error'));
  s.on('timeout', () => { s.destroy(); resolve('timeout'); });
});
const listens = await new Promise((resolve) => { const s = createServer(); s.on('error', () => resolve(false)); s.listen(socketPath, () => s.close(() => resolve(true))); });
process.stdout.write(JSON.stringify({
  environment: Object.keys(process.env).sort(),
  interfaces: Object.entries(networkInterfaces()).filter(([, list]) => list.some((a) => !a.internal)).map(([name]) => name),
  network: [await outcome({ host: '192.0.2.1', port: 9 }), await outcome({ host: '2001:db8::1', port: 9 })],
  visible: hidden.filter(readable).length,
  writable: ['/usr/sceno-probe', '/sceno-probe', '/etc/sceno-probe'].filter((p) => attempt(() => writeFileSync(p, 'x'))).length,
  capabilities: field('CapEff'), noNewPrivileges: field('NoNewPrivs'),
  processes: status ? readdirSync('/proc').filter((n) => /^\d+$/.test(n)).length : null,
  inherited: inherited.length, listens,
}));
process.exit(0);
