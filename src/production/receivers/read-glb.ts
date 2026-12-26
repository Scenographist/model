/** Reads a GLB's own bytes: node tree, positions, materials, cameras, spot lights and translation keys. */
import { Refusal } from '../../core/refusal.ts';
import { bounded, Budget } from '../bounded.ts';
import type { P3 } from '../../spatial/geometry/exact.ts';
import { SCENE, multiply, transform, type Mat3 } from '../../spatial/geometry/frames.ts';
import { item, type Item, type Readback } from './contract.ts';

const bad = (why: string): never => { throw new Refusal('MALFORMED_GLB', why); };
export const turn = ([x, y, z, w]: readonly number[]): Mat3 => [
  [1 - 2 * (y! * y! + z! * z!), 2 * (x! * y! - z! * w!), 2 * (x! * z! + y! * w!)],
  [2 * (x! * y! + z! * w!), 1 - 2 * (x! * x! + z! * z!), 2 * (y! * z! - x! * w!)],
  [2 * (x! * z! - y! * w!), 2 * (y! * z! + x! * w!), 1 - 2 * (x! * x! + y! * y!)],
];
interface World { linear: Mat3; axes: Mat3; origin: P3 }
export const HERE = { version: '1', build: null, options: 'none', plugins: {} } as const;

export const readGlb = (bytes: Uint8Array, siblings: readonly string[] = [], gateMm = 36): Readback => bounded('MALFORMED_GLB', bytes.length, () => read(bytes, siblings, gateMm));
function read(bytes: Uint8Array, siblings: readonly string[], gateMm: number): Readback {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || v.getUint32(0, true) !== 0x46546c67 || v.getUint32(4, true) !== 2) bad('not a version 2 GLB');
  if (v.getUint32(8, true) !== bytes.length) bad('the stated length is not the file length');
  let json: any = null, bin: DataView | null = null;
  for (let at = 12; at < bytes.length;) {
    const n = v.getUint32(at, true), type = v.getUint32(at + 4, true);
    if (at + 8 + n > bytes.length) bad('a chunk runs past the end');
    if (type === 0x4e4f534a) { try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(at + 8, at + 8 + n))); } catch { bad('the JSON chunk does not parse'); } }
    else if (type === 0x004e4942) bin = new DataView(bytes.buffer, bytes.byteOffset + at + 8, n);
    at += 8 + n;
  }
  if (!json) bad('no JSON chunk');
  if (json.asset?.version !== '2.0') bad(`asset version ${json.asset?.version} is not 2.0`);
  // A required extension changes what the file means, so leaving it out would give a wrong record.
  for (const x of json.extensionsRequired ?? []) if (x !== 'KHR_lights_punctual') bad(`needs the extension ${x}, which this reader does not support`);
  const problems: string[] = [], unread = new Set<string>(), nodes: any[] = json.nodes ?? [], budget = new Budget('MALFORMED_GLB');
  budget.take(nodes.length, 'nodes');
  if (json.skins?.length) unread.add('skins');
  for (const x of json.extensionsUsed ?? []) if (x !== 'KHR_lights_punctual') unread.add(`extension ${x}`);
  for (const a of json.animations ?? []) for (const c of a.channels) if (c.target.path !== 'translation') unread.add(`${c.target.path} keys`);
  const data = (index: number): number[][] => {
    const a = json.accessors?.[index], w = ({ SCALAR: 1, VEC3: 3, VEC4: 4 } as Record<string, number>)[a?.type], view = json.bufferViews?.[a?.bufferView];
    if (!w || a.componentType !== 5126 || !view || !bin || a.sparse) return bad(`accessor ${index} is not plain float data`);
    budget.take(a.count * w, `accessor ${index}`);
    const start = (view.byteOffset ?? 0) + (a.byteOffset ?? 0), step = view.byteStride ?? w * 4;
    if (a.count < 1 || step < w * 4 || start < 0) bad(`accessor ${index} has no usable layout`);
    if (start + step * (a.count - 1) + w * 4 > bin.byteLength) bad(`accessor ${index} runs past the buffer`);
    return Array.from({ length: a.count }, (_, i) => Array.from({ length: w }, (_, k) => bin!.getFloat32(start + i * step + k * 4, true)));
  };
  const parent = new Map<number, number>();
  nodes.forEach((n, i) => (n.children ?? []).forEach((c: number) => { if (parent.has(c) || !nodes[c]) bad(`node ${c} has two parents or does not exist`); parent.set(c, i); }));
  const placed = new Map<number, World>(), world = (i: number, depth = 0): World => { const w = placed.get(i) ?? place(i, depth); placed.set(i, w); return w; };
  const place = (i: number, depth: number): World => {
    if (depth > nodes.length) bad('the node tree has a loop');
    const n = nodes[i];
    if (n.matrix) bad(`node ${i} uses a matrix, which this reader does not support`);
    const r = turn(n.rotation ?? [0, 0, 0, 1]), s = n.scale ?? [1, 1, 1], t = (n.translation ?? [0, 0, 0]) as P3, local = r.map((row) => row.map((x, k) => x * s[k])) as unknown as Mat3;
    const up = parent.has(i) ? world(parent.get(i)!, depth + 1) : null;
    return up ? { linear: multiply(up.linear, local), axes: multiply(up.axes, r), origin: transform(up.linear, t).map((x, k) => x + up.origin[k]!) as unknown as P3 } : { linear: local, axes: r, origin: t };
  };
  const at = (w: World, p: readonly number[]): P3 => transform(w.linear, p as unknown as P3).map((x, k) => x + w.origin[k]!) as unknown as P3;
  /** A picture inside the file has a name without an ending, and says its kind apart. */
  const pictureName = (x: any): string => x.uri ?? (x.name ? `${x.name}${/\.\w+$/.test(x.name) ? '' : x.mimeType === 'image/png' ? '.png' : x.mimeType === 'image/jpeg' ? '.jpg' : ''}` : 'embedded');
  const file = (texture: any): string[] => { const image = json.images?.[json.textures?.[texture?.index]?.source]; return image ? [pictureName(image)] : texture ? ['missing image'] : []; };
  const idOf = (i: number): string | null => nodes[i]?.extras?.id ?? nodes[i]?.extras?.objectId ?? null;

  /** Translation samplers of each node, over all animations. */
  const moves = new Map<number, any[]>();
  for (const a of json.animations ?? []) for (const c of a.channels) if (c.target.path === 'translation') moves.set(c.target.node, [...(moves.get(c.target.node) ?? []).slice(0, 1), a.samplers[c.sampler] ?? bad(`node ${c.target.node} is moved by a sampler that does not exist`)]);
  for (const [i, list] of moves) { if (list.length > 1) unread.add('further animations of one node'); if (nodes[i]?.children?.length) unread.add('movement passed on to children'); }
  const motionOf = (keys: any): number[][] => {
    const times = json.accessors?.[keys.input]?.count, points = data(keys.output), how = keys.interpolation ?? 'LINEAR';
    if (how !== 'LINEAR') unread.add(`${how} between keys`);
    // A cubic key holds a tangent, the value and a tangent.
    const values = how === 'CUBICSPLINE' ? points.filter((_, k) => k % 3 === 1) : points;
    if (points.length !== times * (how === 'CUBICSPLINE' ? 3 : 1)) bad('an animation has another number of keys than times');
    return values;
  };
  if ((json.cameras ?? []).some((c: any) => !c.perspective)) unread.add('orthographic cameras');
  if ((json.meshes ?? []).some((x: any) => x.primitives.some((p: any) => p.targets?.length))) unread.add('morph targets');
  if ((json.materials ?? []).some((x: any) => x.emissiveTexture || x.occlusionTexture)) unread.add('emissive and occlusion textures');

  const items: Item[] = [];
  nodes.forEach((n, i) => {
    if (n.extras?.occurrenceGroupFor !== undefined || (n.mesh === undefined && n.camera === undefined && !n.extensions && !idOf(i))) return;
    if ((n.mesh !== undefined && !json.meshes?.[n.mesh]) || (n.camera !== undefined && !json.cameras?.[n.camera])) bad(`node ${i} refers to a mesh or camera that does not exist`);
    const w = world(i), mesh = json.meshes?.[n.mesh], corners = new Map<string, P3>();
    for (const p of mesh?.primitives ?? []) {
      const points = data(p.attributes.POSITION), used = p.indices === undefined ? points.length : json.accessors?.[p.indices]?.count;
      // glTF 2.0, 3.7.2.1. Godot refuses the whole file for this.
      if ((p.mode ?? 4) === 4 && !(used > 0 && used % 3 === 0)) bad(`a mesh of triangles has ${used} corners`);
      for (const q of points) corners.set(q.join(), at(w, q));
    }
    // An identity container groups an owner with its members, so that a mesh scale is not inherited.
    let up = parent.get(i), group = up === undefined ? undefined : nodes[up].extras?.occurrenceGroupFor;
    if (group !== undefined && group === idOf(i)) { up = parent.get(up!); group = up === undefined ? undefined : nodes[up].extras?.occurrenceGroupFor; }
    const cam = json.cameras?.[n.camera]?.perspective, light = json.extensions?.KHR_lights_punctual?.lights?.[n.extensions?.KHR_lights_punctual?.light];
    const keys = moves.get(i)?.[0];
    const above = parent.has(i) ? world(parent.get(i)!) : null;
    items.push(item({
      id: idOf(i), name: n.name ?? '', parent: group ?? (up === undefined ? null : idOf(up)), position: w.origin, axes: w.axes, corners: mesh ? [...corners.values()] : null,
      materials: mesh ? mesh.primitives.flatMap((p: any) => { const m = json.materials?.[p.material]; return m ? [{ name: m.name ?? '', textures: [m.pbrMetallicRoughness?.baseColorTexture, m.pbrMetallicRoughness?.metallicRoughnessTexture, m.normalTexture].flatMap(file) }] : []; }) : null,
      // glTF stores a vertical angle and no gate, so a focal length needs the gate it was made for.
      camera: cam ? { focalMm: Math.round((gateMm / (2 * Math.tan(cam.yfov / 2) * cam.aspectRatio)) * 1e6) / 1e6, gateWidthMm: gateMm } : null,
      light: light ? { type: light.type, coneDeg: light.spot ? (2 * light.spot.outerConeAngle * 180) / Math.PI : null } : null,
      motion: keys ? { times: data(keys.input).map((x) => Math.round(x[0]! * 1e6) / 1e6), positions: motionOf(keys).map((p) => (above ? at(above, p) : (p as unknown as P3))) } : null,
    }));
  });
  const uris = [...(json.images ?? []), ...(json.buffers ?? [])].map((x: any) => x.uri).filter((u: any) => typeof u === 'string' && !u.startsWith('data:'));
  return { format: 'glb', by: { name: 'scenographist-model glb reader', ...HERE }, evidence: 'file', frame: SCENE, declaredUnit: 'm', items, fps: null, openings: [], files: uris.map((path: string) => ({ path, found: siblings.includes(path) })), problems, unread: [...unread] };
}
