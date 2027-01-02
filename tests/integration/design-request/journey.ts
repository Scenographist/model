// Runs journey.worker.ts in the product's own test Worker, at one commit, against the real service process (#345).
// The product is a throwaway checkout out of Git. Its database, accounts and scene store are local and end with the run.
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HEADERS } from '../../../src/service/contract.ts';
import { needsProduct, product, productRepo } from '../../product/support.ts';
import { accepted, contract } from '../../scene/support.ts';
import { CLIENT } from '../../service/client-modules.ts';
import { cases, KEY } from '../../service/support.ts';
import { Host, type Programs } from './desk.ts';
import { EPOCH, fixture, type GalleryScene, GRANT, NOW } from './gallery.ts';

export interface Step { readonly name: string; readonly status: string; readonly why: string | null }
export interface Journey { readonly passed: boolean; readonly steps: readonly Step[] }
export const completeJourney = (code: number | null, steps: readonly Step[]): boolean =>
  code === 0 && steps.length === 26 && new Set(steps.map((step) => step.name)).size === 26 && steps.every((step) => step.status === 'passed');
/** The places at which the service process ends itself: before and after it takes the request, with a plan, and with a signed answer. */
export const DEATHS = ['claimed-before', 'scored', 'completed-before', 'response'];
/** Longer than the slowest whole run seen, which was about a minute. */
const PATIENCE = 600_000;

/** What is missing here. An empty list means that nothing is made up instead of it. */
export function missingFor(programs: Partial<Programs>, modules: string | undefined): string[] {
  const out: string[] = [];
  if (!programs.python || !existsSync(programs.python)) out.push('SCENO_ML_PYTHON: an interpreter with ml/uv.lock');
  if (!programs.program || !existsSync(programs.program)) out.push('SCENO_NATIVE or native/target/release/sceno-native');
  if ('skip' in needsProduct) out.push(needsProduct.skip as string);
  else if (!product().has(CLIENT)) out.push(`this commit of the product has no ${CLIENT}, so it can't ask the service`);
  if (!modules || !existsSync(join(modules, 'node_modules/vitest/package.json'))) out.push("SCENO_PRODUCT_MODULES: a folder whose node_modules came from this commit's lockfile");
  else if (!('skip' in needsProduct) && readFileSync(join(modules, 'package-lock.json'), 'utf8') !== product().text('package-lock.json')) out.push('SCENO_PRODUCT_MODULES was installed from another lockfile than that of this commit');
  return out;
}

/** The way out of the test Worker: `/v1/…` goes to the service process, and `/test/…` is the product publishing what it knows. */
async function bridge(programs: Programs, path: string): Promise<() => Promise<void>> {
  let host = new Host(programs), last = '';
  const c = await contract();
  const act: Record<string, (body: Record<string, unknown>) => Promise<object>> = {
    '/test/start': async ({ die }) => { await host.remove(); host = new Host(programs); await host.start({ die: die as string }); return {}; },
    '/test/restart': async () => { await host.start(); return {}; },
    '/test/publish': async ({ scene, permission = GRANT, withdrawn = false }) => {
      const s = scene as GalleryScene;
      host.publish({ revision: s.revision, documentSha256: c.digest(accepted(c.readScene(s))), epoch: EPOCH, permission: permission as string | null, withdrawn: withdrawn as boolean }, s);
      return {};
    },
    '/test/last': async () => { const seen = host.observed(last); return { reason: seen.find((x) => x.stage === 'said')?.reason ?? null, seen }; },
  };
  const server = http.createServer((req, res) => {
    void (async () => {
      let body = '';
      for await (const part of req.setEncoding('utf8')) body += String(part);
      const url = req.url ?? '', todo = act[url];
      if (todo) { res.end(JSON.stringify(await todo(JSON.parse(body) as Record<string, unknown>))); return; }
      if (url === '/v1/requests') last = (JSON.parse(body) as { requestId: string }).requestId;
      const headers = Object.fromEntries([...Object.values(HEADERS), 'content-type'].flatMap((h) => (typeof req.headers[h] === 'string' ? [[h, req.headers[h]]] : [])));
      const reply = await host.send({ path: url, headers, body });
      if (!reply) { req.socket.destroy(); return; }
      res.writeHead(reply.status, { [HEADERS.signature]: reply.signature }).end(reply.body);
    })().catch((e: unknown) => { res.writeHead(500).end(String((e as Error).stack)); });
  });
  await new Promise<void>((ok) => { server.listen(path, ok); });
  return async () => { server.closeAllConnections(); server.close(); await host.remove(); };
}

const CONFIG = `import { defineConfig } from "vitest/config";
import { readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { parse, stringify } from "smol-toml";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import path from "node:path";
const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));
const config = parse(readFileSync(path.join(import.meta.dirname, "wrangler.toml"), "utf8"));
// Wrangler treats Workers AI as remote even with remoteBindings disabled.
delete config.ai;
delete config.env;
const configPath = path.join(import.meta.dirname, "wrangler.journey.local.toml");
writeFileSync(configPath, stringify(config), { flag: "wx" });
const MODEL_PROCESS = async (request) => {
  const body = await request.text(), { pathname } = new URL(request.url);
  return new Promise((ok, no) => {
    const r = http.request({ socketPath: process.env.JOURNEY_SOCKET, method: "POST", path: pathname, headers: Object.fromEntries(request.headers), agent: false }, (res) => {
      const parts = [];
      res.on("data", (d) => parts.push(d)).on("end", () => ok(new Response(Buffer.concat(parts), { status: res.statusCode, headers: res.headers })));
    });
    r.on("error", no).end(body);
  });
};
// As in the product's own vitest.config.ts. Nothing is remote, and the only way out is the socket.
// Product setup installs a rejecting run method on this local test binding.
const bindings = { AI: {}, ENVIRONMENT: "test", SESSION_SECRET: "test-secret", STRIPE_SECRET_KEY: "sk_test_not_a_real_key", STRIPE_WEBHOOK_SECRET: "whsec_test_secret", TEST_MIGRATIONS: migrations };
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath }, remoteBindings: false, miniflare: { bindings, serviceBindings: { MODEL_PROCESS } } })],
  resolve: { alias: { "@shared": path.resolve(import.meta.dirname, "shared") } },
  test: { include: ["worker/test/journey.test.ts"], setupFiles: ["worker/test/setup.ts"], testTimeout: 60000, hookTimeout: 60000, maxWorkers: 1 },
});
`;

export async function journey(programs: Programs, modules: string, say: (text: string) => void = () => {}): Promise<Journey> {
  const dir = mkdtempSync(join(tmpdir(), 'journey-')), there = join(dir, 'product'), socket = join(dir, 'bridge');
  let close = async (): Promise<void> => {};
  try {
    mkdirSync(there);
    execFileSync('tar', ['-x', '-C', there], { input: execFileSync('git', ['-C', productRepo, 'archive', product().commit], { maxBuffer: 2 ** 30 }) });
    symlinkSync(join(modules, 'node_modules'), join(there, 'node_modules'));
    writeFileSync(join(there, 'vitest.journey.config.ts'), CONFIG);
    copyFileSync(fileURLToPath(new URL('./journey.worker.ts', import.meta.url)), join(there, 'worker/test/journey.test.ts'));
    const { model } = JSON.parse(cases.request.text) as { model: unknown }, { request, scene } = fixture;
    writeFileSync(join(there, 'worker/test/journey.fixture.json'), JSON.stringify({ request, scene, model, now: NOW, keyHex: KEY.toString('hex'), deaths: DEATHS }));
    close = await bridge(programs, socket);
    const report = join(dir, 'report.json');
    let text = '';
    const child = spawn(process.execPath, [join(there, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'vitest.journey.config.ts', '--reporter=default', '--reporter=json', `--outputFile.json=${report}`], {
      cwd: there, stdio: ['ignore', 'pipe', 'pipe'], timeout: PATIENCE, killSignal: 'SIGKILL',
      // Nothing of this machine goes along, such as an account at a cloud.
      env: { PATH: process.env['PATH'] ?? '', HOME: dir, TMPDIR: dir, CI: '1', NO_COLOR: '1', JOURNEY_SOCKET: socket, WRANGLER_SEND_METRICS: 'false' },
    });
    for (const s of [child.stdout, child.stderr]) s.on('data', (d: Buffer) => { text += String(d); });
    const code = await new Promise<number | null>((ok) => { child.once('close', ok); });
    say(text);
    if (!existsSync(report)) throw new Error(`the product's tests gave no report (${code}): ${text.slice(-3000)}`);
    const { testResults } = JSON.parse(readFileSync(report, 'utf8')) as { testResults: { assertionResults: { title: string; status: string; failureMessages?: string[] }[] }[] };
    const steps = testResults.flatMap((f) => f.assertionResults.map((a) => ({ name: a.title, status: a.status, why: a.failureMessages?.[0]?.slice(0, 600) ?? null })));
    return { passed: completeJourney(code, steps), steps };
  } finally { await close(); rmSync(dir, { recursive: true, force: true }); }
}
