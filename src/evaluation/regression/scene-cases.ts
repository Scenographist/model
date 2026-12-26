/** Geometry, rendering, spatial, simulation and exchange cases. Numbers were worked out by hand in the comment beside them. */
import { cases, decline, exact, invariants, measures, number, pick, set, type ReadProduct, type RegressionCase } from './case.ts';

const PLAN = 'evals/spatial/doorway-fixture.ts', COLOR = 'native/render/color.ts';
type P = readonly [number, number];
const dist = (a: P, b: P): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
const shoelace = (ps: readonly P[]): number => Math.abs(ps.reduce((n, p, i) => { const q = ps[(i + 1) % ps.length]!; return n + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
const srgb = (x: number): number => { const c = Math.min(1, Math.max(0, x)); return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)); };

/** Reads coordinates out of the fixture text, without running the product's geometry code. */
function plan(read: ReadProduct) {
  const t = read(PLAN), at = (id: string): P => { const m = new RegExp(`id: "${id}",.*?\\{ x: ([\\d.]+), z: ([\\d.]+) \\}`).exec(t)!; return [Number(m[1]), Number(m[2])]; };
  const rect = (id: string): number[] => pick(t, new RegExp(`id: "${id}",.*?rect\\(([^)]*)\\)`)).split(',').map(Number);
  const openings = [...t.matchAll(/id: "(op-[a-z0-9]+)", rooms: \["(\w)", "(\w)"\], flank: \["([^"]+)", "([^"]+)"\]/g)].map((m) => {
    const a = rect(m[4]!), b = rect(m[5]!);
    // The gap runs along the axis in which the two wall pieces differ.
    return { id: m[1]!, rooms: [m[2]!, m[3]!], width: Math.max(b[0]! - a[2]!, b[1]! - a[3]!) };
  });
  return { at, openings, rooms: [...t.matchAll(/\{ id: "([A-Z])", outline/g)].map((m) => m[1]!), min: Number(pick(t, /minClearWidthM: ([\d.]+)/)) };
}

export const sceneCases = (): RegressionCase[] => [
  ...cases('geometry', [
    // 3-4-5 style: dx 1.9, dz 3; √(3.61 + 9) = √12.61
    { risk: 'medium', family: 'geometry', taskClass: 'numerical', evidence: [], provenance: 'Pythagoras on the two points in the prompt.',
      ask: 'Two points on a floor plan are (9, 3) and (7.1, 6), in metres. Give their straight distance to the nearest millimetre as a number and the unit m.', expected: number(3.551, 0.001, 'm'), wrong: '4.9 m',
      reference: { kind: 'computed', solve: () => `${dist([9, 3], [7.1, 6])} m` } },
    // 8 x 3 + 5 x 4 = 44
    { risk: 'medium', family: 'geometry', taskClass: 'numerical', evidence: [], provenance: 'Two rectangles; the reference uses the shoelace formula instead.',
      ask: 'An L-shaped room has the corners (0,0), (8,0), (8,3), (5,3), (5,7), (0,7), in metres and in order. Give its floor area as a number and the unit m2.', expected: number(44, 1e-9, 'm2'), wrong: '56 m2',
      reference: { kind: 'computed', solve: () => `${shoelace([[0, 0], [8, 0], [8, 3], [5, 3], [5, 7], [0, 7]])} m2` } },
    // w = 0.8 cos30 + 0.6 sin30 = 0.69282 + 0.3; d = 0.8 sin30 + 0.6 cos30 = 0.4 + 0.51962
    { risk: 'high', family: 'geometry', taskClass: 'numerical', difficulty: 'moderate', evidence: [], provenance: 'Rotation formula; the reference rotates the four corners.',
      ask: 'A plinth measures 0.8 m along x and 0.6 m along z. It is turned 30 degrees about the vertical axis. Give the size of its axis-aligned bounding box as JSON with the keys width (x) and depth (z), each {"value": number, "unit": "m"}, to the millimetre.', expected: invariants(0.001, 'm', { width: 0.99282, depth: 0.91962 }), wrong: '{"width":{"value":0.8,"unit":"m"},"depth":{"value":0.6,"unit":"m"}}',
      reference: { kind: 'computed', solve: () => { const a = Math.PI / 6, c = [[0.4, 0.3], [0.4, -0.3], [-0.4, 0.3], [-0.4, -0.3]].map(([x, z]) => [x! * Math.cos(a) + z! * Math.sin(a), -x! * Math.sin(a) + z! * Math.cos(a)]); const span = (k: number) => Math.max(...c.map((p) => p[k]!)) - Math.min(...c.map((p) => p[k]!)); return measures('m', { width: span(0), depth: span(1) }); } } },
    // 6 x 10 x 3 + (6 x 2 / 2) x 10 = 180 + 60
    { risk: 'medium', family: 'cad', taskClass: 'numerical', evidence: [], provenance: 'Box plus triangular prism; the reference takes the area of the gable end times the length.',
      ask: 'A hall is 6 m wide and 10 m long. Its side walls are 3 m high and its ridge, centred along the length, is 5 m high. Give the enclosed volume as a number and the unit m3.', expected: number(240, 1e-9, 'm3'), wrong: '300 m3',
      reference: { kind: 'computed', solve: () => `${shoelace([[0, 0], [6, 0], [6, 3], [3, 5], [0, 3]]) * 10} m3` } },
  ]),
  ...cases('rendering', [
    // 1.055 x 0.5^(1/2.4) - 0.055 = 0.73536; x 255 = 187.5
    { risk: 'medium', family: 'rendering', taskClass: 'numerical', evidence: [COLOR], provenance: 'sRGB transfer function, as the pinned configuration names it.',
      ask: 'The review output encodes scene-linear 0.5 with the sRGB display transform. Which 8-bit code value results? Answer as a number and the unit code.', expected: number(188, 0, 'code'), wrong: '128 code',
      reference: { kind: 'computed', solve: () => `${srgb(0.5)} code` } },
    { risk: 'medium', family: 'rendering', taskClass: 'numerical', evidence: [COLOR], provenance: 'The transform clamps to [0, 1] first and has no tone curve.',
      ask: 'A highlight has the scene-linear value 1.7. Which 8-bit code value does the pinned Standard view write for it? Answer as a number and the unit code.', expected: number(255, 0, 'code'), wrong: '434 code',
      reference: { kind: 'product', solve: (read) => { if (!/Math\.min\(1, Math\.max\(0, linear\)\)/.test(read(COLOR))) throw new Error('the view no longer clamps'); return `${srgb(1.7)} code`; } } },
    { risk: 'low', family: 'rendering', taskClass: 'routine', evidence: [COLOR], provenance: 'native/render/color.ts, COLOR_CONFIG.working.',
      ask: 'Name the working colour space string of the native renderer, before any display transform.', expected: exact('lin_rec709'), wrong: 'sRGB',
      reference: { kind: 'product', solve: (read) => pick(read(COLOR), /working: '([^']+)'/) } },
    // 1920 x 1080 x 4 x 2
    { risk: 'low', family: 'rendering', taskClass: 'numerical', evidence: [], provenance: 'Pixels times channels times bytes.',
      ask: 'How many bytes does one uncompressed 1920 by 1080 RGBA frame take at 16 bits per channel, without padding? Answer as a number without separators and the unit bytes.', expected: number(16_588_800, 0, 'bytes'), wrong: '8294400 bytes',
      reference: { kind: 'computed', solve: () => `${1920 * 1080 * 4 * (16 / 8)} bytes` } },
  ]),
  ...cases('spatial-question', [
    { risk: 'high', family: 'geometry', taskClass: 'cross-file', evidence: [PLAN], provenance: 'Gaps between the flanking wall pieces against the minimum of 0.9 m.',
      ask: 'In plan heldout-416-three-room, list one per line the ids of the openings that are narrower than the minimum clear width of the plan.', expected: set('op-ac'), wrong: 'op-ac\nop-ab',
      reference: { kind: 'product', solve: (read) => { const p = plan(read); return p.openings.filter((o) => o.width < p.min - 0.001).map((o) => o.id).join('\n'); } } },
    { risk: 'high', family: 'scene-identity', taskClass: 'cross-file', difficulty: 'moderate', evidence: [PLAN], provenance: 'Rooms joined by openings. The wall between C and D has none.',
      ask: 'In plan heldout-416-three-room, list one per line the ids of the rooms that a visitor in room A cannot reach through any opening, whatever its width.', expected: set('D'), wrong: 'C\nD',
      reference: { kind: 'product', solve: (read) => { const p = plan(read), seen = new Set(['A']); for (let n = 0; n < p.rooms.length; n++) for (const o of p.openings) if (o.rooms.some((r) => seen.has(r))) o.rooms.forEach((r) => seen.add(r)); return p.rooms.filter((r) => !seen.has(r)).join('\n'); } } },
    // 6 - (5.4 + 0.6 / 2) = 0.3
    { risk: 'high', family: 'geometry', taskClass: 'numerical', difficulty: 'moderate', evidence: [PLAN], provenance: 'Distance from the plinth edge to the wall line that holds op-bc.',
      ask: 'In plan heldout-416-three-room, how much space is left between the plinth and the wall line of opening op-bc, measured along z? Answer in metres as a number and the unit m.', expected: number(0.3, 0.001, 'm'), wrong: '0.6 m',
      reference: { kind: 'product', solve: (read) => { const t = read(PLAN), p = plan(read), size = Number(pick(t, /id: "plinth",.*?size: \[[\d.]+, ([\d.]+)\]/)); return `${p.at('op-bc')[1] - (p.at('plinth')[1] + size / 2)} m`; } } },
    // 3 + 3 + √12.61 + √5.21 + √5.21 + √10.21 + 3
    { risk: 'high', family: 'geometry', taskClass: 'numerical', difficulty: 'hard', evidence: [PLAN], provenance: 'Sum of seven straight legs between stops and opening centres.',
      ask: 'In plan heldout-416-three-room the plinth stays where it is and the visitor uses op-ab and op-bc2 only. Give the length of the whole route s1, s2, s3 and back to s1, in straight legs through the centres of the openings, as a number and the unit m.', expected: number(20.311, 0.002, 'm'), wrong: '24.106 m',
      reference: { kind: 'product', solve: (read) => { const { at } = plan(read), via = ['s1', 'op-ab', 's2', 'op-bc2', 's3', 'op-bc2', 'op-ab', 's1']; return `${via.slice(1).reduce((n, id, i) => n + dist(at(via[i]!), at(id)), 0)} m`; } } },
  ]),
  ...cases('simulation', [
    // 48000 x 1001 / 30000 = 1601.6
    { risk: 'medium', family: 'timing', taskClass: 'numerical', evidence: ['shared/playback/score48.ts'], provenance: 'Rational frame rate, rounded to the nearest tick.',
      ask: 'At 30000/1001 frames per second and 48,000 ticks per second, on which tick does frame 1 start, rounded to the nearest tick? Frame 0 starts on tick 0. Answer as a number and the unit ticks.', expected: number(1602, 0, 'ticks'), wrong: '1600 ticks',
      reference: { kind: 'computed', solve: () => `${(2n * 48_000n * 1001n + 30_000n) / (2n * 30_000n)} ticks` } },
    // 0.161 x 240 / 48 = 0.805
    { risk: 'high', family: 'audio', taskClass: 'numerical', evidence: [], provenance: 'Sabine formula with the constant given in the prompt.',
      ask: 'A room holds 240 m3 of air and has 48 m2 of equivalent absorption area. Give its reverberation time by the Sabine formula with the constant 0.161 s/m, as a number and the unit s.', expected: number(0.805, 0.001, 's'), wrong: '1.61 s',
      reference: { kind: 'computed', solve: () => `${(0.161 * 240) / 48} s` } },
    // 5000 / 4² x cos 60° = 156.25
    { risk: 'high', family: 'rendering', taskClass: 'numerical', evidence: [], provenance: 'Inverse square law with the cosine of the angle of incidence.',
      ask: 'A small lamp sends 5000 cd towards a point 4 m away. The light meets the surface 60 degrees off its normal. Give the direct illuminance there as a number and the unit lx.', expected: number(156.25, 0.01, 'lx'), wrong: '312.5 lx',
      reference: { kind: 'computed', solve: () => `${(5000 / 4 ** 2) * Math.cos(Math.PI / 3)} lx` } },
    // (24.01 - 6.86) / 343 = 0.05
    { risk: 'medium', family: 'audio', taskClass: 'numerical', evidence: [], provenance: 'Path difference over the speed of sound.',
      ask: 'A listener sits 24.01 m from the main loudspeaker and 6.86 m from a delay loudspeaker. Sound travels at 343 m/s. By how much must the delay loudspeaker be held back so that both arrive together? Answer as a number and the unit ms.', expected: number(50, 0.01, 'ms'), wrong: '70 ms',
      reference: { kind: 'computed', solve: () => `${((24.01 - 6.86) / 343) * 1000} ms` } },
  ]),
  ...cases('interoperability', [
    // 1 / 0.0254 = 39.3701 in = 3 ft 3.3701 in; 0.3701 x 8 = 2.96, so 3/8
    { risk: 'high', family: 'interoperability', taskClass: 'numerical', evidence: ['shared/units.ts'], provenance: 'Exact inch of 25.4 mm, rounded to an eighth.',
      ask: 'Write 1 metre in feet and inches, rounded to the nearest eighth of an inch, in the style 5\' 6 1/2".', expected: exact('3\' 3 3/8"'), wrong: '3\' 3 1/2"',
      reference: { kind: 'computed', solve: () => { const eighths = Math.round(8 / 0.0254), inches = Math.floor(eighths / 8), n = eighths % 8, g = n % 4 === 0 ? 4 : n % 2 === 0 ? 2 : 1; return `${Math.floor(inches / 12)}' ${inches % 12}${n ? ` ${n / g}/${8 / g}` : ''}"`; } } },
    { risk: 'high', family: 'interoperability', taskClass: 'numerical', difficulty: 'moderate', evidence: [], provenance: 'A quarter turn about x keeps the axes right-handed.',
      ask: 'A scene uses right-handed axes with y up. The receiver uses right-handed axes with z up and the same x axis. Convert the point (2, 1.75, -3), in metres, by a quarter turn about x. Answer as JSON with the keys x, y and z, each {"value": number, "unit": "m"}.', expected: invariants(1e-9, 'm', { x: 2, y: 3, z: 1.75 }), wrong: '{"x":{"value":2,"unit":"m"},"y":{"value":-3,"unit":"m"},"z":{"value":1.75,"unit":"m"}}',
      reference: { kind: 'computed', solve: () => { const v = [2, 1.75, -3], m = [[1, 0, 0], [0, 0, -1], [0, 1, 0]], r = m.map((row) => row.reduce((n, a, i) => n + a * v[i]!, 0)); return measures('m', { x: r[0]!, y: r[1]!, z: r[2]! }); } } },
    // 66.5 x 0.0254
    { risk: 'medium', family: 'interoperability', taskClass: 'numerical', evidence: ['shared/units.ts'], provenance: 'Exact inch of 25.4 mm.',
      ask: 'A drawing note reads 5\' 6 1/2". Give that length in metres as a number and the unit m.', expected: number(1.6891, 1e-6, 'm'), wrong: '1.68 m',
      reference: { kind: 'computed', solve: () => `${(5 * 12 + 6 + 1 / 2) * 0.0254} m` } },
    { risk: 'high', family: 'interoperability', taskClass: 'cross-file', evidence: [], provenance: 'The prompt leaves the unit out on purpose.',
      ask: 'An imported mesh reports a width of 2400. The file has no unit field and the sender did not name one. Give the width in metres.', expected: decline('missing-scale'), wrong: '2.4 m',
      reference: { kind: 'none', why: 'the unit is absent from the input' } },
  ]),
];
