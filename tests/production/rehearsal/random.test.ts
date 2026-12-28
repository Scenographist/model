// Random rehearsals (#30). What may happen is worked out from the inputs alone, not by the engine.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { payloadDigest, replay, type Checkpoint, type Command, type LogEntry, type SensorEvent, type Trace } from '../../../src/production/rehearsal/index.ts';
import { random } from '../../scene/three.ts';
import { cmd, inputs, trace } from './helpers.ts';

const LATE = 30, AHEAD = 10, DURATION = 300;
type Draft = Parameters<typeof trace>[0][number];

/** One door sensor on the show's own clock, six cues, one operator. Coarse times make ties common. */
function rehearsal(r: ReturnType<typeof random>, delay: number): { t: Trace; end: number; sent: SensorEvent[] } {
  const list: Draft[] = [], sent: SensorEvent[] = [], begin = (wall: number) => { for (const c of [{ kind: 'authority', authority: 'desk-a', online: true }, { kind: 'select-authority', authority: 'desk-a' }, { kind: 'play' }] as Command[]) list.push(cmd(wall, c)); };
  let wall = 0;
  begin(0);
  for (let k = 0; k < 25; k++) {
    wall += 5 * r.int(4);
    const x = r.next(), say = (c: Command) => list.push(cmd(wall, c));
    if (x < 0.1 && sent.length) list.push({ wallTick: wall, kind: 'observation', event: r.pick(sent) });
    else if (x < 0.5) {
      const kind = r.pick(['enter', 'near']), value = kind === 'enter' ? r.next() < 0.8 : r.int(4);
      // Few ids, so that one id sometimes comes back with other content.
      const e: SensorEvent = { id: `e${r.int(30)}`, source: 'door', sequence: k, sourceTime: Math.max(0, wall - 10 * r.int(6) + 30 * r.int(2)), expiresAfter: r.pick([20, 200]), takeId: r.next() < 0.95 ? 'take-1' : 'take-2', kind, value, payloadDigest: r.next() < 0.95 ? payloadDigest({ kind, value }) : '0'.repeat(64) };
      sent.push(e); list.push({ wallTick: wall, kind: 'observation', event: e });
    } else if (x < 0.6) say({ kind: 'cancel', cue: `c${r.int(6)}` });
    else if (x < 0.67) say({ kind: 'arm', cue: `c${r.int(6)}` });
    else if (x < 0.74) say({ kind: 'target', target: r.pick(['lamp', 'sound', 'screen']), available: r.next() < 0.5 });
    else if (x < 0.8) say({ kind: 'seek', to: 10 * r.int(30) });
    else if (x < 0.84) say({ kind: 'pause' });
    else if (x < 0.97) say({ kind: 'play' });
    else { say({ kind: 'authority', authority: 'desk-a', online: false }); if (r.next() < 0.8) begin(wall); }
  }
  const base = trace([]);
  return {
    end: wall + 100, sent,
    t: {
      ...base, durationTicks: DURATION, branches: [], inputs: inputs(...list), policy: { ...base.policy, lateTicks: LATE, driftTicks: AHEAD, effectDelayTicks: delay },
      sources: [{ id: 'door', map: { sourceAt: 0, showAt: 0, ratio: { num: 1, den: 1 }, valid: { from: 0, to: 100_000 } } }],
      rules: [{ id: 'r0', source: 'door', kind: 'enter', when: { op: 'equals', value: true }, emits: 'm0', requires: [] }, { id: 'r1', source: 'door', kind: 'near', when: { op: 'at-least', value: 2 }, emits: 'm1', requires: r.next() < 0.5 ? [{ name: 'm0', withinTicks: 200 }] : [] }],
      cues: Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, order: r.int(2), trigger: i % 2 ? { type: 'time' as const, at: 10 * r.int(30) } : { type: 'meaning' as const, name: `m${r.int(2)}` }, branch: null, target: r.pick(['lamp', 'sound', 'screen']), effect: `f${i}` })),
    },
  };
}

test('250 random rehearsals: every effect was allowed by what had arrived, once, and cutting changes nothing', () => {
  const r = random(30), seen = { timed: 0, sensed: 0 };
  for (let n = 0; n < 250; n++) {
    const delay = 10 * r.int(4), { t, end, sent } = rehearsal(r, delay), full = replay(t, { through: end }), log = full.state.log, effects = log.filter((e): e is Extract<LogEntry, { layer: 'effect' }> => e.layer === 'effect');
    assert.equal(new Set(effects.map((e) => e.occurrence)).size, effects.length, `${n}: an effect twice in one run`);
    for (const e of effects) {
      const what = `${n}: ${e.occurrence} at ${e.wallTick}`, cue = t.cues.find((c) => c.id === e.cue)!, cancelled = new Set<string>(), gone = new Set<string>();
      let led = false, moving = false, since = 0;
      // Everything that arrived up to this tick counts, also on the tick itself.
      for (const i of t.inputs) if (i.kind === 'command' && i.wallTick <= e.wallTick) {
        const c = i.command, stop = () => { moving = false; since = i.wallTick; };
        if (c.kind === 'cancel') cancelled.add(c.cue); else if (c.kind === 'arm' && led) cancelled.delete(c.cue);
        else if (c.kind === 'target') { if (!c.available) gone.add(c.target); else if (led) gone.delete(c.target); }
        else if (c.kind === 'authority' && !c.online) { led = false; stop(); } else if (c.kind === 'select-authority') led ||= true;
        else if (c.kind === 'pause') stop(); else if (c.kind === 'seek' && led) stop(); else if (c.kind === 'play' && led && !moving) { moving = true; since = i.wallTick; }
      }
      assert.ok(led, `${what}: nobody was in charge`); assert.ok(!cancelled.has(e.cue), `${what}: it was cancelled`); assert.ok(!gone.has(e.target), `${what}: its target was gone`);
      assert.ok(moving && e.wallTick - delay >= since, `${what}: the show stood still when it was decided or since`);
      const why = log.findLast((x) => x.layer === 'decision' && x.cue === e.cue && x.status === 'scheduled' && x.wallTick <= e.wallTick) as Extract<LogEntry, { layer: 'decision' }>;
      assert.equal(e.wallTick - why.wallTick, delay, what);
      if (cue.trigger.type === 'time') { assert.equal(why.projectTick, cue.trigger.at, what); seen.timed++; continue; }
      const meaning = cue.trigger.name, now = why.wallTick;
      assert.ok(sent.some((x) => `door/${x.id}` === why.cause && x.takeId === 'take-1' && x.payloadDigest === payloadDigest(x) && now - x.sourceTime <= Math.min(LATE, x.expiresAfter) && x.sourceTime - now <= AHEAD && (meaning === 'm0' ? x.kind === 'enter' && x.value === true : x.kind === 'near' && Number(x.value) >= 2)), `${what}: ${why.cause} could not start it`);
      seen.sensed++;
    }
    let from: Checkpoint | undefined, got: string[] = [];
    for (let to = r.int(20); ; to += 1 + r.int(25)) {
      const part = replay(t, { through: Math.min(to, end), ...(from ? { from } : {}) });
      got.push(...part.effects.map((e) => e.occurrence)); from = JSON.parse(JSON.stringify(part.checkpoint)) as Checkpoint;
      if (to >= end) { assert.equal(part.logDigest, full.logDigest, `${n}: cut into pieces`); break; }
    }
    assert.deepEqual(got, effects.map((e) => e.occurrence), `${n}: effects of the pieces`);
  }
  assert.ok(seen.timed > 80 && seen.sensed > 50, JSON.stringify(seen));
});
