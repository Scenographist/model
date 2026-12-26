/** Reads ASCII DXF faces. DXF has no object ids: six 3DFACEs that close into a box are one object, known only by its layer and order. */
import { Refusal } from '../../core/refusal.ts';
import { bounded, Budget, MAX_WORDS } from '../bounded.ts';
import type { P3 } from '../../spatial/geometry/exact.ts';
import { Z_UP_M } from '../../spatial/geometry/frames.ts';
import { item, type Item, type Readback } from './contract.ts';
import { HERE } from './read-glb.ts';

const UNITS: Record<number, [string, number]> = { 1: ['in', 0.0254], 2: ['ft', 0.3048], 4: ['mm', 0.001], 5: ['cm', 0.01], 6: ['m', 1] };
const bad = (why: string): never => { throw new Refusal('MALFORMED_DXF', why); };

export const readDxf = (text: string): Readback => bounded('MALFORMED_DXF', text.length, () => read(text));
function read(text: string): Readback {
  if (text.startsWith('AutoCAD Binary DXF')) bad('binary DXF is not supported');
  const budget = new Budget('MALFORMED_DXF');
  let rows = 1;
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) if (++rows > MAX_WORDS) bad(`more than ${MAX_WORDS} lines`);
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (lines.length % 2) bad('group codes and values do not pair up');
  const pairs = lines.flatMap((c, i) => (i % 2 ? [] : [[Number(c), lines[i + 1]!] as const]));
  if (pairs.some(([c]) => !Number.isInteger(c)) || pairs.at(-1)?.[1] !== 'EOF') bad('the file is cut short');
  const at = pairs.findIndex(([c, v]) => c === 9 && v === '$INSUNITS'), code = at < 0 ? 0 : Number(pairs[at + 1]![1]), unit = UNITS[code], problems: string[] = [];
  if (!unit) problems.push(`no usable drawing unit ($INSUNITS ${code}); the scale is a guess`);
  const k = unit?.[1] ?? 1, layers = new Set<string>(), solids: { layer: string; edges: Map<string, number>; /** Edges not used exactly twice. */ open: number; corners: Map<string, P3> }[] = [], skipped = new Set<string>();
  let section = '', table = '';
  for (let i = 0; i < pairs.length;) {
    const [c, v] = pairs[i]!;
    let end = i + 1;
    while (end < pairs.length && pairs[end]![0] !== 0) end++;
    const body = pairs.slice(i + 1, end), one = (g: number) => body.find(([x]) => x === g)?.[1];
    if (c === 0) {
      if (v === 'SECTION') section = one(2) ?? '';
      else if (v === 'TABLE') table = one(2) ?? '';
      else if (v === 'LAYER' && table === 'LAYER') layers.add(one(2) ?? '');
      else if (section === 'ENTITIES' && v === '3DFACE') {
        budget.take(1, 'faces');
        const layer = one(8) ?? '0', p = [0, 1, 2, 3].map((n) => [10, 20, 30].map((g) => { const x = Number(one(g + n) ?? NaN); return Number.isFinite(x) ? x * k : bad('a face corner is not a number'); }) as unknown as P3), keys = p.map((q) => q.map((x) => x.toFixed(6)).join());
        let s = solids.at(-1);
        // A new object starts when the layer changes or when the last one is already closed.
        if (!s || s.layer !== layer || (s.edges.size > 0 && s.open === 0)) solids.push((s = { layer, edges: new Map(), open: 0, corners: new Map() }));
        keys.forEach((key, n) => { s!.corners.set(key, p[n]!); const next = keys[(n + 1) % 4]!; if (next !== key) { const e = [key, next].sort().join('|'); const n = (s!.edges.get(e) ?? 0) + 1; s!.edges.set(e, n); s!.open += n === 2 ? -1 : n === 1 || n === 3 ? 1 : 0; } });
      } else if (section === 'ENTITIES' && !['ENDSEC', 'EOF'].includes(v)) skipped.add(v);
    }
    i = end;
  }
  const count = new Map<string, number>();
  const items = solids.map((s): Item => {
    const n = (count.get(s.layer) ?? 0) + 1;
    count.set(s.layer, n);
    if (s.open) problems.push(`${s.layer}#${n} has a gap`);
    if (!layers.has(s.layer)) problems.push(`layer ${s.layer} is used and not defined`);
    return item({ name: `${s.layer}#${n}`, layer: s.layer, corners: [...s.corners.values()] });
  });
  for (const s of skipped) problems.push(`${s} entities were not read`);
  return { format: 'dxf', by: { name: 'scenographist-model dxf reader', ...HERE }, evidence: 'file', frame: Z_UP_M, declaredUnit: unit?.[0] ?? null, items, fps: null, openings: [], files: [], problems };
}
