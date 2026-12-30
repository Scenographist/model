// The same request through the product's own command rail: its client of the model service, its reading of the answer and
// its plan of commands, taken from Git. The connection is a Unix socket to the service process. Nothing is written anywhere:
// the route, the database and the Durable Object behind the rail did not run.
import { digestJson } from '../../../src/core/digest.ts';
import type { MoveOp } from '../../../src/service/edit-planner.ts';
import { PATHS } from '../../../src/service/service.ts';
import { HEADERS } from '../../../src/service/contract.ts';
import { needsProduct, product } from '../../product/support.ts';
import { accepted, contract } from '../../scene/support.ts';
import { CLIENT, clientModules } from '../../service/client-modules.ts';
import { cases, KEY } from '../../service/support.ts';
import { Desk, Host, type Message, type Programs, type Reply } from './desk.ts';
import { ACCOUNT, fixture, type GalleryScene, NOW } from './gallery.ts';

export interface RailCase { readonly id: string; readonly status: number; readonly code: string | null; readonly previews: number; readonly cancelled: boolean }
export interface Rail { readonly candidateId: string; readonly ops: readonly MoveOp[]; readonly looked: number; readonly row: { readonly tool: string; readonly credits: number; readonly changes: readonly { field: string; before: unknown; after: unknown }[] }; readonly content: { readonly before: string; readonly applied: string; readonly undone: string }; readonly cases: readonly RailCase[] }
/** Without a product to look at, nobody can say that it has one. */
export const hasRail = (): boolean => !('skip' in needsProduct) && product().has(CLIENT);

interface Row { kind: string; tool: string; op: MoveOp | null; credits: number; changes: Rail['row']['changes'][number][] }
interface Service { fetch(r: Request): Promise<Response>; keyId: string; key: Uint8Array; model: unknown; accepts: string; budget: object }
interface Client {
  firstPartyCommandModel(s: Service): (env: unknown, input: object, run: object) => Promise<unknown>;
  firstPartyBreakdownModel(s: Service): (env: unknown, input: object, run: object) => Promise<unknown>;
}
interface Commands {
  planCommands(scene: unknown, calls: unknown[], ambiguity: unknown, context: object): { rows: Row[]; discarded: number }; modelTools(): object[];
  modelOutputSchema: { parse(v: unknown): { calls: unknown[]; ambiguity?: unknown } };
}
/** `code` is what the service said to nobody but its observer: the product shows one sentence for all of it. */
interface Asked { readonly status: number; readonly rows: readonly Row[]; readonly paths: readonly string[]; readonly code: string | null; readonly requestId: string }
interface Over { readonly sentence?: string; readonly project?: string; readonly service?: Partial<Service>; readonly change?: (r: Reply) => Reply; readonly signal?: AbortSignal; /** The world after the rail read the scene, before the service does. */ readonly between?: (d: Desk) => void; readonly after?: (d: Desk) => void }

let made: ReturnType<typeof clientModules> | null = null;
const load = <T>(path: string): Promise<T> => (made ??= clientModules()).load<T>(path);
const model = (JSON.parse(cases.request.text) as { model: unknown }).model;
/** The client asks for the time itself. The replay stands still, so it gets that time, and only while it asks. */
async function at<T>(ms: number, act: () => Promise<T>): Promise<T> { const real = Date.now; Date.now = () => ms; try { return await act(); } finally { Date.now = real; } }

async function ask(host: Host, desk: Desk, over: Over = {}): Promise<Asked> {
  const [{ firstPartyCommandModel }, rail, tools] = [await load<Client>(CLIENT), await load<Commands>('worker/services/sceneCommands.ts'), await load<{ sceneListing(o: unknown): object[] }>('shared/scene-tools.ts')];
  const { scene } = desk, paths: string[] = [];
  let requestId = '';
  const code = (): string | null => host.observed(requestId).find((s) => s.stage === 'said')?.reason ?? null;
  const service: Service = {
    keyId: 'k1', key: KEY, model, accepts: 'fixture', budget: { maxInputTokens: 32_000, maxOutputTokens: 512, maxWallMs: 30_000, maxMemoryBytes: 8192 },
    fetch: async (r) => {
      const path = new URL(r.url).pathname, body = await r.text();
      paths.push(path);
      if (path === PATHS.request) requestId = (JSON.parse(body) as { requestId: string }).requestId;
      const reply = await host.send({ path, body, headers: Object.fromEntries(r.headers) } satisfies Message, r.signal);
      if (!reply) throw new Error('the connection ended');
      const { status, body: text, signature } = over.change ? over.change(reply) : reply;
      return new Response(text, { status, headers: { [HEADERS.signature]: signature } });
    }, ...over.service,
  };
  const input = { instruction: over.sentence ?? fixture.request.text, mentions: [], scene: { discipline: scene.discipline, bounds: scene.bounds, structureLocked: false, objects: tools.sceneListing(scene.objects) }, tools: rail.modelTools() };
  const run = { userId: ACCOUNT, sceneId: scene.id, projectId: over.project ?? fixture.scene.project, baseRevision: scene.revision, ...(over.signal && { signal: over.signal }) };
  over.between?.(desk);
  await desk.publish(host);
  try {
    const said = rail.modelOutputSchema.parse(await at(NOW, () => firstPartyCommandModel(service)({}, input, run)));
    over.after?.(desk);
    // A price is only needed for a new picture, and nobody asked for one.
    const { rows, discarded } = rail.planCommands(accepted((await contract()).readScene(desk.scene)), said.calls, said.ambiguity ?? null, { regenerateCredits: () => { throw new Error('nothing here has a price'); } });
    if (discarded) throw new Error('the rail threw a call away');
    return { status: 200, rows, requestId, paths, code: code() };
  } catch (error) {
    const { status } = error as { status?: number };
    if (typeof status !== 'number') throw error;
    return { status, rows: [], requestId, paths, code: code() };
  }
}

/** Every way in which the rail may show nothing. */
async function refusals(programs: Programs, host: Host): Promise<RailCase[]> {
  const change = (f: (s: GalleryScene) => void) => (d: Desk): void => { d.edit(f); };
  const lying = (lie: 'place' | 'object') => async (d: Desk): Promise<Asked> => { const own = new Host(programs); try { await own.start({ lie }); return await ask(own, d); } finally { await own.remove(); } };
  const acts: Record<string, (d: Desk) => Promise<Asked>> = {
    'another-sentence': (d) => ask(host, d, { sentence: 'Make it feel lighter.' }), foreign: (d) => ask(host, d, { project: 'project-2' }),
    stale: (d) => ask(host, d, { between: change((s) => { s.revision++; }) }), 'stale-content': (d) => ask(host, d, { between: change((s) => { (s.objects.find((o) => o.id === 'case')!['position'] as { x: number }).x = 5.6; }) }),
    withdrawn: (d) => ask(host, d, { between: (x) => { x.withdrawn = true; } }), 'rights-gone': (d) => ask(host, d, { between: (x) => { x.permission = null; } }),
    'other-place': lying('place'), 'other-object': lying('object'),
    corrupted: (d) => ask(host, d, { change: (r) => ({ ...r, body: r.body.replace('"completed"', '"Completed"') }) }), unsigned: (d) => ask(host, d, { change: (r) => ({ ...r, signature: '' }) }),
    'a-script': (d) => ask(host, d, { service: { accepts: 'model' } }), 'other-key': (d) => ask(host, d, { service: { key: new Uint8Array(32) } }),
    gone: async (d) => {
      const stop = new AbortController(), before = host.asked(), waiting = setInterval(() => { if (host.asked() > before) { clearInterval(waiting); stop.abort(); } }, 2);
      const r = await ask(host, d, { signal: stop.signal }).finally(() => { clearInterval(waiting); });
      // The service has one place, and it is free again when it says so. The planner may not go on for nobody.
      for (let i = 0; i < 500; i++) { const end = host.observed(r.requestId).find((s) => s.stage === 'said'); if (end) return { ...r, code: end.reason ?? null }; await new Promise((f) => { setTimeout(f, 10); }); }
      return { ...r, code: 'STILL_BUSY' };
    },
    'locked-after': (d) => ask(host, d, { after: change((s) => { s.objects.find((o) => o.id === 'case')!['locked'] = true; }) }),
  };
  if (Object.keys(acts).sort().join() !== fixture.rail.cases.map((c) => c.id).sort().join()) throw new Error('the cases of the rail are not those of the fixture');
  const out: RailCase[] = [];
  for (const { id } of fixture.rail.cases) {
    const r = await acts[id]!(new Desk()), shown = r.rows.filter((x) => x.kind === 'operation').length;
    out.push({ id, status: r.status, code: r.status === 200 ? r.rows.map((x) => x.kind).join() : r.code, previews: shown, cancelled: r.paths.includes(PATHS.cancel) });
  }
  return out;
}

/** The v1 client must refuse an image before dispatching any work. The image bytes are a synthetic placeholder. */
export async function refusesImageBeforeDispatch(): Promise<boolean> {
  const { firstPartyBreakdownModel } = await load<Client>(CLIENT);
  let dispatches = 0;
  const client = firstPartyBreakdownModel({
    keyId: 'k1', key: KEY, model, accepts: 'fixture', budget: {},
    fetch: async () => { dispatches++; throw new Error('an unsupported image was dispatched'); },
  });
  try {
    await client({}, { projectId: fixture.scene.project, brief: fixture.request.text, discipline: 'exhibition', fixedDimensions: [] },
      { accountId: ACCOUNT, images: [{ mediaType: 'image/png', data: '' }] });
    return false;
  } catch (error) {
    return (error as { status?: number }).status === 503 && dispatches === 0;
  }
}

/** The request that has to work, then every one that must not, then the first once more. */
export async function rail(programs: Programs): Promise<Rail> {
  const host = new Host(programs);
  try {
    await host.start();
    const one = await works(host), cases = await refusals(programs, host), again = await works(host);
    if (digestJson(one) !== digestJson(again)) throw new Error('the rail gave another edit the second time');
    return { ...one, cases };
  } finally { await host.remove(); }
}
async function works(host: Host): Promise<Omit<Rail, 'cases'>> {
  const desk = new Desk(), { status, rows, requestId, code } = await ask(host, desk), [row, ...rest] = rows;
  if (status !== 200 || rest.length || row?.kind !== 'operation' || !row.op) throw new Error(`the rail shows no edit: ${status} ${code} ${JSON.stringify(rows)}`);
  const ops = [row.op], ids = await (await contract()).modules.load<{ candidateId(ops: unknown[]): Promise<string> }>('shared/ranker/spec.ts'), { before, applied, undone } = await desk.tryOut({ ops, asked: { metres: fixture.request.metres } });
  const looked = host.observed(requestId).find((s) => s.stage === 'said')?.tools ?? 0;
  return { candidateId: await ids.candidateId(ops), ops, looked, row: { tool: row.tool, credits: row.credits, changes: row.changes }, content: { before, applied, undone } };
}
