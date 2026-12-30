// What the two readers said about one written request, in one form, so that their meanings can be compared (#399).
// It exists for this check only. It is no schema for the product or for the service.
import type { ProductResult } from './product.ts';

export const OUTCOMES = ['question', 'ask', 'refusal', 'edit', 'layout', 'generation-plan'] as const;
/** `not asked`: this reader has no way to be given the request. */
export type OutcomeKind = (typeof OUTCOMES)[number] | 'not asked';
export type Source = 'supplied' | 'suggested' | 'assumed' | 'unresolved';
export type Three = readonly [number, number, number];
export type Value = readonly [string | number | null, Source];
export interface Edit {
  readonly moves: Readonly<Record<string, Three>>; readonly turns: Readonly<Record<string, number>>; readonly sizes: Readonly<Record<string, Three>>;
  readonly materials: Readonly<Record<string, string>>; readonly cues: Readonly<Record<string, number>>;
}
export interface World {
  readonly id: string; readonly revision: number; readonly discipline: string; readonly bounds: Three;
  readonly objects: readonly { readonly id: string; readonly name: string; readonly at: Three; readonly size: Three; readonly yaw: number; readonly locked: boolean }[];
  readonly cues: readonly { readonly id: string; readonly at: string }[];
}
export interface Expected {
  readonly outcome: OutcomeKind; readonly about?: readonly string[]; readonly edit?: Partial<Edit>; readonly answer?: Readonly<Record<string, unknown>>;
  readonly outputs?: readonly string[]; readonly excluded?: readonly string[]; readonly values?: Readonly<Record<string, Value>>; readonly before?: readonly (readonly [string, string])[];
}
export interface Case {
  readonly id: string; readonly locale: 'en' | 'fr'; readonly world: string | null; readonly selection: readonly string[]; readonly capabilities: 'all' | 'none';
  readonly tests: readonly string[]; readonly text: string; readonly expect: Expected; readonly why: string;
}
export interface Step { readonly id: string; readonly after: readonly string[]; readonly available: boolean; readonly priced: boolean }
export interface Seen {
  readonly outcome: OutcomeKind;
  /** Topics of the README, so that two sets of codes can be compared. */ readonly about: readonly string[];
  /** The codes as they were said. */ readonly codes: readonly string[];
  readonly answer: Readonly<Record<string, unknown>> | null;
  readonly edit: Edit | null;
  /** Rules and wishes that came with the edit and that an edit alone can't hold. */ readonly rules: readonly string[];
  readonly outputs: readonly string[]; readonly excluded: readonly string[]; readonly values: Readonly<Record<string, Value>>; readonly steps: readonly Step[];
  /** The scene that it was read against. */ readonly scene: { readonly id: string; readonly revision: number } | null;
  /** Everything a person could take over at once. A plan with a step that can't run or be priced isn't. */ readonly ready: boolean;
}
export interface Reading {
  readonly status: 'proceed' | 'ask' | 'refuse'; readonly text: string; readonly world: string;
  readonly wants: readonly { readonly kind: string; readonly ids: readonly string[]; readonly said: readonly string[]; readonly by: readonly string[] | null; readonly value: string | null; readonly frame: string | null }[];
  readonly question: { readonly about: string; readonly span: readonly number[]; readonly options: readonly string[] } | null; readonly missing: readonly string[];
  readonly refused: { readonly because: string; readonly ids: readonly string[] } | null;
}
export interface ModelAnswer {
  readonly id: string; readonly reading: Reading | null; readonly digest?: string; readonly ms: readonly number[];
  readonly meaning?: { readonly moves?: Record<string, Three>; readonly turns?: Record<string, number>; readonly cues?: Record<string, string>; readonly gaps?: readonly unknown[]; readonly sees?: readonly unknown[]; readonly hides?: readonly unknown[]; readonly protect?: readonly string[] };
  readonly edit: { readonly ops?: readonly Op[]; readonly cues?: Readonly<Record<string, number>>; readonly refused?: string; readonly rules?: readonly string[]; readonly unsaid?: readonly string[] } | null;
}
export interface Op { readonly type: string; readonly id: string; readonly position?: { x: number; y: number; z: number }; readonly rotation?: { x: number; y: number; z: number }; readonly size?: { width: number; depth: number; height: number }; readonly material?: string }

export const NO_EDIT: Edit = { moves: {}, turns: {}, sizes: {}, materials: {}, cues: {} };
const nothing = { about: [], codes: [], answer: null, edit: null, rules: [], outputs: [], excluded: [], values: {}, steps: [], ready: false } as const;
const round = (v: number): number => Math.round(v * 1e6) / 1e6 || 0;
const turn = (v: number): number => round(((v % 360) + 360) % 360);

/** Both sets of codes, in the words of the README. A code that is not here stops the check. */
const TOPICS: Readonly<Record<string, string>> = {
  'missing-unit': 'unit', 'ambiguous-number': 'number', 'unsupported-notation': 'number', 'negative-number': 'contradiction', 'unknown-object': 'object', 'which-object': 'object',
  'unknown-observer': 'side', 'ambiguous-direction': 'side', 'whose-side': 'side', 'unknown-measure': 'measure', 'which-measure': 'measure', 'gap-needs-straight-axis': 'measure', 'missing-amount': 'amount',
  contradiction: 'contradiction', condition: 'condition', 'say-only-what-to-make': 'condition', 'which-output': 'output', 'also-make': 'output', 'which-scene': 'scene',
  'missing-size': 'size', 'missing-subject': 'subject', 'missing-duration': 'duration', 'not-understood': 'unclear', 'unknown-turn': 'unclear', 'unknown-material': 'unclear', 'height-and-base': 'unclear',
  'tilted-object': 'unclear', 'tilted-subject': 'unclear', 'no-line-between': 'unclear', protected: 'locked', locked: 'locked', 'not-permitted': 'locked', 'cue-muted': 'locked', 'unsupported-action': 'unsupported',
};
export function topic(code: string): string { const t = TOPICS[code]; if (!t) throw new Error(`the check does not know the code ${code}`); return t; }
const topics = (codes: readonly string[]): string[] => [...new Set(codes.map(topic))];

export function editOf(op: Op, world: World): Edit {
  const o = world.objects.find((x) => x.id === op.id);
  if (op.type === 'move' && op.position) return { ...NO_EDIT, moves: { [op.id]: o ? [round(op.position.x - o.at[0]), round(op.position.y - o.at[1]), round(op.position.z - o.at[2])] : [NaN, NaN, NaN] } };
  if (op.type === 'rotate' && op.rotation) return { ...NO_EDIT, turns: { [op.id]: turn(op.rotation.y) } };
  if (op.type === 'resize' && op.size) return { ...NO_EDIT, sizes: { [op.id]: [round(op.size.width), round(op.size.depth), round(op.size.height)] } };
  if (op.type === 'set material' && op.material) return { ...NO_EDIT, materials: { [op.id]: op.material.toLowerCase() } };
  throw new Error(`the check does not know the operation ${op.type}`);
}
const joined = (all: readonly Edit[]): Edit => all.reduce((a, b) => ({ moves: { ...a.moves, ...b.moves }, turns: { ...a.turns, ...b.turns }, sizes: { ...a.sizes, ...b.sizes }, materials: { ...a.materials, ...b.materials }, cues: { ...a.cues, ...b.cues } }), NO_EDIT);
export const targets = (e: Edit): string[] => [...new Set([e.moves, e.turns, e.sizes, e.materials, e.cues].flatMap((m) => Object.keys(m)))].sort();

export function seenProduct(r: ProductResult, world: World | null): Seen {
  const scene = world && { id: world.id, revision: world.revision };
  switch (r.kind) {
    case 'answer': return { ...nothing, outcome: 'question', scene, answer: answerOf(r.answer) };
    case 'edit': return { ...nothing, outcome: 'edit', scene: { id: r.sceneId, revision: r.baseRevision }, ready: true, edit: editOf({ type: r.call.tool, ...r.call.input }, world!) };
    case 'unavailable': return { ...nothing, outcome: 'refusal', scene, about: ['unavailable'], codes: r.steps.map((s) => s.reason), outputs: r.outputs, steps: r.steps.map((s) => ({ id: s.step, after: [], available: s.available, priced: s.quotable })) };
    default: {
      const codes = r.kind === 'clarification' ? r.questions.map((q) => q.code) : [], plan = r.plan;
      const values = Object.fromEntries((plan?.steps ?? []).flatMap((s) => s.slots.map((v) => [`${s.family}.${v.name}`, [v.value, v.source]]))) as Record<string, Value>;
      const steps = (plan?.steps ?? []).map((s): Step => { const at = r.steps.find((x) => x.step === s.id)!; return { id: s.family, after: s.dependsOn, available: at.available, priced: at.quotable }; });
      return { ...nothing, outcome: r.kind === 'clarification' ? 'ask' : r.kind === 'layout-plan' ? 'layout' : 'generation-plan', about: topics(codes), codes, outputs: r.outputs, excluded: r.excluded, values, steps,
        scene: plan ? plan.scene : scene, ready: r.kind !== 'clarification' && steps.every((s) => s.available && s.priced) };
    }
  }
}
function answerOf(a: Record<string, unknown> & { code: string }): Record<string, unknown> {
  if (a.code === 'object-count') return { count: a['count'] };
  if (a.code === 'can-make') return { canMake: true };
  return { size: [a['width'], a['depth'], a['height']] };
}

export function seenModel(a: ModelAnswer, world: World | null): Seen {
  const scene = world && { id: world.id, revision: world.revision }, r = a.reading;
  if (!r) return { ...nothing, outcome: 'not asked', scene: null };
  if (r.status === 'ask') { const codes = [r.question!.about, ...r.missing]; return { ...nothing, outcome: 'ask', about: topics(codes), codes, scene }; }
  if (r.status === 'refuse') return { ...nothing, outcome: 'refusal', about: topics([r.refused!.because]), codes: [r.refused!.because], scene };
  const m = a.meaning!, cues = Object.fromEntries(Object.entries(m.cues ?? {}).map(([i, t]) => { const [n, d] = t.split('/').map(Number); return [i, round(n! / (d ?? 1))]; }));
  const rules = [...(m.gaps ?? []).map((g) => `gap ${JSON.stringify(g)}`), ...(m.sees ?? []).map((g) => `sees ${JSON.stringify(g)}`), ...(m.hides ?? []).map((g) => `hides ${JSON.stringify(g)}`)];
  // "Don't touch the blue one" is kept by every edit that doesn't name it, so it is no rule that gets lost.
  const edit = joined([{ ...NO_EDIT, cues }, ...Object.entries(m.moves ?? {}).map(([i, by]) => ({ ...NO_EDIT, moves: { [i]: by.map(round) as unknown as Three } })), ...Object.entries(m.turns ?? {}).map(([i, y]) => ({ ...NO_EDIT, turns: { [i]: turn(y) } }))]);
  const values = Object.fromEntries(r.wants.map((w, i) => [`${w.kind}-${i + 1}`, [w.said.join(' … '), 'supplied']])) as unknown as Record<string, Value>;
  return { ...nothing, outcome: 'edit', edit, rules, values, scene, ready: true };
}
