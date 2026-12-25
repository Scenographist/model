// Hand-written exchange files. Nothing here comes from a reader or from a product writer.
import { crc32 } from 'node:zlib';
import type { P3 } from '../../../src/spatial/geometry/exact.ts';
import { item, type Item, type Source } from '../../../src/production/receivers/contract.ts';
import { sha256 } from '../../../src/core/digest.ts';

export const source = (items: Item[], over: Partial<Source> = {}): Source => ({ items, fps: null, openings: [], files: [], ...over });
export const corners = (c: P3, s: P3): P3[] => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [0, 1, 2].map((k) => c[k]! + ((i >> k) & 1 ? 0.5 : -0.5) * s[k]!) as unknown as P3);
const H = Math.SQRT1_2;

/** Two chairs that share a name, one of them on a turned deck, with a texture, a camera and a moving cart. */
export const GLB_SOURCE = source([
  item({ id: 'deck', name: 'Deck', corners: corners([1, 0.2, -2], [2, 0.4, 4]), axes: [[0, 0, 1], [0, 1, 0], [-1, 0, 0]], materials: [{ name: 'Oak', textures: ['oak.png'] }] }),
  item({ id: 'chair-1', name: 'Chair', corners: corners([0, 0.5, 0], [1, 1, 1]) }),
  item({ id: 'chair-2', name: 'Chair', corners: corners([3, 0.5, 0], [1, 1, 1]) }),
  item({ id: 'cam', name: 'Camera A', position: [0, 1.6, 5], camera: { focalMm: 50, gateWidthMm: 36 } }),
  item({ id: 'cart', name: 'Cart', corners: corners([0, 0.5, 2], [1, 1, 1]), motion: { times: [0, 1], positions: [[0, 0.5, 2], [2, 0.5, 2]] } }),
], { files: ['oak.png'] });
export interface GlbDamage { scale?: number; texture?: false; animation?: false; focalMm?: number; dropId?: string; twice?: string; keys?: number[] }
export function glb(d: GlbDamage = {}): Uint8Array {
  const k = d.scale ?? 1, cube = corners([0, 0, 0], [1, 1, 1]).flat(), keys = d.keys ?? [0, 1], path = [0, 0.5, 2, 2, 0.5, 2].map((x) => x * k);
  const floats = Float32Array.from([...cube, ...keys, ...path]), at = (n: number, count: number, type: string) => ({ bufferView: 0, byteOffset: n * 4, componentType: 5126, count, type });
  const extras = (id: string) => (d.dropId === id ? {} : { extras: { id: d.twice === id ? 'chair-1' : id } });
  const node = (id: string, name: string, t: number[], s: number[], mesh = 1, more = {}) => ({ name, mesh, translation: t.map((x) => x * k), scale: s.map((x) => x * k), ...extras(id), ...more });
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1, 2, 3, 4] }],
    // The deck is 4 × 0.4 × 2 in its own frame and turned 90° about Y.
    nodes: [node('deck', 'Deck', [1, 0.2, -2], [4, 0.4, 2], 0, { rotation: [0, H, 0, H] }), node('chair-1', 'Chair', [0, 0.5, 0], [1, 1, 1]), node('chair-2', 'Chair', [3, 0.5, 0], [1, 1, 1]), { name: 'Camera A', camera: 0, translation: [0, 1.6 * k, 5 * k], ...extras('cam') }, node('cart', 'Cart', [0, 0.5, 2], [1, 1, 1])],
    cameras: [{ type: 'perspective', perspective: { yfov: 2 * Math.atan(36 / (16 / 9) / 2 / (d.focalMm ?? 50)), aspectRatio: 16 / 9, znear: 0.1 } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }, { primitives: [{ attributes: { POSITION: 0 } }] }],
    materials: [{ name: 'Oak', pbrMetallicRoughness: d.texture === false ? {} : { baseColorTexture: { index: 0 } } }],
    ...(d.texture === false ? {} : { textures: [{ source: 0 }], images: [{ uri: 'oak.png' }] }),
    ...(d.animation === false ? {} : { animations: [{ samplers: [{ input: 1, output: 2 }], channels: [{ sampler: 0, target: { node: 4, path: 'translation' } }] }] }),
    accessors: [at(0, 8, 'VEC3'), at(24, 2, 'SCALAR'), at(26, 2, 'VEC3')], bufferViews: [{ buffer: 0, byteLength: floats.byteLength }], buffers: [{ byteLength: floats.byteLength }],
  };
  const text = new TextEncoder().encode(JSON.stringify(json)), pad = (4 - (text.length % 4)) % 4, bin = new Uint8Array(floats.buffer), total = 28 + text.length + pad + bin.length, out = new Uint8Array(total).fill(0x20), v = new DataView(out.buffer);
  [0x46546c67, 2, total, text.length + pad, 0x4e4f534a].forEach((x, i) => v.setUint32(i * 4, x, true));
  out.set(text, 20);
  v.setUint32(20 + text.length + pad, bin.length, true);
  v.setUint32(24 + text.length + pad, 0x004e4942, true);
  out.set(bin, 28 + text.length + pad);
  return out;
}

/** A centimetre stage: a wall in a group that is moved, a spot light, and a camera that travels 3 m in one second at 24 fps. */
export const USD_SOURCE = source([
  item({ id: 'wall', name: 'wall', corners: corners([2, 1.5, -1], [4, 3, 0.2]), materials: [{ name: 'Paint', textures: ['paint.png'] }] }),
  item({ id: 'key', name: 'key', position: [0, 4, 0], light: { type: 'spot', coneDeg: 36 } }),
  item({ id: 'cam', name: 'cam', position: [0, 1.6, 5], camera: { focalMm: 35, gateWidthMm: 36 }, motion: { times: [0, 1], positions: [[0, 1.6, 5], [3, 1.6, 5]] } }),
], { fps: 24, files: ['set.usda', 'paint.png'] });
export interface UsdDamage { unit?: number; samples?: false; fps?: number; aperture?: number; upAxis?: string }
export const usd = (d: UsdDamage = {}) => ({
  'root.usda': `#usda 1.0
(
    metersPerUnit = ${d.unit ?? 0.01}
    upAxis = "${d.upAxis ?? 'Y'}"
    timeCodesPerSecond = ${d.fps ?? 24}
    subLayers = [ @./set.usda@ ]
)
def Xform "Scene" {
    def Camera "cam" {
        float focalLength = 35
        float horizontalAperture = ${d.aperture ?? 36}
        string scenographist:id = "cam"
        ${d.samples === false ? 'double3 xformOp:translate = (0, 160, 500)' : 'double3 xformOp:translate.timeSamples = { 0: (0, 160, 500), 24: (300, 160, 500), }'}
        uniform token[] xformOpOrder = ["xformOp:translate"]
    }
    def SphereLight "key" ( prepend apiSchemas = ["ShapingAPI"] ) {
        string scenographist:id = "key"
        float inputs:shaping:cone:angle = 18
        double3 xformOp:translate = (0, 400, 0)
        uniform token[] xformOpOrder = ["xformOp:translate"]
    }
}
`,
  'set.usda': `#usda 1.0
(
    metersPerUnit = ${d.unit ?? 0.01}
    upAxis = "${d.upAxis ?? 'Y'}"
)
def Xform "Scene" {
    def Xform "Group" {
        double3 xformOp:translate = (200, 0, -100)
        uniform token[] xformOpOrder = ["xformOp:translate"]
        def Cube "wall" {
            string scenographist:id = "wall"
            rel material:binding = </Scene/Paint>
            double size = 1
            double3 xformOp:translate = (0, 150, 0)
            float3 xformOp:scale = (400, 300, 20)
            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:scale"]
        }
    }
    def Material "Paint" {
        def Shader "Texture" { asset inputs:file = @./paint.png@ }
    }
}
`,
});

/** Two boxes on two layers, metres, z up. */
export const DXF_SOURCE = source([
  item({ id: 'deck', name: 'Deck', layer: 'EXACT', corners: corners([0, 0.2, 0], [8, 0.4, 4]) }),
  item({ id: 'chair', name: 'Chair', layer: 'VISUAL_ONLY', corners: corners([2, 0.85, 1], [0.5, 0.9, 0.5]) }),
]);
export const DXF_MAPPING = { 'EXACT#1': 'deck', 'VISUAL_ONLY#1': 'chair' };
export function dxf(d: { units?: number; skipFace?: boolean; layer?: string } = {}): string {
  const out: (string | number)[] = [0, 'SECTION', 2, 'HEADER', 9, '$INSUNITS', 70, d.units ?? 6, 0, 'ENDSEC', 0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LAYER', 0, 'LAYER', 2, 'EXACT', 0, 'LAYER', 2, 'VISUAL_ONLY', 0, 'ENDTAB', 0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES'];
  // (min, max) in z-up metres: scene (x, y, z) is (x, −z, y) here.
  for (const [layer, a, b] of [['EXACT', [-4, -2, 0], [4, 2, 0.4]], [d.layer ?? 'VISUAL_ONLY', [1.75, -1.25, 0.4], [2.25, -0.75, 1.3]]] as const) {
    const p = (i: number) => [i & 1 ? b[0] : a[0], i & 2 ? b[1] : a[1], i & 4 ? b[2] : a[2]];
    [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]].forEach((f, n) => { if (!(d.skipFace && n === 5)) out.push(0, '3DFACE', 8, layer, ...f.flatMap((c, k) => p(c).flatMap((x, axis) => [10 * (axis + 1) + k, x]))); });
  }
  return [...out, 0, 'ENDSEC', 0, 'EOF'].join('\n') + '\n';
}

export function zip(files: Record<string, string | Uint8Array>): Uint8Array {
  const parts: Uint8Array[] = [], heads: Uint8Array[] = [];
  let at = 0;
  for (const [name, body] of Object.entries(files)) {
    const n = new TextEncoder().encode(name), b = typeof body === 'string' ? new TextEncoder().encode(body) : body, crc = crc32(b) >>> 0;
    const local = new Uint8Array(30 + n.length + b.length), v = new DataView(local.buffer), head = new Uint8Array(46 + n.length), w = new DataView(head.buffer);
    v.setUint32(0, 0x04034b50, true); v.setUint32(14, crc, true); v.setUint32(18, b.length, true); v.setUint32(22, b.length, true); v.setUint16(26, n.length, true); local.set(n, 30); local.set(b, 30 + n.length);
    w.setUint32(0, 0x02014b50, true); w.setUint32(16, crc, true); w.setUint32(20, b.length, true); w.setUint32(24, b.length, true); w.setUint16(28, n.length, true); w.setUint32(42, at, true); head.set(n, 46);
    parts.push(local); heads.push(head); at += local.length;
  }
  const end = new Uint8Array(22), e = new DataView(end.buffer), size = heads.reduce((s, h) => s + h.length, 0);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, heads.length, true); e.setUint16(10, heads.length, true); e.setUint32(12, size, true); e.setUint32(16, at, true);
  return Uint8Array.from([...parts, ...heads, end].flatMap((x) => [...x]));
}
/** One fixture type, 3 channels: dimmer, pan and tilt. */
export const description = (d: { offsets?: string[]; geometry?: string } = {}) => `<?xml version="1.0"?><GDTF DataVersion="1.2"><FixtureType Name="Spot" FixtureTypeID="T-1"><Geometries><Geometry Name="Body"><Axis Name="Head"><Beam Name="Beam" BeamAngle="18"/></Axis></Geometry></Geometries><DMXModes><DMXMode Name="Basic" Geometry="Body"><DMXChannels>${(d.offsets ?? ['1', '2', '3']).map((o, i) => `<DMXChannel DMXBreak="1" Offset="${o}" Geometry="${i ? d.geometry ?? 'Head' : 'Beam'}"/>`).join('')}</DMXChannels></DMXMode></DMXModes></FixtureType></GDTF>`;
export const DEFINITION = { digest: sha256(description()), modes: [{ name: 'Basic', footprint: 3, geometries: ['Body', 'Beam', 'Head'] }], geometries: ['Body', 'Head', 'Beam'] };
export const GDTF_SOURCE = source([item({ id: 'T-1', name: 'Spot', definition: DEFINITION })]);

/** Two fixtures on a bar. The bar is at (1, 6, −2) and turned 90° about the vertical, so its own x runs along scene −z. */
const patch = (address: number) => ({ universe: 1, address, mode: 'Basic', footprint: 3 });
export const MVR_SOURCE = source([
  item({ id: 'F1', name: 'Spot 1', parent: 'BAR', position: [1, 6, -3], axes: [[0, 0, 1], [0, 1, 0], [-1, 0, 0]], focus: [0, 0, 0], patch: patch(1) }),
  item({ id: 'F2', name: 'Spot 2', parent: 'BAR', position: [1, 6, -4], axes: [[0, 0, 1], [0, 1, 0], [-1, 0, 0]], focus: [0, 0, 2], patch: patch(4) }),
], { files: ['spot.gdtf'] });
const M = (rows: string, x: number, y: number, z: number) => `<Matrix>${rows}{${x},${y},${z}}</Matrix>`, I = '{1,0,0}{0,1,0}{0,0,1}';
export function mvr(d: { shiftMm?: number; address2?: number; gdtf?: false; focus?: false; uuid2?: string; mode?: string } = {}): Uint8Array {
  const fixture = (n: number, x: number, address: number, uuid = `F${n}`) => `<Fixture name="Spot ${n}" uuid="${uuid}">${M(I, x + (d.shiftMm ?? 0), 0, 0)}<GDTFSpec>spot.gdtf</GDTFSpec><GDTFMode>${d.mode ?? 'Basic'}</GDTFMode>${d.focus === false ? '' : `<Focus>P${n}</Focus>`}<Addresses><Address break="0">${address}</Address></Addresses></Fixture>`;
  // Z-up millimetres. The bar's x axis points along +y, its y axis along −x.
  const xml = `<?xml version="1.0"?><GeneralSceneDescription verMajor="1" verMinor="6"><Scene><Layers><Layer name="Rig" uuid="L"><ChildList><FocusPoint name="a" uuid="P1">${M(I, 0, 0, 0)}</FocusPoint><FocusPoint name="b" uuid="P2">${M(I, 0, -2000, 0)}</FocusPoint><GroupObject name="Bar &amp; clamps" uuid="BAR">${M('{0,1,0}{-1,0,0}{0,0,1}', 1000, 2000, 6000)}<ChildList>${fixture(1, 1000, 1)}${fixture(2, 2000, d.address2 ?? 4, d.uuid2)}</ChildList></GroupObject></ChildList></Layer></Layers></Scene></GeneralSceneDescription>`;
  return zip({ 'GeneralSceneDescription.xml': xml, ...(d.gdtf === false ? {} : { 'spot.gdtf': zip({ 'description.xml': description() }) }) });
}
