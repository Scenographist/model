/**
 * The runs of real applications: what each one opened, how its own account of the
 * scene becomes a readback, and what `qualify` makes of it. The accounts are in
 * docs/evidence/receiver-runs.json, so that all of this is worked out again on every
 * test, without the applications.
 */
import type { P3 } from '../../../../src/spatial/geometry/exact.ts';
import { SCENE, Z_UP_M, multiply, transpose, type Mat3 } from '../../../../src/spatial/geometry/frames.ts';
import { readStep } from '../../../../src/production/cad/step.ts';
import { item, type Format, type Readback, type Source } from '../../../../src/production/receivers/contract.ts';
import { PROFILES } from '../../../../src/production/receivers/profiles.ts';
import { qualify, type Report } from '../../../../src/production/receivers/qualify.ts';
import { fromCad } from '../../../../src/production/receivers/read-cad.ts';
import { readDxf } from '../../../../src/production/receivers/read-dxf.ts';
import { readGlb } from '../../../../src/production/receivers/read-glb.ts';
import { readGdtf, readMvr, unzip } from '../../../../src/production/receivers/read-mvr.ts';
import { readUsda } from '../../../../src/production/receivers/read-usda.ts';
import { corners, DXF_MAPPING, DXF_SOURCE, GDTF_SOURCE, GLB_SOURCE, MVR_SOURCE, source, USD_SOURCE } from '../support.ts';
import { files } from './write-files.ts';

export type App = 'blender-5.3.1' | 'blender-4.0.2' | 'godot' | 'freecad' | 'dmx';
export interface Run { readonly id: string; readonly app: App; readonly input: string; readonly format: Format; readonly use: string; readonly again?: string }
export const STEP_SOURCE = source([item({ id: 'deck-1', name: 'Deck', volumeM3: 0.24, corners: corners([1, 0.15, -0.4], [2, 0.3, 0.4]) })]);
const FLAT_SOURCE = source(MVR_SOURCE.items.map((i) => ({ ...i, parent: null })), { files: MVR_SOURCE.files });
const SOURCES: Record<Exclude<Format, 'ifc'>, Source> = { glb: GLB_SOURCE, usd: USD_SOURCE, step: STEP_SOURCE, dxf: DXF_SOURCE, mvr: MVR_SOURCE, gdtf: GDTF_SOURCE };
/** The same take at 25 frames a second: frame 24 is at 0.96 s. */
const AT_25: Source = { ...USD_SOURCE, fps: 25, items: USD_SOURCE.items.map((i) => (i.motion ? { ...i, motion: { ...i.motion, times: [0, 0.96] } } : i)) };
const sourceOf = (r: Run) => (r.input.startsWith('rate/') ? AT_25 : r.format === 'mvr' && !r.input.endsWith('nested.mvr') ? FLAT_SOURCE : SOURCES[r.format as Exclude<Format, 'ifc'>]);
/** Names that stand for an object where the application brought no id. Such a match still counts as a lost identity. */
const MAPPING: Partial<Record<Format, Record<string, string>>> = { usd: { wall: 'wall', key: 'key', cam: 'cam' }, step: { Deck: 'deck-1' }, dxf: { ...DXF_MAPPING, EXACT_mesh_: 'deck', VISUAL_ONLY_mesh_: 'chair' } };

const run = (id: string, app: App, input: string, format: Format, use: string, again?: string): Run => ({ id, app, input, format, use, ...(again ? { again } : {}) });
export const RUNS: readonly Run[] = [
  run('glb-blender-5', 'blender-5.3.1', 'good/scene.glb', 'glb', 'engine-scene', 'scene.glb'), run('glb-blender-5-no-texture', 'blender-5.3.1', 'bad/scene.glb', 'glb', 'engine-scene'),
  run('glb-blender-4', 'blender-4.0.2', 'good/scene.glb', 'glb', 'engine-scene'), run('glb-blender-4-no-texture', 'blender-4.0.2', 'bad/scene.glb', 'glb', 'engine-scene'),
  run('glb-godot', 'godot', 'good/scene.glb', 'glb', 'engine-scene'), run('glb-godot-no-texture', 'godot', 'bad/scene.glb', 'glb', 'engine-scene'),
  run('usd-blender', 'blender-5.3.1', 'good/root.usda', 'usd', 'timed-previs', 'scene.usda'), run('usd-blender-no-movement', 'blender-5.3.1', 'bad/root.usda', 'usd', 'timed-previs'), run('usd-blender-25-fps', 'blender-5.3.1', 'rate/root.usda', 'usd', 'timed-previs'),
  run('step-freecad', 'freecad', 'good/deck.step', 'step', 'build-sheet', 'deck.step'), run('step-freecad-wrong-unit', 'freecad', 'bad/deck.step', 'step', 'build-sheet'),
  run('dxf-blender-4', 'blender-4.0.2', 'good/layout.dxf', 'dxf', 'layout-reference'), run('dxf-blender-4-wrong-unit', 'blender-4.0.2', 'bad/layout.dxf', 'dxf', 'layout-reference'), run('dxf-blender-4-millimetres', 'blender-4.0.2', 'good/millimetres.dxf', 'dxf', 'layout-reference'),
  run('mvr-dmx-flat', 'dmx', 'good/flat.mvr', 'mvr', 'lighting-rig'), run('mvr-dmx-nested', 'dmx', 'good/nested.mvr', 'mvr', 'lighting-rig'), run('mvr-dmx-no-gdtf', 'dmx', 'bad/flat.mvr', 'mvr', 'lighting-rig'),
  run('gdtf-dmx', 'dmx', 'good/flat.mvr', 'gdtf', 'fixture-definition'), run('gdtf-dmx-lost-geometry', 'dmx', 'bad/yoke.mvr', 'gdtf', 'fixture-definition'),
];

/** What the application's own script wrote. It is checked by use: a missing key ends in a loss. */
export type Account = any;
const FILES = files(), text = (name: string) => FILES[name] as string, bytes = (name: string) => FILES[name] as Uint8Array;
const usdSet = (folder: string) => ({ 'root.usda': text(`${folder}/root.usda`), 'set.usda': text(`${folder}/set.usda`) });
export const inputBytes = (r: Run): Uint8Array => Buffer.from(FILES[r.input]!);
export function fileOf(r: Run): Readback {
  if (r.format === 'glb') return readGlb(bytes(r.input), ['oak.png']);
  if (r.format === 'usd') return readUsda('root.usda', usdSet(r.input.split('/')[0]!), ['paint.png']);
  if (r.format === 'step') return fromCad(readStep(text(r.input)), 'step');
  if (r.format === 'dxf') return readDxf(text(r.input));
  return r.format === 'mvr' ? readMvr(bytes(r.input)) : readGdtf(unzip(bytes(r.input)).get('spot.gdtf')!);
}

const C = Z_UP_M.axes, GATE = 36, ASPECT = 16 / 9;
/** Blender keeps the axes of a camera, a light and everything in a USD stage as the file has them, and turns only the world: C·R. Meshes of a GLB arrive as C·R·Cᵀ. */
const back = (turn: Mat3) => multiply(turn, transpose(C));
/** Lens on the gate of the source, from the vertical angle that glTF stores. */
const lens = (vertical: number) => ({ focalMm: GATE / (2 * Math.tan(vertical / 2) * ASPECT), gateWidthMm: GATE });

export function readAccount(r: Run, a: Account): Readback {
  const rows: any[] = a.objects ?? a.fixtures, by = { name: a.tool, version: a.version, build: a.build, options: a.options, plugins: a.plugins };
  const base = { format: r.format, by, evidence: 'application' as const, frame: r.app === 'godot' ? SCENE : Z_UP_M, declaredUnit: null, fps: null, openings: [], files: [] as { path: string; found: boolean }[], problems: a.loaded === false ? ['the application did not load the file'] : [] };
  const ids = new Map(rows.map((o) => [o.name, o.custom?.id ?? null]));
  if (r.format === 'gdtf') {
    // The definition comes from the application's copy of the file, the mode and its channels from the fixtures in its scene. A mode that
    // no fixture of the scene has was not measured, so it does not count as arrived.
    const kinds = Object.entries<any>(a.definitions).filter(([, d]) => d), used = (file: string, mode: string) => rows.filter((f) => f.profile === file && f.mode === mode);
    const modes = (file: string, d: any) => d.modes.flatMap((m: any) => { const f = used(file, m.name); return f.length ? [{ ...m, footprint: f.find((x) => x.channels !== m.footprint)?.channels ?? m.footprint }] : []; });
    return { ...base, items: kinds.map(([file, d]) => item({ id: d.id, name: d.name, definition: { digest: d.digest, modes: modes(file, d), geometries: d.geometries } })) };
  }
  if (r.format === 'mvr') return {
    ...base, files: [...new Set(rows.map((f) => f.profile))].map((path) => ({ path, found: !!a.definitions[path] })),
    problems: rows.filter((f) => f.breaks.length !== 1).map((f) => `${f.name} has ${f.breaks.length} DMX breaks, and one is compared`),
    items: rows.map((f) => item({
      id: f.id, name: f.name, parent: f.parent === 'Bar & clamps' ? 'BAR' : null, position: f.position, axes: f.turn, focus: ['P1', 'P2'].includes(f.target?.id) ? f.target.position : null,
      patch: { universe: f.breaks[0].universe, address: f.breaks[0].address, mode: f.mode, footprint: f.channels },
    })),
  };
  if (r.app === 'freecad') return { ...base, problems: a.complete ? rows.filter((o) => !o.valid || o.solids !== 1).map((o) => `${o.name} is not one valid solid`) : ['the run did not finish'], items: rows.map((o) => item({ name: o.name, parent: o.parent, corners: o.points, axes: o.turn, volumeM3: o.volumeM3 })) };
  const tracks = rows.flatMap((o) => o.tracks ?? []), motion = (o: any) => {
    const t = tracks.find((x) => x.node === o.name);
    return o.motion ? { times: o.motion.seconds, positions: o.motion.positions } : t ? { times: t.keys.map((k: any) => k.seconds), positions: t.keys.map((k: any) => k.position as P3) } : null;
  };
  const usd = r.format === 'usd', items = rows.filter((o) => o.points || o.camera || o.light || o.custom.id).map((o) => {
    const c = o.camera, vertical = c && (c.fovDeg !== undefined ? (c.fovDeg * Math.PI) / 180 : 2 * Math.atan(c.gateHeightMm / 2 / c.focalMm));
    return item({
      id: o.custom.id ?? null, name: o.name, parent: ids.get(o.parent) ?? null, position: o.position, axes: r.app !== 'godot' && (usd || c || o.light) ? back(o.turn) : o.turn, corners: o.points ?? null, layer: o.layers?.find((l: string) => l !== 'Scene Collection') ?? null,
      materials: o.materials ?? null, light: o.light ?? null, camera: !c ? null : usd ? { focalMm: c.focalMm, gateWidthMm: c.gateWidthMm } : lens(vertical), motion: motion(o),
    });
  });
  const pictures = a.images ? a.images.map((path: string) => ({ path, found: !a.missingImages.includes(path) })) : [...new Set<string>(items.flatMap((i) => i.materials ?? []).flatMap((m) => m.textures))].map((path) => ({ path, found: true }));
  // No application names the layers of a stage. The wall is only in set.usda, so its arrival shows that the layer was opened.
  return { ...base, fps: usd ? a.fps : null, items, files: usd ? [...pictures, { path: 'set.usda', found: items.some((i) => i.name === 'wall') }] : pictures };
}
/** BlenderDMX does not report its commit. The runner reads it from the clone that it packs, and writes it into the account. */
export const DMX_BUILD = PROFILES.mvr.receivers[0]!.build!;

/** `beside`: what the application wrote next to the file. */
export function readReturned(r: Run, file: Uint8Array, beside: readonly string[] = []): Readback {
  const text = new TextDecoder().decode(file);
  if (r.format === 'glb') { const g = readGlb(file); return { ...g, files: [...g.files, ...[...new Set(g.items.flatMap((i) => i.materials ?? []).flatMap((m) => m.textures))].map((path) => ({ path, found: true }))] }; } // its picture is inside
  // Blender writes one flat stage and copies the picture to textures/.
  if (r.format === 'usd') { const u = readUsda('root.usda', { 'root.usda': text }, beside), own = (x: string) => x.replace(/^textures\//, ''); return { ...u, items: u.items.map((i) => ({ ...i, materials: i.materials?.map((m) => ({ ...m, textures: m.textures.map(own) })) ?? null })), files: [...u.files.map((f) => ({ ...f, path: own(f.path) })), { path: 'set.usda', found: u.items.some((i) => i.name === 'wall') }] }; }
  // FreeCAD numbers the occurrences itself, so its "1" is no id of ours.
  const s = fromCad(readStep(text), 'step');
  return { ...s, items: s.items.map((i) => ({ ...i, id: null })) };
}
export function judge(r: Run, a: Account, returned?: Uint8Array, beside?: readonly string[]): Report {
  return qualify(PROFILES[r.format], { source: sourceOf(r), use: r.use, writer: 'hand-written fixture', target: { name: a.tool, version: a.version }, file: fileOf(r), application: readAccount(r, a), ...(returned ? { returned: readReturned(r, returned, beside) } : {}), ...(MAPPING[r.format] ? { mapping: MAPPING[r.format]! } : {}) });
}
export const summary = (x: Report) => ({ stages: Object.fromEntries(Object.entries(x.stages).map(([k, v]) => [k, v.state])), qualified: x.qualified, mandatory: x.losses.mandatory, other: x.losses.other, unexpected: x.comparisons.application?.unmatched ?? [] });
