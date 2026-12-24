/** What each format is expected to carry, worked out from the take and not from any writer. */
import { place, placement, rotationXYZ } from '../../spatial/geometry/frames.ts';
import type { P3 } from '../../spatial/geometry/exact.ts';
import { RouteError, SCENE_SCHEMA, type RouteScene, type Solid } from '../../spatial/routes/index.ts';
import type { P2 } from '../../spatial/geometry/exact.ts';
import { item, type Format, type Item, type Source } from '../receivers/contract.ts';
import type { JourneyScene, Thing } from './contract.ts';

export const cornersOf = (t: Thing): P3[] => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => place([0, 1, 2].map((k) => ((i >> k) & 1 ? 0.5 : -0.5) * t.size[k]!) as unknown as P3, placement(t.position, t.rotation)));
const volume = (t: Thing) => t.size[0] * t.size[1] * t.size[2];
const solidKinds = ['box', 'wall'];
/** Ids inside a file may be derived from scene ids: IFC and MVR write their own kind of id. */
export type IdOf = (thing: string, format: Format) => string;
export const sameId: IdOf = (id) => id;

export function sourceFor(scene: JourneyScene, format: Format, idOf: IdOf = sameId, files: readonly string[] = []): Source {
  const id = (t: Thing) => idOf(t.id, format), box = (t: Thing): Item => item({ id: id(t), name: t.name, corners: cornersOf(t) }), of = (...k: string[]) => scene.things.filter((t) => k.includes(t.kind));
  const make = (items: Item[], openings: Source['openings'] = []): Source => ({ items, openings, fps: null, files });
  if (format === 'glb') return make(of(...solidKinds).map((t) => item({ ...box(t), materials: t.material === null ? null : [{ name: t.material, textures: [] }] })));
  if (format === 'usd') return make([...of(...solidKinds).map(box), ...of('camera').map((t) => item({ id: id(t), name: t.name, position: t.position, axes: rotationXYZ(t.rotation), camera: { focalMm: t.lens!.focalMm, gateWidthMm: t.lens!.gateMm[0] } }))]);
  if (format === 'mvr') return make(of('fixture').map((t) => item({ id: id(t), name: t.name, position: t.position, axes: rotationXYZ(t.rotation), focus: t.light!.focus, patch: t.light!.patch })));
  if (format === 'ifc') {
    const holes = of('opening');
    return make([
      ...of('wall').map((t) => item({ ...box(t), className: 'IFCWALL', volumeM3: volume(t) - holes.filter((h) => h.parent === t.id).reduce((s, h) => s + volume(h), 0) })),
      ...holes.map((t) => item({ ...box(t), className: 'IFCOPENINGELEMENT', volumeM3: volume(t) })),
    ], holes.map((h) => ({ host: idOf(h.parent!, format), opening: id(h) })));
  }
  return make([]);
}

/** The floor plan. A wall that runs along x with doors in it becomes the pieces beside and above them. */
export function planOf(scene: JourneyScene): RouteScene {
  const rect = (x0: number, z0: number, x1: number, z1: number): P2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], solids: Solid[] = [], wall = scene.things.find((t) => t.kind === 'wall')!, [w, , d] = scene.room, z = wall.position[2];
  const leaning = scene.things.find((t) => ((t.kind === 'box' || t.kind === 'wall') && (t.rotation[0] !== 0 || t.rotation[2] !== 0)) || (t.kind === 'wall' && t.rotation[1] !== 0));
  if (leaning) throw new RouteError('MALFORMED_SCENE', `${leaning.id} is turned in a way that a floor plan does not show`);
  const doors = scene.things.filter((t) => t.kind === 'opening' && t.parent === wall.id).sort((a, b) => a.position[0] - b.position[0]);
  for (const t of scene.things) if (t.kind === 'box') { const c = cornersOf(t); solids.push({ id: t.id, role: 'object', outline: [0, 1, 5, 4].map((i): P2 => [c[i]![0], c[i]![2]]), base: t.position[1] - t.size[1] / 2, top: t.position[1] + t.size[1] / 2, opaque: true, locked: false }); }
  const base = { role: 'wall', opaque: true, locked: true } as const, top = wall.position[1] + wall.size[1] / 2, half = wall.size[2] / 2;
  let x = wall.position[0] - wall.size[0] / 2;
  const piece = (id: string, a: number, b: number, from: number, to: number) => { if (b - a > 1e-9 && to - from > 1e-9) solids.push({ ...base, id, outline: rect(a, z - half, b, z + half), base: from, top: to }); };
  doors.forEach((o, i) => { const a = o.position[0] - o.size[0] / 2, b = a + o.size[0]; piece(`${wall.id}:${i}`, x, a, 0, top); piece(`${wall.id}:over-${o.id}`, a, b, o.position[1] + o.size[1] / 2, top); x = b; });
  piece(`${wall.id}:${doors.length}`, x, wall.position[0] + wall.size[0] / 2, 0, top);
  return {
    schema: SCENE_SCHEMA, id: scene.id, revision: scene.revision, units: 'm', scaleSource: 'authored', routes: [], solids, rooms: [{ id: 'front', outline: rect(0, 0, w, z) }, { id: 'back', outline: rect(0, z, w, d) }],
    portals: doors.filter((o) => o.position[1] - o.size[1] / 2 <= 1e-9).map((o) => ({ id: `way:${o.id}`, rooms: ['front', 'back'], jambs: [[o.position[0] - o.size[0] / 2, z], [o.position[0] + o.size[0] / 2, z]], provenance: 'authored' })),
  };
}
