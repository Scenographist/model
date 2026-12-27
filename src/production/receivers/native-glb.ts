/**
 * What `glb.read` of `sceno-native` gives (#231), and the same record that `readGlb` makes from it.
 * Nothing in this repository calls the program yet: `readGlb` stays the way to read a GLB.
 */
import type { P3 } from '../../spatial/geometry/exact.ts';
import { SCENE, transform, type Mat3 } from '../../spatial/geometry/frames.ts';
import { bounded, Budget } from '../bounded.ts';
import { item, type Item, type Readback } from './contract.ts';

/** First item and count. */
export type Range = readonly [number, number];
export interface NativeNode {
  readonly name: string | null; readonly id: string | null; readonly groupFor: string | null; readonly parent: number | null;
  /** Reached from the scene that the file shows. */
  readonly inScene: boolean; readonly extended: boolean;
  readonly linear: Mat3; readonly origin: P3;
  /** The turn in the world without scale, or null when the node is sheared or mirrored there. */
  readonly axes: Mat3 | null;
  readonly mesh: number | null; readonly camera: number | null; readonly light: number | null;
}
/** Vertices at exactly one place count as one. The volume is in the frame of the mesh, with a bound for its error. */
export interface NativeSurface {
  readonly vertices: number; readonly edges: number; readonly faces: number; readonly components: number; readonly boundaryEdges: number;
  readonly nonManifoldEdges: number; readonly nonManifoldVertices: number; readonly inconsistentEdges: number; readonly degenerateFaces: number; readonly duplicateFaces: number;
  readonly eulerCharacteristic: number; readonly watertight: boolean; readonly genus: number | null;
  readonly volumeM3: readonly [number, number] | null; readonly defect: string | null;
}
export interface NativeGlb {
  readonly contract: 'sceno.native.glb/v1';
  /** SHA-256 of the file. */
  readonly source: string;
  readonly generator: string | null;
  readonly frame: { readonly unit: 'm'; readonly up: 'y'; readonly handed: 'right' };
  readonly nodes: readonly NativeNode[];
  readonly meshes: readonly { readonly name: string | null; readonly primitives: readonly { readonly positions: Range; readonly triangles: Range | null; readonly material: number | null }[]; readonly surface: NativeSurface | null }[];
  readonly materials: readonly { readonly name: string | null; readonly images: readonly number[] }[];
  readonly images: readonly { readonly name: string | null; readonly mimeType: string | null; readonly uri: string | null }[];
  readonly cameras: readonly { readonly kind: 'perspective' | 'orthographic'; readonly yfov: number | null; readonly aspect: number | null; readonly near: number | null; readonly far: number | null }[];
  /** Candela, or lux for a directional light; metres; radians from the axis. */
  readonly lights: readonly { readonly name: string | null; readonly kind: string; readonly color: P3; readonly intensity: number; readonly range: number | null; readonly innerCone: number | null; readonly outerCone: number | null }[];
  readonly motions: readonly { readonly node: number; readonly times: readonly number[]; readonly positions: readonly P3[]; readonly interpolation: string }[];
  /** `staysBeside: false`: the name leads out of the folder, or is an address. */
  readonly files: readonly { readonly uri: string; readonly staysBeside: boolean }[];
  readonly problems: readonly string[];
  readonly unread: readonly string[];
  readonly notice: string;
}

const micro = (x: number) => Math.round(x * 1e6) / 1e6;
/** `positions` is section 2 of the answer. A file that leads elsewhere is never called found. Many nodes can name one mesh, so the same budget as in `readGlb` counts every copy. */
export const readbackOf = (g: NativeGlb, positions: Float64Array, siblings: readonly string[] = [], gateMm = 36): Readback => bounded('MALFORMED_GLB', 0, () => record(g, positions, siblings, gateMm));
/** The program says `staysBeside` only if this can be decoded. */
const fileName = (uri: string) => { try { return decodeURIComponent(uri); } catch { return uri; } };
function record(g: NativeGlb, positions: Float64Array, siblings: readonly string[], gateMm: number): Readback {
  const budget = new Budget('MALFORMED_GLB');
  budget.take(g.nodes.length, 'nodes');
  const at = (n: NativeNode, p: P3) => transform(n.linear, p).map((x, k) => x + n.origin[k]!) as unknown as P3;
  const ending = (mime: string | null) => (mime === 'image/png' ? '.png' : mime === 'image/jpeg' ? '.jpg' : '');
  const picture = (i: number) => { const { uri, name, mimeType } = g.images[i]!; return uri ?? (name ? `${name}${/\.\w+$/.test(name) ? '' : ending(mimeType)}` : 'embedded'); };
  const motions = new Map(g.motions.map((m) => [m.node, m])), items: Item[] = [];
  g.nodes.forEach((n, i) => {
    if (n.groupFor !== null || (n.mesh === null && n.camera === null && !n.extended && n.id === null)) return;
    const parts = n.mesh === null ? null : g.meshes[n.mesh]!.primitives, corners = new Map<string, P3>();
    for (const { positions: [start, count] } of parts ?? []) { budget.take(3 * count, `node ${i}`); for (let k = start; k < start + count; k++) { const p: P3 = [positions[3 * k]!, positions[3 * k + 1]!, positions[3 * k + 2]!]; corners.set(p.join(), at(n, p)); } }
    // As in `readGlb`: a group stands for the object that it is made for.
    let up = n.parent, group = up === null ? null : g.nodes[up]!.groupFor;
    if (group !== null && group === n.id) { up = g.nodes[up!]!.parent; group = up === null ? null : g.nodes[up]!.groupFor; }
    const camera = n.camera === null ? null : g.cameras[n.camera]!, light = n.light === null ? null : g.lights[n.light]!, m = motions.get(i), above = n.parent === null ? null : g.nodes[n.parent]!;
    items.push(item({
      id: n.id, name: n.name ?? '', parent: group ?? (up === null ? null : g.nodes[up]!.id), position: n.origin, axes: n.axes, corners: parts && [...corners.values()],
      materials: parts && parts.flatMap(({ material }) => (material === null ? [] : [{ name: g.materials[material]!.name ?? '', textures: g.materials[material]!.images.map(picture) }])),
      camera: camera?.yfov && camera.aspect ? { focalMm: micro(gateMm / (2 * Math.tan(camera.yfov / 2) * camera.aspect)), gateWidthMm: gateMm } : null,
      light: light && { type: light.kind, coneDeg: light.outerCone === null ? null : (2 * light.outerCone * 180) / Math.PI },
      motion: m ? { times: m.times.map(micro), positions: m.positions.map((p) => (above ? at(above, p) : p)) } : null,
    }));
  });
  return { format: 'glb', by: { name: 'sceno-native glb.read', version: '1', build: null, options: 'none', plugins: {} }, evidence: 'file', frame: SCENE, declaredUnit: 'm', items, fps: null, openings: [], files: g.files.map(({ uri, staysBeside }) => ({ path: uri, found: staysBeside && (siblings.includes(uri) || siblings.includes(fileName(uri))) })), problems: g.problems, unread: g.unread };
}
