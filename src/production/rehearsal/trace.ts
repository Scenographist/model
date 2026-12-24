/**
 * A rehearsal trace: a frozen, synthetic record of what sensors reported, what
 * people commanded and what the show may do. Four layers stay apart:
 * observation, interpretation, policy decision and simulated effect.
 */
import { closed, digest, HEX64, ID, isRecord, isUint, matches, oneOf, problem, type Problem } from '../../evaluation/contracts/check.ts';
import { clockMapProblem, MAX_V2_TICK, rate, ROUNDINGS, V2_TICKS_PER_SECOND, type ClockMap, type Rational, type Rounding } from './clock.ts';

export const TRACE_SCHEMA = 'sceno.model.rehearsal-trace/v1';
export type Value = string | number | boolean;

/** What a sensor said, in its own time. It is evidence, not an instruction. */
export interface SensorEvent {
  id: string;
  source: string;
  sequence: number;
  /** Reading of the source's own clock. */
  sourceTime: number;
  /** Show ticks after which the observation no longer describes the world. */
  expiresAfter: number;
  takeId: string;
  kind: string;
  value: Value;
  /** Digest of { kind, value }. */
  payloadDigest: string;
}
export type Command =
  | { kind: 'play' } | { kind: 'pause' } | { kind: 'interrupt' }
  | { kind: 'seek'; to: number }
  | { kind: 'branch'; branch: string }
  | { kind: 'authority'; authority: string; online: boolean }
  | { kind: 'select-authority'; authority: string }
  /** Stops anything pending from this cue and keeps it from firing until it is armed again. */
  | { kind: 'cancel'; cue: string }
  | { kind: 'arm'; cue: string }
  | { kind: 'target'; target: string; available: boolean }
  | { kind: 'calibrate'; source: string; map: ClockMap };
/** In arrival order. `wallTick` is when the input reached the show, on the show's own 48 kHz clock. */
export type Input = { id: string; seq: number; wallTick: number } & (
  | { kind: 'observation'; event: SensorEvent }
  /** The source's clock reading at this moment, used to detect drift. */
  | { kind: 'sync'; source: string; sourceTime: number }
  | { kind: 'command'; by: string; command: Command }
);
export interface Rule {
  id: string;
  source: string;
  kind: string;
  when: { op: 'equals'; value: Value } | { op: 'at-least'; value: number };
  /** The meaning given to the observation. */
  emits: string;
  /** Meanings that must also hold, each observed at most `withinTicks` ago. */
  requires: { name: string; withinTicks: number }[];
}
export interface TraceCue {
  id: string;
  /** Breaks ties at one tick, then `id` does. */
  order: number;
  trigger: { type: 'time'; at: number } | { type: 'meaning'; name: string };
  /** Only on this branch, or on any when null. */
  branch: string | null;
  target: string;
  effect: string;
}
export interface Trace {
  schema: typeof TRACE_SCHEMA;
  id: string;
  evidenceClass: 'synthetic';
  take: { id: string; digest: string };
  ticksPerSecond: typeof V2_TICKS_PER_SECOND;
  frameRate: Rational;
  durationTicks: number;
  policy: {
    /** How this trace's authored frame times were turned into ticks. */
    rounding: Rounding;
    tieBreak: 'tick-order-id';
    /** An observation that arrives later than this after it happened is not acted on. */
    lateTicks: number;
    /** Largest accepted difference between a source's mapped clock and show time. */
    driftTicks: number;
    /** Delay between a decision and its simulated effect. A cancellation inside it always wins. */
    effectDelayTicks: number;
  };
  /** Every target names the state it is put in when authority is lost. */
  targets: { id: string; safe: string }[];
  sources: { id: string; map: ClockMap }[];
  authorities: string[];
  branches: string[];
  rules: Rule[];
  cues: TraceCue[];
  inputs: Input[];
}

export const traceDigest = (t: Trace): string => digest(t);
export const payloadDigest = (e: Pick<SensorEvent, 'kind' | 'value'>): string => digest({ kind: e.kind, value: e.value });

const COMMAND_KEYS: Record<Command['kind'], string[]> = {
  play: [], pause: [], interrupt: [], seek: ['to'], branch: ['branch'], authority: ['authority', 'online'], 'select-authority': ['authority'],
  cancel: ['cue'], arm: ['cue'], target: ['target', 'available'], calibrate: ['source', 'map'],
};
/** null for a value that JSON cannot hold. */
const digestOf = (v: unknown): string | null => { try { return digest(v); } catch { return null; } };
const LIMITS = { inputs: 10_000, items: 2_000 };
const isValue = (v: unknown): v is Value => typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));

export function validateTrace(v: unknown): Problem[] {
  const e = closed(v, ['schema', 'id', 'evidenceClass', 'take', 'ticksPerSecond', 'frameRate', 'durationTicks', 'policy', 'targets', 'sources', 'authorities', 'branches', 'rules', 'cues', 'inputs'], 'trace');
  if (e.length || !isRecord(v)) return e;
  const lists = ['targets', 'sources', 'authorities', 'branches', 'rules', 'cues', 'inputs'] as const;
  for (const k of lists) if (!Array.isArray(v[k])) e.push(problem('not-a-list', `trace.${k}`));
  e.push(...closed(v.take, ['id', 'digest'], 'trace.take'), ...closed(v.policy, ['rounding', 'tieBreak', 'lateTicks', 'driftTicks', 'effectDelayTicks'], 'trace.policy'), ...closed(v.frameRate, ['num', 'den'], 'trace.frameRate'));
  if (e.length) return e;
  const t = v as unknown as Trace, bad = (code: string, at: string, detail = ''): void => { e.push(problem(code, `trace.${at}`, detail)); };
  if (t.inputs.length > LIMITS.inputs || [t.targets, t.sources, t.rules, t.cues].some((x) => x.length > LIMITS.items)) return [problem('too-large', 'trace')];
  if (t.schema !== TRACE_SCHEMA) bad('schema', 'schema');
  if (!matches(t.id, ID)) bad('id', 'id');
  if (t.evidenceClass !== 'synthetic') bad('evidence-class', 'evidenceClass', 'a replay is never measured evidence');
  if (!matches(t.take.id, ID) || !matches(t.take.digest, HEX64)) bad('take', 'take');
  if (t.ticksPerSecond !== V2_TICKS_PER_SECOND) bad('clock', 'ticksPerSecond', 'convert a v1 score explicitly first');
  try { rate(t.frameRate); } catch { bad('rate', 'frameRate'); }
  if (!isUint(t.durationTicks, MAX_V2_TICK)) bad('duration', 'durationTicks');
  const p = t.policy;
  if (!oneOf(p.rounding, ROUNDINGS) || p.tieBreak !== 'tick-order-id' || ![p.lateTicks, p.driftTicks, p.effectDelayTicks].every((x) => isUint(x, MAX_V2_TICK))) bad('policy', 'policy');

  const shape = (list: readonly unknown[], keys: string[], at: string): void => list.forEach((x, i) => { e.push(...closed(x, keys, `trace.${at}[${i}]`)); });
  shape(t.targets, ['id', 'safe'], 'targets'); shape(t.sources, ['id', 'map'], 'sources');
  shape(t.rules, ['id', 'source', 'kind', 'when', 'emits', 'requires'], 'rules'); shape(t.cues, ['id', 'order', 'trigger', 'branch', 'target', 'effect'], 'cues');
  if (e.length) return e;
  const unique = (ids: unknown[], at: string): Set<unknown> => { if (!ids.every((x) => matches(x, ID)) || new Set(ids).size !== ids.length) bad('ids', at, 'valid and used once'); return new Set(ids); };
  const targets = unique(t.targets.map((x) => x.id), 'targets'), sources = unique(t.sources.map((x) => x.id), 'sources'), authorities = unique(t.authorities, 'authorities'), branches = unique(t.branches, 'branches');
  const cues = unique(t.cues.map((x) => x.id), 'cues');
  unique(t.rules.map((x) => x.id), 'rules');
  const names = new Set(t.rules.map((r) => r.emits));
  const map = (m: unknown, at: string): void => { const c = [...closed(m, ['sourceAt', 'showAt', 'ratio', 'valid'], `trace.${at}`)]; if (c.length || !isRecord((m as ClockMap).ratio) || !isRecord((m as ClockMap).valid) || clockMapProblem(m as ClockMap)) bad('calibration', at); };
  t.sources.forEach((s) => map(s.map, `sources.${s.id}`));
  t.targets.forEach((x) => { if (!x.safe) bad('safe-state', `targets.${x.id}`); });
  t.rules.forEach((r) => {
    if (!sources.has(r.source)) bad('unknown-source', `rules.${r.id}`, String(r.source));
    if (!r.kind || !matches(r.emits, ID) || !isRecord(r.when) || !(r.when.op === 'equals' ? isValue(r.when.value) : r.when.op === 'at-least' && Number.isFinite(r.when.value))) bad('rule', `rules.${r.id}`);
    if (!Array.isArray(r.requires) || !r.requires.every((q) => names.has(q?.name) && isUint(q.withinTicks, MAX_V2_TICK))) bad('prerequisite', `rules.${r.id}`);
  });
  t.cues.forEach((c) => {
    const g = c.trigger;
    if (!isUint(c.order, 1_000_000) || !c.effect) bad('cue', `cues.${c.id}`);
    if (!isRecord(g) || !(g.type === 'time' ? isUint(g.at) && g.at < t.durationTicks : g.type === 'meaning' && names.has(g.name))) bad('trigger', `cues.${c.id}`, 'a time before the end, or a meaning some rule gives');
    if (!targets.has(c.target)) bad('unknown-target', `cues.${c.id}`, String(c.target));
    if (c.branch !== null && !branches.has(c.branch)) bad('unknown-branch', `cues.${c.id}`, String(c.branch));
  });
  let seq = 0, wall = 0;
  const seen = new Map<string, string>();
  t.inputs.forEach((i, k) => {
    const at = `inputs[${k}]`;
    if (!isRecord(i) || !matches(i.id, ID) || !isUint(i.seq) || !isUint(i.wallTick, MAX_V2_TICK)) { bad('input', at); return; }
    // The same delivery may arrive twice. The same id with other content may not.
    const d = digestOf(i), before = seen.get(i.id);
    if (d === null) { bad('input', at, 'holds a value that is not JSON'); return; }
    if (before !== undefined) { if (before !== d) bad('conflicting-input', at, i.id); return; }
    seen.set(i.id, d);
    if (i.seq <= seq || i.wallTick < wall) bad('input-order', at, 'seq must rise and wallTick must not fall');
    seq = i.seq; wall = i.wallTick;
    if (i.kind === 'observation') {
      const c = closed(i, ['id', 'seq', 'wallTick', 'kind', 'event'], `trace.${at}`), x = c.length ? c : closed(i.event, ['id', 'source', 'sequence', 'sourceTime', 'expiresAfter', 'takeId', 'kind', 'value', 'payloadDigest'], `trace.${at}.event`);
      e.push(...x);
      if (!x.length && (!matches(i.event.id, ID) || !isUint(i.event.sequence) || !isUint(i.event.sourceTime) || !isUint(i.event.expiresAfter, MAX_V2_TICK) || !isValue(i.event.value) || !i.event.kind || !matches(i.event.payloadDigest, HEX64))) bad('event', at);
    } else if (i.kind === 'sync') {
      const c = closed(i, ['id', 'seq', 'wallTick', 'kind', 'source', 'sourceTime'], `trace.${at}`);
      e.push(...c);
      if (!c.length && (!sources.has(i.source) || !isUint(i.sourceTime))) bad('sync', at);
    } else if (i.kind === 'command') {
      const c = closed(i, ['id', 'seq', 'wallTick', 'kind', 'by', 'command'], `trace.${at}`), x = i.command;
      e.push(...c);
      if (c.length || !isRecord(x) || !Object.hasOwn(COMMAND_KEYS, x.kind)) { bad('command', at); return; }
      const w = closed(x, ['kind', ...COMMAND_KEYS[x.kind]], `trace.${at}.command`);
      e.push(...w);
      if (w.length) return;
      if (!authorities.has(i.by)) bad('unknown-authority', at, String(i.by));
      if (x.kind === 'seek' && !isUint(x.to, t.durationTicks)) bad('seek', at);
      if (x.kind === 'branch' && !branches.has(x.branch)) bad('unknown-branch', at, String(x.branch));
      if ((x.kind === 'authority' || x.kind === 'select-authority') && !authorities.has(x.authority)) bad('unknown-authority', at, String(x.authority));
      if ((x.kind === 'cancel' || x.kind === 'arm') && !cues.has(x.cue)) bad('unknown-cue', at, String(x.cue));
      if ((x.kind === 'authority' && typeof x.online !== 'boolean') || (x.kind === 'target' && typeof x.available !== 'boolean')) bad('command', at, 'must be true or false');
      if (x.kind === 'target' && !targets.has(x.target)) bad('unknown-target', at, String(x.target));
      if (x.kind === 'calibrate') { if (!sources.has(x.source)) bad('unknown-source', at, String(x.source)); map(x.map, at); }
    } else bad('input', at);
  });
  return e;
}
