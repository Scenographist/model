// The product's side of the replay: it asks, checks the reply, shows an edit, and applies and undoes it on a copy of a
// made-up scene. The rules are the product's own, taken from Git at one commit. Nothing here is a live scene.
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestJson, sha256 } from '../../../src/core/digest.ts';
import { Refusal } from '../../../src/core/refusal.ts';
import type { Entry } from '../../../src/native/route.ts';
import { openProposer, REQUEST_CONTRACT } from '../../../src/scene/proposals/index.ts';
import { HEADERS, readRequest, readResponse, sign, signatureMatches } from '../../../src/service/contract.ts';
import type { Handoff, MoveOp } from '../../../src/service/edit-planner.ts';
import { PATHS } from '../../../src/service/service.ts';
import { accepted, contract } from '../../scene/support.ts';
import { KEY, request } from '../../service/support.ts';
import { ACCOUNT, type Answer, type Asked, type Authority, EPOCH, fixture, gallery, type GalleryScene, GRANT, type Link, NOW, opsDigest } from './gallery.ts';
import type { HostOptions } from './host.child.ts';

const CHILD = fileURLToPath(new URL('./host.child.ts', import.meta.url));
export interface Programs { readonly python: string; readonly program: string }
export interface Reply { readonly status: number; readonly body: string; readonly signature: string }
export interface Message { readonly path: string; readonly body: string; readonly headers: Record<string, string> }
export interface Observed { readonly request: string | null; readonly stage: string; readonly entries?: readonly Entry[]; readonly tripped?: string | null; readonly link?: Link; readonly peakBytes?: Record<string, number | null>; readonly status?: string; readonly reason?: string | null; readonly candidate?: string; readonly order?: readonly string[]; readonly orderedBy?: string; readonly context?: string; readonly ranked?: { readonly decision: string; readonly order: readonly string[]; readonly contextDigest: string | null } | null; readonly times?: Record<string, number>; readonly tools?: number }

/** The service process and its files. A second start on the same files is a restart. */
export class Host {
  readonly dir = mkdtempSync(join(tmpdir(), 'dreq-'));
  readonly #programs: Programs;
  readonly #children = new Set<ChildProcess>();
  #n = 0;
  #socket = '';
  constructor(programs: Programs) { this.#programs = programs; }
  async start(more: Partial<Pick<HostOptions, 'die' | 'change' | 'lie' | 'stages'>> = {}): Promise<{ readonly ended: Promise<string | number | null>; stop(signal?: 'SIGTERM' | 'SIGKILL'): Promise<string | number | null> }> {
    const socket = this.#socket = join(this.dir, `s${this.#n++}`), options: HostOptions = { socket, dir: this.dir, ...this.#programs, ...more };
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CHILD, JSON.stringify(options)], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.#children.add(child);
    let said = '';
    const ended = new Promise<string | number | null>((resolve) => { child.once('close', (code, signal) => { this.#children.delete(child); resolve(signal ?? code); }); });
    const ready = new Promise<'ready'>((resolve) => { child.stdout.on('data', (d: Buffer) => { said += String(d); if (said.includes('ready\n')) resolve('ready'); }); });
    child.stderr.on('data', (d: Buffer) => { said += String(d); });
    if (await Promise.race([ready, ended]) !== 'ready') throw new Error(`the service did not start: ${said.slice(-2000)}`);
    return { ended, stop: (signal = 'SIGTERM') => { child.kill(signal); return ended; } };
  }
  send({ path, headers, body }: Message, signal?: AbortSignal): Promise<Reply | null> {
    return new Promise((resolve) => {
      const req = http.request({ socketPath: this.#socket, method: 'POST', path, headers, agent: false, ...(signal && { signal }) }, (res) => {
        let text = '';
        res.setEncoding('utf8').on('data', (c: string) => { text += c; }).on('error', () => resolve(null)).on('close', () => resolve(res.complete ? { status: res.statusCode ?? 0, body: text, signature: String(res.headers[HEADERS.signature] ?? '') } : null));
      });
      req.on('error', () => resolve(null));
      req.end(body);
    });
  }
  #lines(name: string): string[] { const f = join(this.dir, name); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean) : []; }
  /** How often the planner was asked, for one request or for all. Written before the question leaves. */
  asked(requestId?: string): number { return this.#lines('asked').filter((l) => requestId === undefined || l === requestId).length; }
  observed(requestId: string): readonly Observed[] { return this.#lines('observed.jsonl').map((l) => JSON.parse(l) as Observed).filter((l) => l.request === requestId); }
  publish(a: Authority, live: GalleryScene): void { writeFileSync(join(this.dir, 'live.json'), JSON.stringify(live)); writeFileSync(join(this.dir, 'authority.json'), JSON.stringify(a)); }
  async remove(): Promise<void> { for (const c of this.#children) c.kill('SIGKILL'); while (this.#children.size) await new Promise((r) => { setTimeout(r, 5); }); rmSync(this.dir, { recursive: true, force: true }); }
}

export const message = (body: string, path: string = PATHS.request): Message => {
  const e = { keyId: 'k1', timestampMs: String(NOW), nonce: randomUUID() as string };
  return { path, body, headers: { [HEADERS.keyId]: e.keyId, [HEADERS.timestampMs]: e.timestampMs, [HEADERS.nonce]: e.nonce, [HEADERS.signature]: sign(KEY, 'request', path, e, body) } };
};
const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const text = { type: 'string', maxLength: 100 }, number = { type: 'number' }, maybe = { oneOf: [{ type: 'null' }, text] };
const SCHEMA = JSON.stringify({ oneOf: [closed({ refused: text }), closed({ refused: { const: 'CUE_NEEDS_A_PERSON' }, handoff: { type: 'string', maxLength: 8000 } }), closed({
  candidateId: text, plan: text, link: closed({ project: text, scene: text, revision: { type: 'integer' }, documentSha256: text, opsSha256: maybe, witnesses: maybe }),
  ops: { type: 'array', minItems: 1, maxItems: 9, items: closed({ type: { const: 'move' }, id: text, position: closed({ x: number, y: number, z: number }) }) },
})] });

interface Rules {
  previewPlan(scene: unknown, ranked: unknown[], base: number, constraints: unknown[]): { previewable: { candidate: { id: string } }[] };
  reviewFlags(example: { measurements: unknown[]; constraints: unknown[] }, ops: unknown[]): string[];
  decide(scene: unknown, ops: unknown[], decision: 'accept' | 'cancel'): { scene: GalleryScene; undo: unknown[] | null };
  acceptProposal(scene: unknown, c: { ops: unknown[]; flags: string[] }, a: { status: string; reviewed: string[] }): { accepted: boolean; scene: GalleryScene; undo: unknown[] | null; reasons: string[] };
}
interface Ids { candidateId(ops: unknown[]): Promise<string>; normalizeOps(ops: unknown[]): unknown[] }
export interface Shown { readonly asked: Asked; readonly requestId: string; readonly candidateId: string; readonly ops: readonly MoveOp[]; readonly link: Link; readonly changes: readonly { target: string; field: string; before: unknown; after: unknown }[]; readonly draftSha256: string }
export type Outcome = { readonly shown: Shown } | { readonly at: 'answer' | 'preview'; readonly code: string };
export interface Sent { readonly requestId: string; readonly cancellationId: string; readonly asked: Asked; readonly message: Message }
/** All that a person would see of a scene. The product counts a revision up also for an undo. */
export const content = ({ revision: _, ...scene }: GalleryScene): string => digestJson(scene);

export class Desk {
  scene: GalleryScene = gallery(); epoch = EPOCH; permission: string | null = GRANT; withdrawn = false;
  readonly previews: Shown[] = []; readonly byHand: { readonly asked: Asked; readonly handoff: Handoff }[] = [];
  digest = async (): Promise<string> => { const c = await contract(); return c.digest(accepted(c.readScene(this.scene))); };
  edit(change: (s: GalleryScene) => void): void { this.scene = structuredClone(this.scene); change(this.scene); }
  async publish(host: Host): Promise<void> { host.publish({ revision: this.scene.revision, documentSha256: await this.digest(), epoch: this.epoch, permission: this.permission, withdrawn: this.withdrawn }, this.scene); }

  async write(over: Partial<Asked> = {}): Promise<Sent> {
    const asked: Asked = { text: fixture.request.text, project: fixture.scene.project, metres: fixture.request.metres, wish: null, cue: null, documentSha256: await this.digest(), epoch: this.epoch, permission: GRANT, ...over };
    const item = (kind: string, value: unknown) => { const t = JSON.stringify(value); return { ref: kind, kind, mediaType: 'application/json', sha256: sha256(t), text: t }; };
    const scene = item('scene', this.scene), requestId = randomUUID(), cancellationId = randomUUID();
    const body = request([{ path: '/requestId', value: requestId }, { path: '/cancellationId', value: cancellationId }, { path: '/issuedAtMs', value: NOW }, { path: '/expiresAtMs', value: NOW + 60_000 },
      { path: '/caller', value: { accountId: ACCOUNT, projectId: asked.project, sessionId: null } }, { path: '/task', value: { category: 'scene.command', instructionRef: 'instruction' } }, { path: '/tools', value: [] }, { path: '/budget/maxToolCalls', value: 0 }, { path: '/budget/maxWallMs', value: 30_000 },
      { path: '/output/schemaId', value: 'sceno.model.design-answer.v1' }, { path: '/output/schemaText', value: SCHEMA }, { path: '/output/schemaSha256', value: sha256(SCHEMA) }, { path: '/scene', value: { sceneId: this.scene.id, baseRevision: this.scene.revision, snapshotSha256: scene.sha256 } }, { path: '/context', value: [item('instruction', asked), scene] }]);
    return { requestId, cancellationId, asked, message: message(body) };
  }
  cancellation = ({ cancellationId }: Sent): Message => message(JSON.stringify({ contract: 'scenographist.model-service/v1', kind: 'cancellation', cancellationId, accountId: ACCOUNT }), PATHS.cancel);

  /** What a person gets to see for this reply, or the code of what stopped it. */
  async show(sent: Sent, reply: Reply | null, used: Message = sent.message): Promise<Outcome> {
    let at: 'answer' | 'preview' = 'answer';
    try {
      if (!reply) throw new Refusal('NO_REPLY', 'the connection ended');
      const envelope = { keyId: 'k1', timestampMs: used.headers[HEADERS.timestampMs]!, nonce: used.headers[HEADERS.nonce]!, signature: reply.signature };
      const signed = signatureMatches(KEY, 'response', PATHS.request, envelope, reply.body);
      if (reply.status !== 200) throw new Refusal((JSON.parse(reply.body) as { error: { code: string } }).error.code, signed ? 'the service refused' : 'an unsigned refusal, which may only stop something');
      if (!signed) throw new Refusal('SIGNATURE_REFUSED', 'nobody vouches for these bytes');
      const { asked } = sent, answer = readResponse(reply.body, readRequest(used.body), used.body);
      if (answer.status !== 'completed') throw new Refusal(answer.error!.code, answer.error!.message);
      // A real model would need another decision. Here only the script may have answered.
      if (answer.evidence.kind !== 'fixture') throw new Refusal('EVIDENCE_KIND', 'something else answered');
      const said = JSON.parse(answer.output!.text) as Answer | { refused: string; handoff?: string };
      // Work for a person, not a preview. It is shown as what it is.
      if ('refused' in said && said.handoff !== undefined) this.byHand.push({ asked, handoff: JSON.parse(said.handoff) as Handoff });
      if ('refused' in said) throw new Refusal(said.refused, 'the planner gave a reason');
      at = 'preview';
      const c = await contract(), ids = await c.modules.load<Ids>('shared/ranker/spec.ts'), rules = await c.modules.load<Rules>('shared/ranker/proposal.ts');
      const { link } = said, ops = ids.normalizeOps([...said.ops]) as MoveOp[], base = (JSON.parse(readRequest(used.body).context.find((x) => x.kind === 'scene')!.text) as GalleryScene).revision;
      if (link.project !== asked.project || link.scene !== fixture.scene.id || link.revision !== base || link.documentSha256 !== asked.documentSha256 || link.opsSha256 !== opsDigest(ops)) throw new Refusal('LINK_BROKEN', 'the answer is about something else');
      if (await ids.candidateId(ops) !== said.candidateId) throw new Refusal('ID_DIFFERS', 'the product gives these operations another name');
      const allowed = (): boolean => this.permission === asked.permission && this.epoch === asked.epoch && !this.withdrawn;
      const proposer = await openProposer(c, { mayPropose: () => ({ allowed: allowed(), reference: this.permission }) });
      const draft = proposer.propose({
        contract: REQUEST_CONTRACT, sceneId: fixture.scene.id, projectId: asked.project, baseRevision: base, sceneDigest: asked.documentSha256, intent: asked.text, mayChange: { [fixture.expected.object]: ['position'] },
        body: { kind: 'edit', actions: ops.map((op) => ({ kind: 'operation', op, units: { length: 'm', angle: 'deg' } })), openQuestions: [] },
      }, this.scene);
      if (draft.status !== 'draft') throw new Refusal(draft.status === 'refused' ? draft.refusal.code : draft.status, 'the proposal was refused');
      if (draft.compensation.status !== 'verified') throw new Refusal('NO_UNDO', 'it could not be taken back');
      const limits = [{ kind: 'min-clearance', between: ['pillar', 'case'], metres: asked.metres }];
      if (rules.previewPlan(accepted(c.readScene(this.scene)), [{ id: said.candidateId, ops }], base, limits).previewable.length !== 1) throw new Refusal('PRODUCT_RULES', 'the product does not show it');
      const shown: Shown = { asked, requestId: sent.requestId, candidateId: said.candidateId, ops, link, changes: draft.changes.map(({ target, field, before, after }) => ({ target, field, before, after })), draftSha256: draft.digest };
      this.previews.push(shown);
      return { shown };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return { at, code: String(error.code) };
    }
  }
  /** Asks and waits for the answer, on one host. */
  async ask(host: Host, over: Partial<Asked> = {}): Promise<{ sent: Sent; reply: Reply | null; outcome: Outcome }> {
    const sent = await this.write(over);
    await this.publish(host);
    const reply = await host.send(sent.message);
    return { sent, reply, outcome: await this.show(sent, reply) };
  }

  /** Cancel, apply and undo with the product's functions, on a copy that is thrown away. */
  async tryOut({ ops, asked }: Pick<Shown, 'ops'> & { readonly asked: Pick<Asked, 'metres'> }): Promise<{ before: string; cancelled: string; applied: string; undone: string; revisions: number[]; unassessed: string }> {
    const c = await contract(), rules = await c.modules.load<Rules>('shared/ranker/proposal.ts'), scene = accepted(c.readScene(structuredClone(this.scene))) as unknown as GalleryScene, list = [...ops];
    const left = rules.decide(scene, list, 'cancel'), flags = rules.reviewFlags({ measurements: [], constraints: [{ kind: 'min-clearance', between: ['pillar', 'case'], metres: asked.metres }] }, list);
    // Without a person who looked at it the product applies nothing. This assessment is made up.
    const early = rules.acceptProposal(scene, { ops: list, flags }, { status: 'draft', reviewed: [] }), done = rules.acceptProposal(scene, { ops: list, flags }, { status: 'completed', reviewed: flags });
    if (early.accepted || !done.accepted || !done.undo) throw new Error(`the product did not apply it: ${done.reasons.join()}`);
    const back = rules.decide(done.scene, done.undo, 'accept');
    return { before: content(scene), cancelled: content(left.scene), applied: content(done.scene), undone: content(back.scene), revisions: [scene.revision, left.scene.revision, done.scene.revision, back.scene.revision], unassessed: early.reasons.join() };
  }
}
