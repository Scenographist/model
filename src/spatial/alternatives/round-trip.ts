/**
 * From a scene of the product to layouts of the solver, and back to edits that the product can show (#290).
 *
 * The solver knows outlines on a floor plan and slides. The product knows objects and operations, and writes. In
 * between, every number is worked out here from the scene, and never taken from a ranker or a model: they give back
 * an id. Before anybody sees an edit, all of it is worked out again from the scene as it is then.
 *
 * Nothing here writes to a scene. The product's own functions preview, apply and undo.
 */
import { sha256 } from '../../core/digest.ts';
import type { P2 } from '../geometry/exact.ts';
import { SCENE_SCHEMA, type Solid } from '../routes/contract.ts';
import { check, idOf, tidy } from './check.ts';
import type { Move, Problem } from './contract.ts';
import { layoutOrder, layoutQuestion, type NativeConfirmed, type NativeMove, type NativeProblem, type NativeResult } from './native.ts';

type XYZ = { readonly x: number; readonly y: number; readonly z: number };
/** The part of a product object that is read here. The rest goes to the product untouched. */
export interface SceneObject { readonly id: string; readonly parentId: string | null; readonly kind: string; readonly position: XYZ; readonly size: { readonly width: number; readonly depth: number; readonly height: number }; readonly rotation: XYZ; readonly material: string | null; readonly locked: boolean }
export interface ProductScene { readonly id: string; readonly projectId: string; readonly revision: number; readonly bounds: { readonly width: number; readonly depth: number; readonly height: number }; readonly objects: readonly SceneObject[] }
export type SceneOp = { readonly type: 'move'; readonly id: string; readonly position: XYZ };
export type ProductConstraint = { readonly kind: string } & Readonly<Record<string, unknown>>;

/** What somebody asks about a scene. All places and zones are in metres on the floor of `frame`. */
export interface Brief extends Pick<NativeProblem, 'freedoms' | 'limits' | 'goals' | 'seed' | 'budget' | 'grid' | 'keep'> {
  /** The object whose place and turn the numbers belong to, or null for the scene itself. */
  readonly frame: string | null;
  /** Who vouches for the metres. null: nobody, and then nothing can be measured. */
  readonly scale: 'measured' | 'authored' | null;
  readonly routes: readonly { readonly id: string; readonly name: string; readonly points: readonly P2[] }[];
  readonly cues: NonNullable<NativeProblem['scene']['cues']>;
  /** Heights in the scene that nobody measured. */
  readonly unmeasured: readonly { readonly target: string; readonly axis: 'width' | 'depth' | 'height'; readonly value: null }[];
  /** The hard rules that the product checks itself, in its own words. */
  readonly constraints: readonly ProductConstraint[];
}

/** The product's own functions, loaded from one commit of it. */
export interface Product {
  readonly commit: string;
  canonical(value: unknown): string;
  normalizeOps(ops: readonly SceneOp[]): SceneOp[];
  candidateId(ops: readonly SceneOp[]): Promise<string>;
  targetsOf(scene: ProductScene, ops: readonly SceneOp[]): Record<string, string>;
  checkCandidate(scene: ProductScene, c: { id: string; ops: readonly SceneOp[]; baseRevision: number; targets?: Record<string, string> }): { ok: boolean; problems: readonly { code: string; message: string }[] };
  previewPlan(scene: ProductScene, ranked: readonly { id: string; ops: readonly SceneOp[]; score: number; hardFailures: number; source: null }[], baseRevision: number, constraints: readonly ProductConstraint[]): { previewable: readonly { candidate: { id: string } }[]; refused: readonly { reasons: readonly string[] }[]; manual: readonly { reasons: readonly string[] }[] };
  proposalDiff(scene: ProductScene, ops: readonly SceneOp[]): readonly { id: string; field: string; before: unknown; after: unknown }[];
  reviewFlags(example: Pick<Brief, 'constraints'> & { measurements: Brief['unmeasured'] }, ops: readonly SceneOp[]): string[];
  acceptProposal(scene: ProductScene, c: { ops: readonly SceneOp[]; flags: readonly string[] }, assessment: Assessment | null): { accepted: boolean; scene: ProductScene; undo: readonly SceneOp[] | null; reasons: readonly string[] };
  decide(scene: ProductScene, ops: readonly SceneOp[], decision: 'accept' | 'cancel'): { scene: ProductScene; undo: readonly SceneOp[] | null };
  objectBox(o: SceneObject): { min: XYZ; max: XYZ };
}
export interface Assessment { readonly status: 'completed' | 'pending'; readonly by: string; readonly reviewed: readonly string[] }
/** `load` reads a file of the product. The registrations come first: they say which kinds of object there are. */
export async function openProduct(commit: string, load: (path: string) => Promise<Record<string, any>>): Promise<Product> {
  await load('shared/registrations.ts');
  const [spec, proposal, corpus, scene] = await Promise.all(['shared/ranker/spec.ts', 'shared/ranker/proposal.ts', 'shared/corpus/corpus.ts', 'shared/scene.ts'].map(load)) as [any, any, any, any];
  return {
    commit, canonical: corpus.canonical, normalizeOps: spec.normalizeOps, candidateId: spec.candidateId, objectBox: scene.objectBox,
    targetsOf: proposal.targetsOf, checkCandidate: proposal.checkCandidate, previewPlan: proposal.previewPlan, proposalDiff: proposal.proposalDiff, reviewFlags: proposal.reviewFlags, acceptProposal: proposal.acceptProposal, decide: proposal.decide,
  };
}

export type Reason =
  | 'UNKNOWN_CANDIDATE' | 'DUPLICATE_CANDIDATE' | 'FOREIGN_SCENE' | 'STALE' | 'QUESTION_CHANGED' | 'MOVES_CHANGED' | 'OPERATIONS_CHANGED' | 'TARGET_CHANGED' | 'WITNESSES_CHANGED'
  | 'NOT_CONFIRMED' | 'PRODUCT_REFUSED' | 'REFERENCE_REFUSED' | 'NOT_ASSESSED';
/** Why a layout stays with a person. */
export type Manual = 'CUE_SHIFT_HAS_NO_OPERATION' | 'OTHERS_STAND_ON_IT' | 'NO_CHANGE';
const zero = (x: number) => x + 0;
/** Whole nanometres. The solver gives whole micrometres; this removes what 0.1 + 0.2 leaves behind. */
const nano = (x: number) => zero(Math.round(x * 1e9) / 1e9);

/** A frame on the floor: where its origin is, and how it is turned about the vertical. */
export interface Frame { readonly at: P2; readonly cos: number; readonly sin: number }
const QUARTERS = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;
export class RoundTripError extends Error { readonly code: 'FRAME_MISSING' | 'FRAME_TILTED'; constructor(code: RoundTripError['code'], message: string) { super(message); this.code = code; } }
/**
 * Every transform of the product is in the scene's own coordinates, also below a parent, so the place and turn of one
 * object are the whole frame. A chain of parents adds nothing to it.
 */
export function frameOf(scene: ProductScene, id: string | null): Frame {
  if (id === null) return { at: [0, 0], cos: 1, sin: 0 };
  const o = scene.objects.find((x) => x.id === id);
  if (!o) throw new RoundTripError('FRAME_MISSING', `${id} is not in the scene`);
  if (o.rotation.x || o.rotation.z) throw new RoundTripError('FRAME_TILTED', `${id} is tilted, so its floor is not the floor of the scene`);
  const quarter = o.rotation.y / 90, turn = (o.rotation.y * Math.PI) / 180;
  // cos(90°) is 6e-17 in floating point. A quarter turn is exact.
  const [cos, sin] = Number.isInteger(quarter) ? QUARTERS[((quarter % 4) + 4) % 4]! : [Math.cos(turn), Math.sin(turn)];
  return { at: [o.position.x, o.position.z], cos, sin };
}
/** The product turns about Y so that x goes towards -z. */
export const turnOut = (f: Frame, [x, z]: P2): P2 => [x * f.cos + z * f.sin, z * f.cos - x * f.sin];
const intoFrame = (f: Frame, [x, z]: P2): P2 => { const u = x - f.at[0], w = z - f.at[1]; return [nano(u * f.cos - w * f.sin), nano(u * f.sin + w * f.cos)]; };

/** Openings and rooms are no solids, and a camera is no thing in the room. */
const NOT_SOLID = new Set(['opening', 'volume', 'camera', 'world']);
function solidOf(o: SceneObject, f: Frame, brief: Brief, product: Product): Solid & { readonly measured?: boolean } {
  const { min, max } = product.objectBox(o), unknown = new Set(brief.unmeasured.filter((u) => u.target === o.id).map((u) => u.axis));
  const w = o.size.width / 2, d = o.size.depth / 2, own = frameOf({ objects: [{ ...o, rotation: { x: 0, y: o.rotation.y, z: 0 } }] } as unknown as ProductScene, o.id);
  // Something tilted gets the box around it, which is never too small.
  const corners: P2[] = o.rotation.x || o.rotation.z ? [[min.x, min.z], [max.x, min.z], [max.x, max.z], [min.x, max.z]]
    : ([[-w, -d], [w, -d], [w, d], [-w, d]] as P2[]).map((c) => { const [x, z] = turnOut(own, c); return [own.at[0] + x, own.at[1] + z]; });
  const height = !unknown.has('height');
  return {
    id: o.id, role: o.kind === 'wall' ? 'wall' : 'object', outline: corners.map((c) => intoFrame(f, c)), base: height ? nano(min.y) : null, top: height ? nano(max.y) : null,
    // A material may be glass. Nobody says so here, so it is not known.
    opaque: o.material === null ? true : null, locked: o.locked, ...(unknown.has('width') || unknown.has('depth') ? { measured: false } : {}),
  };
}
/** The solver's question about this scene. The same scene and brief give the same bytes. */
export function askAbout(scene: ProductScene, brief: Brief, product: Product): NativeProblem {
  const f = frameOf(scene, brief.frame), { width: w, depth: d } = scene.bounds, { freedoms, limits, goals, seed, budget, grid, keep } = brief;
  const room = ([[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]] as P2[]).map((c) => intoFrame(f, c));
  return {
    scene: {
      schema: SCENE_SCHEMA, id: scene.id, revision: scene.revision, units: brief.scale ? 'm' : null, scaleSource: brief.scale ?? 'unknown', rooms: [{ id: 'floor', outline: room }], portals: [], routes: brief.routes, cues: brief.cues,
      solids: scene.objects.filter((o) => !NOT_SOLID.has(o.kind)).map((o) => solidOf(o, f, brief, product)),
    },
    revision: scene.revision, freedoms, limits, goals, outputs: {}, seed, budget, ...(grid === undefined ? {} : { grid }), ...(keep === undefined ? {} : { keep }),
  } as NativeProblem;
}

/** One edit as the product would name it, and what it was made from. */
export interface Offered {
  /** The product's id: the digest of its operations. */
  readonly id: string;
  readonly ops: readonly SceneOp[];
  /** SHA-256 of the canonical bytes of the operations. */
  readonly operationSha256: string;
  /** Layouts of the solver with exactly these operations. The first one is confirmed again. */
  readonly layouts: readonly { readonly id: string; readonly moves: readonly Move[]; readonly loss: number; readonly witnesses: readonly string[] }[];
  /** The product's fingerprint of each object that is changed. */
  readonly targets: Readonly<Record<string, string>>;
}
export interface Offer {
  readonly contract: 'scenographist-model.layout-offer/v1';
  readonly scene: { readonly projectId: string; readonly id: string; readonly revision: number; readonly sha256: string };
  readonly product: string;
  /** SHA-256 of the solver's question. */
  readonly problem: string;
  readonly status: NativeResult['status'];
  readonly open: 'unmeasured' | 'grid-tried' | 'budget' | null;
  readonly offers: readonly Offered[];
  readonly manual: readonly { readonly layout: string; readonly reason: Manual }[];
}
const isSlide = (m: NativeMove): m is Move => 'object' in m;
const sceneName = (s: ProductScene, p: Product): Offer['scene'] => ({ projectId: s.projectId, id: s.id, revision: s.revision, sha256: sha256(p.canonical(s)) });

/** The solver's slides as absolute places in the scene, or why a person has to do it. A cue is never turned into something else. */
export function operationsOf(scene: ProductScene, brief: Brief, moves: readonly NativeMove[]): { readonly ops: SceneOp[] } | { readonly manual: Manual } {
  if (!moves.length) return { manual: 'NO_CHANGE' };
  if (!moves.every(isSlide)) return { manual: 'CUE_SHIFT_HAS_NO_OPERATION' };
  // The product does not carry children along. A sculpture would stay in the air where its plinth was.
  if (moves.some((m) => scene.objects.some((o) => o.parentId === m.object))) return { manual: 'OTHERS_STAND_ON_IT' };
  const f = frameOf(scene, brief.frame);
  return { ops: moves.map((m) => {
    const o = scene.objects.find((x) => x.id === m.object)!, [x, z] = turnOut(f, m.by), to = (from: number, by: number) => (by === 0 ? from : nano(from + by));
    return { type: 'move', id: o.id, position: { x: to(o.position.x, x), y: o.position.y, z: to(o.position.z, z) } };
  }) };
}
async function offered(scene: ProductScene, ops: SceneOp[], layouts: Offered['layouts'], product: Product): Promise<Offered> {
  const normal = product.normalizeOps(ops);
  return { id: await product.candidateId(normal), ops: normal, operationSha256: sha256(product.canonical(normal)), layouts, targets: product.targetsOf(scene, normal) };
}
/** All that the solver found, as edits of the product. */
export async function offerOf(scene: ProductScene, brief: Brief, result: NativeResult, product: Product): Promise<Offer> {
  const problem = sha256(layoutQuestion(askAbout(scene, brief, product))), offers = new Map<string, Offered>(), manual: Offer['manual'][number][] = [];
  if (result.problem !== problem) throw new Error('an answer to another question');
  for (const a of 'alternatives' in result ? result.alternatives : []) {
    const made = operationsOf(scene, brief, a.moves);
    if ('manual' in made) { manual.push({ layout: a.id, reason: made.manual }); continue; }
    const one = await offered(scene, made.ops, [{ id: a.id, moves: a.moves as Move[], loss: a.loss, witnesses: a.witnesses }], product), same = offers.get(one.operationSha256);
    offers.set(one.operationSha256, same ? { ...same, layouts: [...same.layouts, ...one.layouts] } : one);
  }
  return { contract: 'scenographist-model.layout-offer/v1', scene: sceneName(scene, product), product: product.commit, problem, status: result.status, open: 'open' in result ? result.open : null, offers: [...offers.values()], manual };
}

export interface Now { readonly scene: ProductScene; readonly brief: Brief }
/** Sends `layout.confirm`. It throws what the solver refuses. */
export type Confirm = (question: string, order: string) => Promise<NativeConfirmed>;
export type Refused = { readonly status: 'refused'; readonly code: Reason; readonly reasons: readonly string[] };
export interface Preview {
  readonly status: 'preview';
  readonly id: string;
  readonly ops: readonly SceneOp[];
  readonly diff: ReturnType<Product['proposalDiff']>;
  /** What a person has to look at before it may be applied. */
  readonly flags: readonly string[];
  /** What this edit belongs to. */
  readonly bound: Offer['scene'] & { readonly problem: string; readonly layout: string; readonly operationSha256: string; readonly witnesses: readonly string[]; readonly targets: Offered['targets'] };
}
const no = (code: Reason, ...reasons: string[]): Refused => ({ status: 'refused', code, reasons });
const equal = (a: unknown, b: unknown, p: Product) => p.canonical(a) === p.canonical(b);

/**
 * What one edit would change, or why it may not be shown. `id` is all that a ranker or a person adds. The offer may
 * have been on the way for a while and through other hands, so each part of it is worked out again.
 */
export async function preview(offer: Offer, id: string, now: Now, product: Product, confirm: Confirm): Promise<Preview | Refused> {
  const { scene, brief } = now, found = offer.offers.filter((o) => o.id === id), here = sceneName(scene, product);
  if (!found.length) return no('UNKNOWN_CANDIDATE', `${id} was not offered`);
  if (found.length > 1 || new Set(offer.offers.map((o) => o.id)).size !== offer.offers.length) return no('DUPLICATE_CANDIDATE', 'an edit is there twice');
  if (offer.scene.projectId !== here.projectId || offer.scene.id !== here.id) return no('FOREIGN_SCENE', 'the offer is about another scene');
  if (offer.scene.revision !== here.revision || offer.scene.sha256 !== here.sha256 || offer.product !== product.commit) return no('STALE', `the offer is about revision ${offer.scene.revision}, and this is ${here.revision}`);
  const problem = askAbout(scene, brief, product), question = layoutQuestion(problem), it = found[0]!, layout = it.layouts[0];
  if (offer.problem !== sha256(question)) return no('QUESTION_CHANGED', 'the limits, the freedoms or the scale are not those of the offer');
  if (!layout || it.layouts.some((l) => !l.moves.length || !l.moves.every(isSlide) || idOf(tidy(l.moves)) !== l.id)) return no('MOVES_CHANGED', 'the moves are not those of their layout');
  const made = operationsOf(scene, brief, layout.moves);
  if ('manual' in made) return no('OPERATIONS_CHANGED', made.manual);
  const again = await offered(scene, made.ops, it.layouts, product);
  if (again.id !== it.id || again.operationSha256 !== it.operationSha256 || !equal(again.ops, it.ops, product)) return no('OPERATIONS_CHANGED', 'the operations are not those of the layout');
  if (!equal(again.targets, it.targets, product)) return no('TARGET_CHANGED', 'an object is not the one that the offer was made for');
  let confirmed: NativeConfirmed;
  try { confirmed = await confirm(question, layoutOrder({ problem: offer.problem } as NativeResult, [layout])); } catch (error) { return no('NOT_CONFIRMED', error instanceof Error ? error.message : 'the solver refused'); }
  const checked = confirmed.order[0];
  if (confirmed.problem !== offer.problem || confirmed.order.length !== 1 || checked?.id !== layout.id || checked.failures.length) return no('NOT_CONFIRMED', 'the solver confirmed something else');
  const witnesses = [...new Set(checked.witnesses.flatMap((w) => w.ids))].sort();
  if (!equal(witnesses, layout.witnesses, product)) return no('WITNESSES_CHANGED', `the solver names ${witnesses.join(', ') || 'none'}`);
  // From here on the solver has no say. The product looks at its own operations.
  const candidate = { id: it.id, ops: it.ops, score: 0, hardFailures: 0, source: null }, own = product.checkCandidate(scene, { ...candidate, baseRevision: offer.scene.revision, targets: { ...it.targets } });
  if (!own.ok) return no('PRODUCT_REFUSED', ...own.problems.map((p) => p.message));
  const plan = product.previewPlan(scene, [candidate], offer.scene.revision, brief.constraints);
  if (plan.previewable.length !== 1) return no('PRODUCT_REFUSED', ...[...plan.refused, ...plan.manual].flatMap((r) => r.reasons));
  // The exact reference shares no code with the solver. It gets the scene that the product would have, and no moves.
  const after = askAbout(product.decide(scene, it.ops, 'accept').scene, brief, product), { cues: _, ...plain } = after.scene;
  const still = check({ ...after, scene: plain } as Problem, plain as Problem['scene'], []);
  if (still.failures.length) return no('REFERENCE_REFUSED', ...still.failures.map((f) => `${f.limit}: ${f.answer}`));
  return {
    status: 'preview', id: it.id, ops: it.ops, diff: product.proposalDiff(scene, it.ops), flags: product.reviewFlags({ constraints: brief.constraints, measurements: brief.unmeasured }, it.ops),
    bound: { ...here, problem: offer.problem, layout: layout.id, operationSha256: it.operationSha256, witnesses, targets: it.targets },
  };
}

export interface Applied { readonly status: 'applied'; readonly scene: ProductScene; readonly undo: readonly SceneOp[] }
/** Applies to a copy, by the product's own rule. Everything is checked once more, because a person takes their time. */
export async function apply(offer: Offer, id: string, now: Now, assessment: Assessment | null, product: Product, confirm: Confirm): Promise<Applied | Refused> {
  const p = await preview(offer, id, now, product, confirm);
  if (p.status === 'refused') return p;
  const done = product.acceptProposal(now.scene, { ops: p.ops, flags: p.flags }, assessment);
  return done.accepted && done.undo ? { status: 'applied', scene: done.scene, undo: done.undo } : no('NOT_ASSESSED', ...done.reasons);
}
/** Takes one applied edit back. A scene that went on is left alone: the undo belongs to one revision. */
export function undo(applied: Applied, scene: ProductScene, product: Product): Applied | Refused {
  if (!equal(scene, applied.scene, product)) return no('STALE', 'the scene has changed since');
  const back = product.decide(scene, applied.undo, 'accept');
  return { status: 'applied', scene: back.scene, undo: back.undo ?? [] };
}

/** What a planner may use to say which edit is better. None of it can make an edit permitted. */
export interface Wish { readonly brief: string; readonly objectives: readonly { readonly kind: 'distance' | 'height' | 'cue'; readonly refs: readonly string[]; readonly value: number }[]; readonly durationTicks: number }
const OBJECT_FIELDS = ['id', 'parentId', 'name', 'group', 'role', 'kind', 'params', 'position', 'size', 'rotation', 'status', 'asset', 'material', 'notes', 'visible', 'locked'] as const;
/**
 * The question for `planner.rank`: only edits that the solver permitted, by the product's ids. The layouts, their loss,
 * the project and what stays with a person are left out. An answer can only name ids, and `preview` looks them up.
 */
export function rankSample(scene: ProductScene & { readonly discipline?: string }, brief: Brief, offer: Offer, wish: Wish, product: Product) {
  const objects = scene.objects.map((o) => Object.fromEntries(OBJECT_FIELDS.map((k) => [k, (o as unknown as Record<string, unknown>)[k] ?? null])));
  const seen = { id: scene.id, revision: scene.revision, discipline: scene.discipline, bounds: scene.bounds, objects }, cues = Object.fromEntries(brief.cues.flatMap((c) => (c.startTick === null ? [] : [[c.id, c.startTick]])));
  return {
    schema: 'scenographist-model.scene-cue-sample/v2', id: `layout-${offer.problem.slice(0, 16)}`, family: scene.id, lineage: { generator: 'layout-offer/1', seed: offer.problem },
    rights: { basis: 'authored-synthetic', synthetic: true, training: 'not-granted', privateMaterial: false }, vocabulary: 'scene-ops/2026-12-11', allowedOps: ['move', 'resize', 'rotate', 'set material', 'set notes', 'reparent'],
    sceneRevision: { sceneId: scene.id, revision: scene.revision, sha256: sha256(product.canonical(seen)) }, scene: seen, brief: wish.brief, constraints: brief.constraints, objectives: wish.objectives,
    timing: { durationTicks: wish.durationTicks, cues, muted: [] }, candidates: offer.offers.map((o) => ({ id: o.id, ops: o.ops, cues: {} })),
  };
}
