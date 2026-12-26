import { sha256 } from '../../../src/evaluation/contracts/check.ts';
import { payloadDigest, TRACE_SCHEMA, type Command, type Input, type SensorEvent, type Trace } from '../../../src/production/rehearsal/index.ts';

export const S = 48_000;
let n = 0;
type Draft = { wallTick: number } & ({ kind: 'observation'; event: SensorEvent } | { kind: 'sync'; source: string; sourceTime: number } | { kind: 'command'; by: string; command: Command });
/** Numbers inputs in the order given. */
export const inputs = (...list: Draft[]): Input[] => list.map((x, i) => ({ id: `in-${i + 1}`, seq: i + 1, ...x }) as Input);
export const cmd = (wallTick: number, command: Command, by = 'desk-a'): Draft => ({ wallTick, kind: 'command', by, command });
/** The door sensor counts milliseconds; its zero is show tick zero. */
export function see(wallTick: number, over: Partial<SensorEvent> & { ms?: number } = {}): Draft {
  const { ms, ...rest } = over, e = { id: `e-${++n}`, source: 'door', sequence: n, sourceTime: ms ?? Math.floor(wallTick / 48), expiresAfter: 2 * S, takeId: 'take-1', kind: 'people', value: 1, ...rest };
  return { wallTick, kind: 'observation', event: { payloadDigest: payloadDigest(e), ...e } };
}
export const begin = (at = 0, branch = 'main'): Draft[] => [cmd(at, { kind: 'authority', authority: 'desk-a', online: true }), cmd(at, { kind: 'select-authority', authority: 'desk-a' }), cmd(at, { kind: 'branch', branch }), cmd(at, { kind: 'play' })];
export function trace(list: Draft[], over: Partial<Trace> = {}): Trace {
  return {
    schema: TRACE_SCHEMA, id: 'three-room-visit', evidenceClass: 'synthetic', take: { id: 'take-1', digest: sha256('take-1') }, ticksPerSecond: 48_000, frameRate: { num: 24, den: 1 }, durationTicks: 10 * S,
    policy: { rounding: 'nearest', tieBreak: 'tick-order-id', lateTicks: S / 2, driftTicks: 480, effectDelayTicks: 100 },
    targets: [{ id: 'lamp', safe: 'off' }, { id: 'sound', safe: 'silent' }, { id: 'screen', safe: 'black' }],
    sources: [{ id: 'door', map: { sourceAt: 0, showAt: 0, ratio: { num: 48, den: 1 }, valid: { from: 0, to: 60_000 } } }, { id: 'floor', map: { sourceAt: 0, showAt: 0, ratio: { num: 1, den: 1 }, valid: { from: 0, to: 60 * S } } }],
    authorities: ['desk-a', 'desk-b'], branches: ['main', 'short'],
    rules: [
      { id: 'arrival', source: 'door', kind: 'people', when: { op: 'at-least', value: 1 }, emits: 'visitor-present', requires: [] },
      { id: 'step', source: 'floor', kind: 'pressure', when: { op: 'equals', value: true }, emits: 'visitor-at-plinth', requires: [{ name: 'visitor-present', withinTicks: S }] },
    ],
    cues: [
      { id: 'lights-up', order: 0, trigger: { type: 'time', at: 1 * S }, branch: null, target: 'lamp', effect: 'warm' },
      { id: 'music', order: 1, trigger: { type: 'time', at: 1 * S }, branch: null, target: 'sound', effect: 'theme' },
      { id: 'film', order: 0, trigger: { type: 'time', at: 3 * S }, branch: 'main', target: 'screen', effect: 'film' },
      { id: 'credits', order: 0, trigger: { type: 'time', at: 3 * S }, branch: 'short', target: 'screen', effect: 'credits' },
      { id: 'greet', order: 0, trigger: { type: 'meaning', name: 'visitor-present' }, branch: null, target: 'sound', effect: 'welcome' },
      { id: 'reveal', order: 0, trigger: { type: 'meaning', name: 'visitor-at-plinth' }, branch: null, target: 'lamp', effect: 'spot' },
    ],
    inputs: inputs(...list), ...over,
  };
}
