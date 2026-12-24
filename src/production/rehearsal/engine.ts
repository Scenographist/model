/**
 * Replays a trace. Pure: the same trace gives the same ordered log in any
 * process, however it is split by checkpoints. Nothing here can reach a device.
 *
 * Order at one wall tick: inputs apply first, in `seq` order. Effects that are
 * due follow, then cues. Each step covers [from, to), so a cancellation that
 * arrives on the tick an effect is due still wins, and a restart exactly on a
 * cue's tick fires that cue once.
 */
import { byText, closed, digest, EvaluationRefused, problem } from '../../evaluation/contracts/check.ts';
import { sourceToShow, type ClockMap } from './clock.ts';
import { payloadDigest, traceDigest, validateTrace, type Command, type Input, type SensorEvent, type Trace, type TraceCue, type Value } from './trace.ts';

export type LogEntry = { wallTick: number; projectTick: number; run: number } & (
  | { layer: 'observation'; event: string; status: 'accepted' | 'duplicate' | 'quarantined' | 'stale' | 'late' | 'superseded' | 'from-the-future' | 'uncalibrated' | 'wrong-take' | 'corrupt' | 'unknown-source'; detail: string }
  | { layer: 'interpretation'; rule: string; event: string; meaning: string; status: 'holds' | 'held'; detail: string }
  | { layer: 'decision'; cue: string; status: 'scheduled' | 'suppressed' | 'cancelled'; detail: string; cause: string }
  /** What would have been sent. `simulated` is part of the record so that it cannot be read as an actuation. */
  | { layer: 'effect'; occurrence: string; cue: string; target: string; effect: string; simulated: true }
  | { layer: 'transport'; status: string; detail: string }
);
type Entry = LogEntry extends infer T ? T extends LogEntry ? Omit<T, 'wallTick' | 'projectTick' | 'run'> : never : never;

/** `via` lists every observation the cue rests on, through its prerequisites too. */
interface Pending { occurrence: string; cue: string; due: number; cause: string; via: string[] }
interface Support { name: string; tick: number; expires: number; via: string[] }
const own = <T>(r: Record<string, T>, k: string): T | undefined => (Object.hasOwn(r, k) ? r[k] : undefined);
/** Plain JSON, so a checkpoint can be stored and compared. */
export interface State {
  wall: number;
  project: number;
  /** Rises on every seek. An occurrence is one cue in one run. */
  run: number;
  playing: boolean;
  authority: string | null;
  online: string[];
  branch: string | null;
  /** Cue id to the project tick it fired on, within this run. */
  fired: Record<string, number>;
  cancelled: string[];
  pending: Pending[];
  /** Digest of the first observation seen under each source and id. */
  observed: Record<string, string>;
  quarantined: string[];
  lastSequence: Record<string, number>;
  latest: Record<string, { tick: number; sequence: number }>;
  /** By rule. A meaning holds while any rule that gives it does. */
  meanings: Record<string, Support>;
  unavailable: string[];
  values: Record<string, string>;
  maps: Record<string, ClockMap>;
  drifted: string[];
  inputs: Record<string, string>;
  cursor: number;
  log: LogEntry[];
}
export interface Checkpoint { schema: 'sceno.model.rehearsal-checkpoint/v1'; traceDigest: string; stateDigest: string; state: State }
export interface Replay {
  traceDigest: string;
  /** Digest of the whole ordered log. */
  logDigest: string;
  state: State;
  /** Effects that still have to be simulated: those not already listed as performed. */
  effects: Extract<LogEntry, { layer: 'effect' }>[];
  checkpoint: Checkpoint;
  evidenceClass: 'synthetic';
}

const start = (t: Trace): State => ({
  wall: 0, project: 0, run: 1, playing: false, authority: null, online: [], branch: null, fired: {}, cancelled: [], pending: [], observed: {}, quarantined: [], lastSequence: {}, latest: {}, meanings: {},
  unavailable: [], values: Object.fromEntries(t.targets.map((x) => [x.id, x.safe])), maps: Object.fromEntries(t.sources.map((s) => [s.id, s.map])), drifted: [], inputs: {}, cursor: 0, log: [],
});

class Machine {
  readonly t: Trace;
  readonly s: State;
  readonly timed: (TraceCue & { trigger: { type: 'time'; at: number } })[];
  constructor(t: Trace, s: State) {
    this.t = t;
    this.s = s;
    this.timed = t.cues.filter((c): c is Machine['timed'][number] => c.trigger.type === 'time').sort((a, b) => a.trigger.at - b.trigger.at || a.order - b.order || byText(a.id, b.id));
  }
  log(e: Entry): void { this.s.log.push({ wallTick: this.s.wall, projectTick: this.s.project, run: this.s.run, ...e } as LogEntry); }

  advance(to: number): void {
    const s = this.s;
    for (;;) {
      // The earliest thing before `to`: an effect that is due, or the next cue while playing.
      const due = [...s.pending].sort((a, b) => a.due - b.due)[0];
      const cue = s.playing ? this.timed.find((c) => c.trigger.at >= s.project && !Object.hasOwn(s.fired, c.id)) : undefined;
      const cueWall = cue ? s.wall + cue.trigger.at - s.project : Infinity, endWall = s.playing ? s.wall + this.t.durationTicks - s.project : Infinity;
      const next = Math.min(due?.due ?? Infinity, cueWall, endWall);
      if (next >= to) break;
      this.move(next);
      if (due && due.due === next) this.perform(due);
      else if (cue && cueWall === next) this.decide(cue, 'time');
      else { s.playing = false; this.log({ layer: 'transport', status: 'ended', detail: '' }); }
    }
    this.move(to);
  }
  move(to: number): void { if (this.s.playing) this.s.project += to - this.s.wall; this.s.wall = to; }

  perform(p: Pending): void {
    const cue = this.t.cues.find((c) => c.id === p.cue)!;
    this.s.pending = this.s.pending.filter((x) => x !== p);
    this.s.values[cue.target] = cue.effect;
    this.log({ layer: 'effect', occurrence: p.occurrence, cue: cue.id, target: cue.target, effect: cue.effect, simulated: true });
  }

  decide(cue: TraceCue, cause: string, via: string[] = []): void {
    const s = this.s;
    const no = !s.authority ? 'no-authority' : s.cancelled.includes(cue.id) ? 'cancelled' : cue.branch !== null && cue.branch !== s.branch ? 'other-branch' : s.unavailable.includes(cue.target) ? 'target-unavailable' : null;
    // A time cue whose moment has gone does not fire late. One that waits for a meaning may still fire later.
    if (!no || cue.trigger.type === 'time') s.fired[cue.id] = s.project;
    if (no) { this.log({ layer: 'decision', cue: cue.id, status: 'suppressed', detail: no, cause }); return; }
    s.pending.push({ occurrence: `${s.run}/${cue.id}`, cue: cue.id, due: s.wall + this.t.policy.effectDelayTicks, cause, via });
    this.log({ layer: 'decision', cue: cue.id, status: 'scheduled', detail: '', cause });
  }
  drop(which: (p: Pending) => boolean, why: string): void {
    for (const p of this.s.pending.filter(which)) this.log({ layer: 'decision', cue: p.cue, status: 'cancelled', detail: why, cause: p.cause });
    this.s.pending = this.s.pending.filter((p) => !which(p));
  }

  observe(e: SensorEvent): void {
    const s = this.s, key = `${e.source}/${e.id}`, p = this.t.policy, d = digest(e);
    const say = (status: Extract<LogEntry, { layer: 'observation' }>['status'], detail = ''): void => this.log({ layer: 'observation', event: key, status, detail });
    if (!Object.hasOwn(s.maps, e.source)) return say('unknown-source');
    if (s.quarantined.includes(key)) return say('quarantined', 'this id already conflicted');
    if (Object.hasOwn(s.observed, key)) {
      if (s.observed[key] === d) return say('duplicate');
      // Neither version can be trusted, so whatever the first one started is withdrawn.
      s.quarantined.push(key);
      for (const [rule, m] of Object.entries(s.meanings)) if (m.via.includes(key)) delete s.meanings[rule];
      say('quarantined', 'the same id arrived with different content');
      this.drop((x) => x.via.includes(key), 'an observation it rests on was quarantined');
      return;
    }
    s.observed[key] = d;
    if (e.payloadDigest !== payloadDigest(e)) return say('corrupt', 'the payload does not match its digest');
    if (e.takeId !== this.t.take.id) return say('wrong-take', e.takeId);
    if (s.drifted.includes(e.source)) return say('uncalibrated', 'the source clock has drifted');
    const tick = sourceToShow(e.sourceTime, s.maps[e.source]!);
    if (tick === null) return say('uncalibrated', 'outside the calibrated range');
    if (tick > s.wall + p.driftTicks) return say('from-the-future', `${tick - s.wall} ticks ahead`);
    const last = own(s.lastSequence, e.source), gap = last !== undefined && e.sequence > last + 1 ? `${e.sequence - last - 1} missing before this one` : '';
    s.lastSequence[e.source] = Math.max(last ?? 0, e.sequence);
    const age = s.wall - tick, topic = `${e.source}/${e.kind}`;
    if (age > e.expiresAfter) return say('stale', `${age} ticks old, valid for ${e.expiresAfter}`);
    if (age > p.lateTicks) return say('late', `${age} ticks old, limit ${p.lateTicks}`);
    const newest = own(s.latest, topic);
    if (newest && (newest.tick > tick || (newest.tick === tick && newest.sequence > e.sequence))) return say('superseded', 'a newer observation was already used');
    s.latest[topic] = { tick, sequence: e.sequence };
    say('accepted', gap);
    this.interpret(e, key, tick);
  }

  interpret(e: SensorEvent, key: string, tick: number): void {
    const s = this.s, met = (w: { op: string; value: Value }): boolean => (w.op === 'equals' ? e.value === w.value : typeof e.value === 'number' && e.value >= (w.value as number));
    for (const r of this.t.rules.filter((x) => x.source === e.source && x.kind === e.kind)) {
      if (!met(r.when)) { delete s.meanings[r.id]; continue; }
      const support = r.requires.map((q) => Object.values(s.meanings).filter((m) => m.name === q.name && s.wall - m.tick <= q.withinTicks && s.wall <= m.expires).sort((a, b) => b.tick - a.tick || byText(a.via.join(), b.via.join()))[0]);
      const missing = r.requires.find((_, k) => !support[k]);
      if (missing) { this.log({ layer: 'interpretation', rule: r.id, event: key, meaning: r.emits, status: 'held', detail: `${missing.name} is missing or too old` }); continue; }
      const via = [...new Set([key, ...support.flatMap((m) => m!.via)])].sort(byText);
      s.meanings[r.id] = { name: r.emits, tick, expires: tick + e.expiresAfter, via };
      this.log({ layer: 'interpretation', rule: r.id, event: key, meaning: r.emits, status: 'holds', detail: '' });
      const cues = this.t.cues.filter((c) => c.trigger.type === 'meaning' && c.trigger.name === r.emits).sort((a, b) => a.order - b.order || byText(a.id, b.id));
      for (const c of cues) {
        if (!s.playing) this.log({ layer: 'decision', cue: c.id, status: 'suppressed', detail: 'not-playing', cause: key });
        else if (Object.hasOwn(s.fired, c.id)) this.log({ layer: 'decision', cue: c.id, status: 'suppressed', detail: 'already-fired', cause: key });
        else this.decide(c, key, via);
      }
    }
  }

  command(c: Command, by: string): void {
    const s = this.s, note = (status: string, detail = ''): void => this.log({ layer: 'transport', status, detail });
    // Anyone may stop. Everything else needs the selected authority, except choosing one.
    const stops = c.kind === 'pause' || c.kind === 'interrupt' || c.kind === 'cancel' || c.kind === 'authority' || c.kind === 'target' && !c.available;
    if (!stops && c.kind !== 'select-authority' && by !== s.authority) return note('refused', `${c.kind}: ${by} is not the selected authority`);
    switch (c.kind) {
      case 'play':
        if (this.t.branches.length && !s.branch) return note('refused', 'play: choose a branch first');
        s.playing = true;
        return note('playing');
      case 'pause': case 'interrupt':
        s.playing = false;
        this.drop(() => true, c.kind);
        return note(c.kind === 'pause' ? 'paused' : 'interrupted');
      case 'seek': {
        s.playing = false;
        this.drop(() => true, 'seek');
        s.run++;
        // As in the product: earlier time cues count as passed without firing, later ones are armed again.
        s.fired = Object.fromEntries(Object.entries(s.fired).filter(([, at]) => at < c.to));
        for (const x of this.timed) if (x.trigger.at < c.to) s.fired[x.id] ??= x.trigger.at;
        s.project = c.to;
        return note('sought', String(c.to));
      }
      case 'branch':
        if (s.playing) return note('refused', 'branch: pause first');
        s.branch = c.branch;
        return note('branch', c.branch);
      case 'authority':
        s.online = s.online.filter((x) => x !== c.authority);
        if (c.online) { s.online.push(c.authority); s.online.sort(byText); return note('authority-online', c.authority); }
        if (s.authority !== c.authority) return note('authority-offline', c.authority);
        s.authority = null;
        s.playing = false;
        this.drop(() => true, 'authority-lost');
        for (const x of this.t.targets) s.values[x.id] = x.safe;
        return note('safe-state', 'the selected authority was lost; select one and play again');
      case 'select-authority':
        if (s.playing || !s.online.includes(c.authority) || by !== c.authority) return note('refused', 'select-authority: it must be online, select itself, and the show must be paused');
        s.authority = c.authority;
        return note('authority', c.authority);
      case 'cancel':
        if (!s.cancelled.includes(c.cue)) s.cancelled.push(c.cue);
        this.drop((p) => p.cue === c.cue, 'cancel');
        return note('cancelled', c.cue);
      case 'arm':
        s.cancelled = s.cancelled.filter((x) => x !== c.cue);
        return note('armed', c.cue);
      case 'target':
        s.unavailable = s.unavailable.filter((x) => x !== c.target);
        if (c.available) return note('target-available', c.target);
        s.unavailable.push(c.target);
        this.drop((p) => this.t.cues.find((x) => x.id === p.cue)!.target === c.target, 'target-unavailable');
        return note('target-unavailable', c.target);
      case 'calibrate':
        s.maps[c.source] = c.map;
        s.drifted = s.drifted.filter((x) => x !== c.source);
        return note('calibrated', c.source);
    }
  }

  apply(i: Input): void {
    const s = this.s, d = digest(i);
    if (Object.hasOwn(s.inputs, i.id)) { this.log({ layer: 'transport', status: 'input-repeated', detail: i.id }); return; }
    s.inputs[i.id] = d;
    if (i.kind === 'command') this.command(i.command, i.by);
    else if (i.kind === 'observation') this.observe(i.event);
    else {
      const tick = sourceToShow(i.sourceTime, s.maps[i.source]!), off = tick === null ? null : tick - s.wall;
      if (off !== null && Math.abs(off) <= this.t.policy.driftTicks) return;
      if (!s.drifted.includes(i.source)) s.drifted.push(i.source);
      this.log({ layer: 'transport', status: 'clock-drift', detail: `${i.source}: ${off === null ? 'outside the calibrated range' : `${off} ticks`}` });
    }
  }
}

export interface ReplayOptions {
  /** Stop before this wall tick. Everything at the tick itself is left for the next step. */
  through: number;
  from?: Checkpoint;
  /** Occurrences the outside world already received, from its own journal. They stay in the log and are not returned again. */
  performed?: readonly string[];
}

/** Whether a checkpoint can be read at all. Its digest shows that it was not altered by accident, not who made it. */
function checkpointProblem(c: Checkpoint, trace: Trace): string | null {
  if (closed(c, ['schema', 'traceDigest', 'stateDigest', 'state'], 'from').length || c.schema !== 'sceno.model.rehearsal-checkpoint/v1') return 'checkpoint';
  const want = start(trace) as unknown as Record<string, unknown>, got = c.state as unknown;
  if (closed(got, Object.keys(want), 'from.state').length) return 'checkpoint';
  const kind = (v: unknown): string => (Array.isArray(v) ? 'list' : v === null ? 'null' : typeof v);
  for (const [k, v] of Object.entries(want)) { const g = (got as Record<string, unknown>)[k]; if (kind(g) !== kind(v) && !(v === null && typeof g === 'string')) return 'checkpoint'; }
  let d: string;
  try { d = digest(got); } catch { return 'checkpoint'; }
  return d === c.stateDigest ? null : 'checkpoint-changed';
}

export function replay(trace: Trace, o: ReplayOptions): Replay {
  const invalid = validateTrace(trace);
  if (invalid.length) throw new EvaluationRefused(invalid);
  const td = traceDigest(trace), from = o.from, broken = from ? checkpointProblem(from, trace) : null;
  if (broken) throw new EvaluationRefused([problem(broken, 'from')]);
  if (from && from.traceDigest !== td) throw new EvaluationRefused([problem('checkpoint-of-another-trace', 'from')]);
  const s = structuredClone(from?.state ?? start(trace));
  if (!Number.isSafeInteger(o.through) || o.through < s.wall) throw new EvaluationRefused([problem('through', 'through', `must be a tick from ${s.wall}`)]);
  const m = new Machine(structuredClone(trace), s), before = s.log.length;
  while (s.cursor < trace.inputs.length) {
    const i = m.t.inputs[s.cursor]!;
    // A repeated delivery applies when it is read. Its wall tick belongs to the first delivery.
    if (Math.max(i.wallTick, s.wall) >= o.through) break;
    m.advance(Math.max(i.wallTick, s.wall));
    m.apply(i);
    s.cursor++;
  }
  m.advance(o.through);
  const performed = new Set(o.performed ?? []);
  return {
    traceDigest: td, logDigest: digest(s.log), state: s, evidenceClass: 'synthetic',
    effects: s.log.slice(before).filter((e): e is Extract<LogEntry, { layer: 'effect' }> => e.layer === 'effect' && !performed.has(e.occurrence)),
    checkpoint: { schema: 'sceno.model.rehearsal-checkpoint/v1', traceDigest: td, stateDigest: digest(s), state: structuredClone(s) },
  };
}

export interface OrderReport { matches: boolean; missing: string[]; unexpected: string[]; repeated: string[]; firstOutOfOrder: string | null }
/** Compares the effects of a replay with an order someone wrote down independently. */
export function compareOrder(expected: readonly string[], log: readonly LogEntry[]): OrderReport {
  const got = log.flatMap((e) => (e.layer === 'effect' ? [e.occurrence] : []));
  const missing = expected.filter((x) => !got.includes(x)), unexpected = [...new Set(got.filter((x) => !expected.includes(x)))], repeated = [...new Set(got.filter((x, i) => got.indexOf(x) !== i))];
  const a = expected.filter((x) => got.includes(x)), b = [...new Set(got)].filter((x) => expected.includes(x)), k = a.findIndex((x, i) => x !== b[i]);
  return { matches: !missing.length && !unexpected.length && !repeated.length && k < 0, missing, unexpected, repeated, firstOutOfOrder: k < 0 ? null : b[k]! };
}
