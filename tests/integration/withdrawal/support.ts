/**
 * The whole way from a file to a memory note, with the real programs (#293):
 *
 *   file ─► sceno-index ─► chunk ─► projection ─► Python vectors ─► sceno-retrieval ─► result ─┐
 *        └► claim ─► projection ─► scene context ─► Python planner ─► proposal ────────────────┴► tool receipt ─► note
 *
 * All data is made up. The encoder counts words and the planner is a script, so this shows what is given out and
 * nothing about quality. Each step is written into the lineage, and nothing leaves a step that is not live there.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ManualClock } from '../../../src/core/clock.ts';
import { NativeIndex, NativeIndexProcess } from '../../../src/index/native.ts';
import { MemoryReader } from '../../../src/memory/reader.ts';
import { recordId } from '../../../src/memory/records.ts';
import { NativeDesk, searchAdapter } from '../../../src/orchestration/index.ts';
import { digestOf, sha256 } from '../../../src/research/canonical.ts';
import { Lineage, type LineageNode, type LineageOptions, type LineagePurpose, type NewNode, type Origin, type Stage } from '../../../src/research/lineage.ts';
import { entitlementsFrom, PERMISSIONS, recordsFrom, type FilePermission, type Permissions } from '../../../src/research/permissions.ts';
import { claimCandidates, project, ProjectionGate, type Candidate, type Projection } from '../../../src/research/projection.ts';
import { reconcile } from '../../../src/research/reconcile.ts';
import { symbolChunks } from '../../../src/retrieval/corpus.ts';
import { NativeRetrieval, startRetrieval } from '../../../src/retrieval/native.ts';
import { sceneContext, type ContextPorts } from '../../../src/scene/context/index.ts';
import { ask as question, FakeAuthority, repair } from '../../memory/fixtures.ts';
import { SyntheticRepo } from '../../product/support.ts';
import { COLUMNS, manifest, reader, syntheticRow, tsv } from '../../research/fixtures.ts';
import { exhibition, records } from '../../scene/graph/support.ts';
import type { SourceRecords } from '../../../src/scene/graph/types.ts';
import { assistant, everything } from '../../scene/query/support.ts';

const at = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const python = process.env.SCENO_ML_PYTHON, indexer = process.env.SCENO_INDEX_BIN ?? at('native/target/release/sceno-index'), searcher = process.env.SCENO_RETRIEVAL_BIN ?? at('native/target/release/sceno-retrieval');
/** What is missing here. The command of docs/withdrawal.md fails for any of it, a plain test run says that it is blocked. */
const absent = [...(process.env.SCENO_PRODUCT_PATH && existsSync(process.env.SCENO_PRODUCT_PATH) ? [] : ['set SCENO_PRODUCT_PATH to a product checkout at the locked revision']), ...(python ? [] : ['set SCENO_ML_PYTHON to an interpreter with the packages of ml/uv.lock']), ...([indexer, searcher].every(existsSync) ? [] : ['build native/ first (cargo build --release)'])];
if (absent.length && process.env.SCENO_WITHDRAWAL_STRICT) throw new Error(`a program of the chain is missing: ${absent.join('; ')}`);
export const needsAll = absent.length ? { skip: `blocked: ${absent[0]}` } : {};

export const NOW = Date.parse('2026-12-27T12:00:00Z');
export type Said = Record<string, unknown>;
/** The real worker. `on` answers what it asks while it works. */
export function worker() {
  const child = spawn(python!, ['-m', 'tests.ingest.worker'], { cwd: at('ml'), stdio: ['pipe', 'pipe', 'inherit'] }), lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  child.stdin.on('error', () => {});
  const talk = async (message: Said, on: (asked: Said) => Said): Promise<Said> => {
    child.stdin.write(`${JSON.stringify(message)}\n`);
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw Object.assign(new Error('the worker is gone'), { code: 'worker-gone' });
      const said = JSON.parse(value) as Said;
      if (said['done']) return said['done'] as Said;
      child.stdin.write(`${JSON.stringify(on(said))}\n`);
    }
  };
  // One conversation at a time: news of a withdrawal waits for the plan that is being made, which has to notice by itself.
  let last: Promise<unknown> = Promise.resolve();
  return {
    pid: child.pid!,
    ask(message: Said, on: (asked: Said) => Said = () => ({})): Promise<Said> {
      const next = last.then(() => talk(message, on));
      last = next.catch(() => {});
      return next;
    },
    kill: () => { child.kill('SIGKILL'); },
  };
}
export async function programs() {
  const [index, search] = await Promise.all([NativeIndexProcess.start(indexer), startRetrieval(searcher)]), child = worker();
  return { index, search, worker: child, close: () => { index.close(); search.close(); child.kill(); } };
}
export type Programs = Awaited<ReturnType<typeof programs>>;

/** Steps at which a source can be taken away, in the order of the way. */
export const BARRIERS = ['projection', 'vectors', 'search', 'result', 'context', 'thinking', 'proposal', 'receipt', 'note'] as const;
export type Barrier = (typeof BARRIERS)[number];

/** A word that only the first file holds, in its claim and in its code. */
export const MARK = 'quokka';
/** `files` records files with `each` records in every one. `without` leaves the first one out from the start, for comparison. */
export function source(files = 2, each = 1, without = false) {
  const all = Array.from({ length: files }, (_, f) => {
    const word = f === 0 ? MARK : `badger${f}`, n = (i: number) => f * each + i + 1;
    const rows = Array.from({ length: each }, (__, i) => syntheticRow(`SYN-RES-${String(n(i)).padStart(4, '0')}`, { Claim: `A plinth number ${n(i)} needs a walkway for the ${word}.` }));
    const code = Array.from({ length: each }, (__, i) => `def ${word}_walkway_${n(i)}(plinth):\n    """Keeps the walkway around a plinth free."""\n    return plinth + ${n(i)}\n`).join('\n');
    return { path: `set/${word}.py`, tsv: tsv(COLUMNS, rows), code };
  }).slice(without ? 1 : 0);
  return all.map((f) => ({ ...f, digest: sha256(f.tsv) }));
}
export type Sources = ReturnType<typeof source>;

/** The rights of one project, as an operator writes them down. */
export class Rights {
  epoch = 4; now = NOW;
  held: Permissions;
  readonly project: string;
  constructor(project: string, sources: Sources) {
    this.project = project;
    const answers = Object.fromEntries(PERMISSIONS.map((k) => [k, k === 'train' || k === 'redistribute' ? 'unknown' : 'granted'])) as FilePermission['answers'];
    this.held = { schema: 'sceno.model.research-permissions/v1', project, files: sources.map((s) => ({ sha256: s.digest, answers, basis: 'CC0-1.0', decidedBy: 'person:someone', decidedAt: '2026-12-01T00:00:00Z', expiresAt: '2027-03-01T00:00:00Z', withdrawnAt: null })) };
  }
  #change(digest: string, to: Partial<FilePermission>): void { this.held = { ...this.held, files: this.held.files.map((f) => (f.sha256 === digest ? { ...f, ...to } : f)) }; }
  withdraw(digest: string): void { this.#change(digest, { withdrawnAt: '2026-12-27T11:00:00Z' }); }
  /** An authority that forgot the withdrawal, and gives the old decision again. */
  forgetful(digest: string): void { this.#change(digest, { withdrawnAt: null }); }
  /** The same bytes, decided anew. */
  regrant(digest: string): void { this.#change(digest, { withdrawnAt: null, decidedAt: '2026-12-27T11:30:00Z' }); }
}
/** Both projects ask one ledger, each by its own rights. */
export const ledgerOptions = (rights: readonly Rights[], evict: LineageOptions['evict'], crash?: LineageOptions['crash']): LineageOptions => {
  const by = new Map(rights.map((r) => [r.project, entitlementsFrom(() => r.held, () => r.now, () => r.epoch)]));
  return { entitlements: { epoch: () => rights[0]!.epoch, of: (p, s, use) => by.get(p)?.of(p, s, use) ?? null }, evict, ...(crash ? { crash } : {}) };
};

const code = (e: unknown): string => (e as { code?: string }).code ?? String(e);
export interface Given { readonly refused: string | null; readonly step: string; /** What left the system: texts, places, scores, counts, receipts and notes. */ readonly out: Said }

export interface Made extends Origin { /** Digests of the files behind it. */ readonly from: readonly string[] }
/** One project on its way. It keeps what a real control plane would keep, and nothing survives but the journal. */
export class Chain {
  readonly #p: Programs; readonly #rights: Rights; readonly #sources: Sources; readonly #lineage: Lineage;
  readonly #searches = new Map<string, NativeRetrieval>(); readonly #gate: ProjectionGate;
  /** Everything that was written into the lineage, in order. */
  readonly made: Made[] = [];
  /** Projections and searches that the workers were told to forget. */
  readonly forgotten = new Set<string>();
  /** What has left the system in the run that is under way. */
  out: Said = {};
  constructor(p: Programs, rights: Rights, sources: Sources, lineage: Lineage) {
    this.#p = p; this.#rights = rights; this.#sources = sources; this.#lineage = lineage;
    this.#gate = new ProjectionGate({ admission: this.#admission, clock: () => rights.now, drop: () => {} });
  }
  get #admission() { const r = this.#rights; return { epoch: () => r.epoch, check: () => ({ granted: true, epoch: r.epoch, reason: 'ok' }) }; }
  #note(stage: Stage, id: string, purpose: LineagePurpose, parents: readonly Origin[], roots?: NewNode['roots']): Origin {
    const { project: p } = this.#rights, node = { stage, id };
    const { sources } = this.#lineage.record({ ...node, project: p, purpose, parents, ...(roots ? { roots } : {}) });
    this.made.push({ ...node, from: [...new Set(sources.map((s) => s.digest))] });
    return node;
  }
  live(node: Origin): boolean { return this.#lineage.live(this.#rights.project, node); }
  /** The workers forget. Asked again after a crash, for things they may not hold any more. */
  async forget(fallen: readonly LineageNode[]): Promise<void> {
    for (const n of fallen.filter((x) => x.project === this.#rights.project)) {
      this.forgotten.add(`${n.stage}/${n.id}`);
      if (n.stage === 'projection') await this.#p.worker.ask({ op: 'drop', project: n.project, digest: n.id });
      if (n.stage === 'search') { const s = this.#searches.get(n.id); this.#searches.delete(n.id); s?.invalidate({ kind: 'project', project: n.project, withdrawn: true }); await s?.close(); }
    }
  }
  /** Whether the Python worker still held it. It doesn't afterwards. */
  async held(digest: string): Promise<boolean> { return (await this.#p.worker.ask({ op: 'drop', project: this.#rights.project, digest }))['gone'] === true; }
  #project(candidates: readonly Candidate[], use: 'cite' | 'embed', during: () => void = () => {}): { projection: Projection; node: Origin; chunks: Origin[] } {
    const { project: name } = this.#rights, r = this.#rights, records = recordsFrom(() => r.held, candidates, () => r.now);
    let asked = 0;
    const { projection } = project(candidates, { project: name, principal: 'me', use, fixture: true, policy: { decide: () => ({ allow: true, reason: 'ok' }) }, admission: this.#admission, clock: () => r.now,
      records: (p, s) => { const found = records(p, s); if (++asked === candidates.length) during(); return found; } });
    const by = new Map(candidates.map((c) => [c.chunk.id, c])), revision = (d: string) => `r${d.slice(0, 7)}`;
    const chunks = projection.items.map((i) => this.#note('chunk', i.id, use, [], by.get(i.id)!.sources.map((digest) => ({ digest, revision: revision(digest) }))));
    if (!chunks.length) throw Object.assign(new Error('nothing left'), { code: 'nothing-allowed' });
    return { projection, chunks, node: this.#note('projection', projection.digest, use, chunks) };
  }

  /** `at` is called at each barrier, and may take a source away there. */
  async run(barrier: (b: Barrier) => void = () => {}): Promise<Given> {
    const r = this.#rights, { project: name } = r, about = { project: name, epoch: r.epoch, now: r.now }, out: Said = (this.out = {}), repo = new SyntheticRepo();
    let step = 'index';
    const refusing = (s: Said): Said => { if (s['refused']) throw Object.assign(new Error('refused'), { code: s['refused'] }); return s; };
    try {
      // The files as they are allowed now. A withdrawn one is not even read again.
      const allowed = this.#sources.filter((s) => r.held.files.some((f) => f.sha256 === s.digest && f.withdrawnAt === null)), claims = reconcile({ ...manifest(allowed.map((s) => ({ id: `s${s.digest.slice(0, 8)}`, bytes: s.tsv, over: { path: s.path } }))), project: name }, { policy: { decide: () => ({ allow: true, reason: 'ok' }) }, principal: 'me', now: r.now, read: reader(Object.fromEntries(allowed.map((s) => [s.path, s.tsv]))) });
      const commit = repo.commit(Object.fromEntries(allowed.map((s) => [s.path, s.code])));
      const index = await NativeIndex.open(this.#p.index, repo.reader(commit), { project: name, principal: 'me', epoch: () => r.epoch, allowed: () => true }), { records: found } = await index.records();
      await index.close();
      const chunks = symbolChunks(found, { project: name, license: 'CC0-1.0', classification: ['public'], context: true });
      const code_ = chunks.map((chunk): Candidate => ({ chunk, population: 'code', sources: [allowed.find((s) => s.path === chunk.locator.source)!.digest], corrections: [] }));

      step = 'projection';
      const embed = this.#project(code_, 'embed', () => barrier('projection'));
      refusing(await this.#gate.send(embed.projection, (bytes) => this.#p.worker.ask({ op: 'receive', bytes: bytes.toString(), ...about }))!);
      step = 'vectors';
      const made = refusing(await this.#p.worker.ask({ op: 'embed', vectors: true, ...about })), ids = made['ids'] as string[], dimension = made['dimension'] as number, bytes = Buffer.from(made['vectors'] as string, 'base64');
      const row = (b: Buffer, i: number) => new Float32Array(b.buffer.slice(b.byteOffset + i * dimension * 4, b.byteOffset + (i + 1) * dimension * 4));
      const vectors = ids.map((id) => this.#note('vector', digestOf([id, made['encoder']]), 'embed', [{ stage: 'chunk', id }]));
      barrier('vectors');
      const scope = this.#note('search', digestOf(['search', embed.projection.digest]), 'index', [embed.node, ...vectors]);

      step = 'search';
      const mine = chunks.filter((c) => ids.includes(c.id)), use = recordsFrom(() => r.held, code_, () => r.now);
      const rights = { principal: 'me', project: name, commit, policy: { decide: () => ({ allow: true, reason: 'ok' }) }, now: () => r.now,
        admission: { epoch: () => r.epoch, check: (q: { subjectDigest: string }) => ({ granted: use(name, q.subjectDigest)?.uses.includes('index') === true, epoch: r.epoch, reason: 'ok' }) } };
      const search = await NativeRetrieval.open(this.#p.search, mine, rights, { encoder: made['encoder'] as string, dimension, of: new Map(ids.map((id, i) => [id, row(bytes, i)])) });
      this.#searches.set(scope.id, search);
      const text = 'Which function keeps the walkway around a plinth free?', q = await this.#p.worker.ask({ op: 'question', text });
      const running = search.search(text, { limit: 5, vector: { encoder: q['encoder'] as string, values: row(Buffer.from(q['vectors'] as string, 'base64'), 0) } });
      running.catch(() => {});
      barrier('search');
      const answer = await running, result = this.#note('result', digestOf(answer), 'cite', [scope, ...answer.hits.map((h) => ({ stage: 'chunk' as const, id: h.id }))]);
      barrier('result');
      this.#lineage.release(name, result);
      out['answer'] = answer;

      step = 'context';
      const candidates = claimCandidates(claims, { domain: 'research', classification: ['public'] }), cite = this.#project(candidates, 'cite');
      this.#gate.send(cite.projection, () => null);
      const ports: ContextPorts = { scene: (await assistant(records({ projectId: name, live: { ...exhibition(), projectId: name } as SourceRecords['live'] }), everything)).engine, epoch: () => r.epoch, now: () => r.now, research: { projection: cite.projection, partly: new Set(), live: (d) => this.#gate.live(d) } };
      const built = await sceneContext(ports, { principal: 'reader-1', projectId: name, sceneId: 'scene-1', revision: { of: 'live', number: null }, purpose: 'plan', text: 'Does a plinth need a walkway?', locale: 'en' });
      if (built.status !== 'ready') throw Object.assign(new Error(built.reason), { code: built.reason });
      const { context } = built, sources = new Map(cite.projection.items.map((i) => [i.canonicalId, i.id])), held = this.#note('context', context.digest, 'cite', [cite.node, ...context.items.flatMap((i) => (i.kind === 'research' ? [{ stage: 'chunk' as const, id: sources.get(i.source.ref)! }] : []))]);
      barrier('context');
      step = 'proposal';
      const plan = refusing(await this.#p.worker.ask({ op: 'plan', bytes: JSON.stringify(context), scene: 'scene-1', revision: context.scene.revision, sceneSha256: context.scene.sha256, ...about }, (asked) => {
        if (asked['ask'] === 'live') return { live: this.live(held) };
        barrier('thinking');
        return {};
      }));
      const proposal = this.#note('proposal', plan['digest'] as string, 'cite', [held]);
      barrier('proposal');
      this.#lineage.release(name, proposal);
      Object.assign(out, { context, plan });

      step = 'receipt';
      const at = new Map(chunks.map((c) => [c.locator.revision, c.id]));
      const desk = new NativeDesk({ clock: new ManualClock(r.now), stopped: () => false, use: () => ({ granted: true }), holds: () => ({ granted: true }), scope: { project: name, baseSha: commit, agent: 'me', specialist: 'computational-geometry' }, epoch: () => r.epoch,
        withdrawn: ({ source, digest }) => !this.live(source === 'commit' ? scope : { stage: 'chunk', id: at.get(digest) ?? 'unknown' }),
        adapters: { 'code.search': (() => { const real = searchAdapter(this.#p.search, search); return { ...real, run: async (input, signal) => { const done = await real.run(input, signal); barrier('receipt'); return done; } }; })() } });
      const called = await desk.call('code.search', { text });
      if (!called.granted) throw Object.assign(new Error(called.reason), { code: called.reason });
      const { receipt } = called.result, tool = this.#note('receipt', receipt.digest, 'cite', [proposal, result]);
      this.#lineage.release(name, tool);
      out['receipt'] = receipt;

      step = 'note';
      const record = repair({ project: name, fixed: { ...repair().fixed!, receipt: receipt.digest } }), authority = new FakeAuthority([record]), noted = this.#note('memory', recordId(record), 'cite', [tool]);
      let looked = false;
      const memory = new MemoryReader({ authority, now: () => 0, holdout: new Set(), origin: (p, id) => this.#lineage.live(p, { stage: 'memory', id }), policy: { decide: () => { if (!looked) { looked = true; barrier('note'); } return { allow: true, reason: 'ok' }; } } }, [record]);
      const recalled = memory.recall(question({ project: name }));
      if (recalled.status !== 'found') throw Object.assign(new Error('no note'), { code: recalled.status });
      this.#lineage.release(name, noted);
      out['note'] = recalled;
      return { refused: null, step, out };
    } catch (e) { return { refused: code(e), step, out }; } finally { repo.remove(); }
  }
}

/** The most memory that a process ever held, in MB. */
export const peak = (pid: number | 'self'): number => Math.round(Number(/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) / 102.4) / 10;
