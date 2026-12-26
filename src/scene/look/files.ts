/** What a GLB asks of a renderer: materials, textures and their colour spaces, and how much there is to draw. */
import { Refusal } from "../../core/refusal.ts";
import { bounded, Budget } from "../../production/bounded.ts";

export type ColourSpace = "srgb" | "linear";
export interface TextureFact {
  readonly image: number; readonly type: string; readonly width: number | null; readonly height: number | null;
  /** What the materials use it as. Two entries cannot both be right. */
  readonly usedAs: readonly ColourSpace[];
  /** The image states its own colour encoding. glTF tells a renderer to ignore that. */
  readonly ownProfile: boolean;
}
export interface MaterialFact { readonly name: string; readonly metalness: number; readonly roughness: number; readonly blend: boolean; readonly doubleSided: boolean; /** Uses a texture, but a mesh with it has no texture coordinates. */ readonly missingUv: boolean; readonly textured: boolean; /** Its metalness also depends on a picture. */ readonly metalMap: boolean; /** Drawn without light. */ readonly unlit: boolean }
/** One picture without shadows, then what the shadow pass of a sun adds. `materials` holds only those that are drawn. */
export interface LookFacts { readonly triangles: number; readonly drawCalls: number; readonly shadowTriangles: number; readonly shadowCalls: number; readonly materials: readonly MaterialFact[]; readonly textures: readonly TextureFact[]; readonly outside: readonly string[]; readonly extensions: readonly string[]; readonly problems: readonly string[] }

const CODE = "MALFORMED_GLB", bad = (why: string): never => { throw new Refusal(CODE, why); };
/** PNG chunks that only repeat what sRGB says anyway. */
const be32 = (...n: number[]) => n.flatMap((x) => [x >>> 24, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]).join();
const SRGB: Readonly<Record<string, string>> = { gAMA: be32(45455), cHRM: be32(31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000) };
const text = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
/** Width and height from the header. The pixels are not decoded, so a damaged picture can still have a size. */
export function imageHeader(b: Uint8Array): { type: string; width: number | null; height: number | null; ownProfile: boolean } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), none = { width: null, height: null, ownProfile: false };
  if (b.length >= 33 && v.getUint32(0) === 0x89504e47 && text(b, 12, 4) === "IHDR") {
    let ownProfile = false;
    for (let at = 8; at + 12 <= b.length; at += 12 + v.getUint32(at)) { const t = text(b, at + 4, 4), said = [...b.subarray(at + 8, at + 8 + v.getUint32(at))].join(); if (["iCCP", "cICP"].includes(t) || (Object.hasOwn(SRGB, t) && said !== SRGB[t])) ownProfile = true; if (t === "IDAT") break; }
    return { type: "png", width: v.getUint32(16), height: v.getUint32(20), ownProfile };
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let ownProfile = false;
    for (let at = 2; at + 9 < b.length && b[at] === 0xff;) {
      const m = b[at + 1]!;
      if (m === 0xff) { at++; continue; } // A marker may have any number of these in front.
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { type: "jpeg", height: v.getUint16(at + 5), width: v.getUint16(at + 7), ownProfile };
      if (m === 0xe2 && text(b, at + 4, 11) === "ICC_PROFILE") ownProfile = true;
      at += 2 + v.getUint16(at + 2);
    }
    return { type: "jpeg", ...none };
  }
  return { type: b.length > 11 && text(b, 0, 4) === "RIFF" && text(b, 8, 4) === "WEBP" ? "webp" : b.length > 6 && text(b, 1, 5) === "KTX 2" ? "ktx2" : "unknown", ...none };
}

/** glTF 2.0, 3.9: colour and glow are sRGB, everything else holds plain numbers. */
const SLOTS: readonly (readonly [(m: any) => any, ColourSpace])[] = [
  [(m) => m.pbrMetallicRoughness?.baseColorTexture, "srgb"], [(m) => m.emissiveTexture, "srgb"], [(m) => m.pbrMetallicRoughness?.metallicRoughnessTexture, "linear"], [(m) => m.normalTexture, "linear"], [(m) => m.occlusionTexture, "linear"],
];
/** Colours in the material extensions; every other texture there holds numbers. */
const EXTRA_COLOUR = new Set(["sheenColorTexture", "specularColorTexture", "diffuseTransmissionColorTexture", "diffuseTexture", "specularGlossinessTexture"]);
export const readLook = (bytes: Uint8Array): LookFacts => bounded(CODE, bytes.length, () => read(bytes));
function read(bytes: Uint8Array): LookFacts {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || v.getUint32(0, true) !== 0x46546c67 || v.getUint32(4, true) !== 2 || v.getUint32(8, true) !== bytes.length) bad("not a whole version 2 GLB");
  let json: any = null, bin: Uint8Array = new Uint8Array();
  for (let at = 12; at < bytes.length;) {
    const n = v.getUint32(at, true), type = v.getUint32(at + 4, true), body = bytes.subarray(at + 8, at + 8 + n);
    if (body.length !== n) bad("a chunk runs past the end");
    if (type === 0x4e4f534a) { try { json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)); } catch { bad("the JSON chunk does not parse"); } } else if (type === 0x004e4942) bin = body;
    at += 8 + n;
  }
  if (!json) bad("no JSON chunk");
  const problems: string[] = [], outside: string[] = [], budget = new Budget(CODE), materials: any[] = json.materials ?? [], noUv = new Set<number>();
  const range = (where: string, x: unknown, max = 1): void => { for (const n of Array.isArray(x) ? x : [x]) if (typeof n !== "number" || !(n >= 0 && n <= max)) { problems.push(`${where} is outside 0 to ${max}`); return; } };
  const slots = (m: any) => SLOTS.flatMap(([of, space]) => { const t = of(m); return t ? [{ t, space }] : []; }).concat(Object.values(m?.extensions ?? {}).flatMap((x: any) => Object.entries(x ?? {}).filter(([k, t]: [string, any]) => k.endsWith("Texture") && t?.index !== undefined).map(([k, t]) => ({ t, space: EXTRA_COLOUR.has(k) ? "srgb" as const : "linear" as const }))));
  /** These extensions keep the picture's number for themselves, and a loader that knows them uses it. */
  const pictureOf = (i: number): number | undefined => { const t = json.textures?.[i], x = t?.extensions ?? {}; return x.KHR_texture_basisu?.source ?? x.EXT_texture_webp?.source ?? x.EXT_texture_avif?.source ?? t?.source; };

  // Every node with a mesh draws it again, so count by use. Only what a scene reaches is drawn.
  const nodes: any[] = json.nodes ?? [], seen = new Set<number>(), todo: number[] = [...(json.scenes?.[json.scene ?? 0]?.nodes ?? [])];
  if (json.scene !== undefined && !json.scenes?.[json.scene]) bad("the chosen scene does not exist");
  if (!json.scenes?.length) problems.push("no scene, so there is nothing to draw");
  let triangles = 0, drawCalls = 0, shadowTriangles = 0, shadowCalls = 0;
  const drawn = new Set<number>();
  for (let i = todo.pop(); i !== undefined; i = todo.pop()) {
    if (seen.has(i) || !nodes[i]) bad(`node ${i} is used twice or does not exist`);
    seen.add(i); todo.push(...(nodes[i].children ?? []));
    if (nodes[i].mesh === undefined) continue;
    const copies = nodes[i].extensions?.EXT_mesh_gpu_instancing, times = copies ? json.accessors[Object.values(copies.attributes)[0] as number].count : 1;
    if (!Number.isSafeInteger(times) || times < 0) bad("instances have no usable count");
    for (const p of json.meshes[nodes[i].mesh].primitives) {
      // three.js draws the back and then the front of a see-through material that shows both.
      const m = materials[p.material], passes = m?.alphaMode === "BLEND" && m.doubleSided === true ? 2 : 1;
      if (p.material !== undefined && !m) bad(`material ${p.material} does not exist`);
      budget.take(1, "draws"); drawCalls += passes; shadowCalls++; drawn.add(p.material ?? -1);
      const count = json.accessors[p.indices ?? p.attributes.POSITION].count, mode = p.mode ?? 4;
      if (!Number.isSafeInteger(count) || count < 0) bad("a mesh has no usable count");
      if (![0, 1, 2, 3, 4, 5, 6].includes(mode)) bad(`${String(mode)} is not a way to draw`);
      const each = times * (mode === 4 ? Math.floor(count / 3) : mode === 5 || mode === 6 ? Math.max(0, count - 2) : 0);
      triangles += each * passes; shadowTriangles += each;
      if (p.material !== undefined) for (const { t } of slots(materials[p.material])) if (p.attributes[`TEXCOORD_${t.extensions?.KHR_texture_transform?.texCoord ?? t.texCoord ?? 0}`] === undefined) noUv.add(p.material);
    }
  }
  const used = new Map<number, Set<ColourSpace>>();
  materials.forEach((m, i) => {
    const pbr = m.pbrMetallicRoughness ?? {}, at = `material ${m.name ?? i}`;
    range(`${at}: metalness`, pbr.metallicFactor ?? 1); range(`${at}: roughness`, pbr.roughnessFactor ?? 1); range(`${at}: colour`, pbr.baseColorFactor ?? 1); range(`${at}: glow`, m.emissiveFactor ?? 0);
    if (m.alphaMode !== undefined && !["OPAQUE", "MASK", "BLEND"].includes(m.alphaMode)) problems.push(`${at}: unknown transparency ${String(m.alphaMode)}`);
    for (const { t, space } of slots(m)) {
      const source = pictureOf(t.index);
      if (source === undefined || !json.images?.[source]) { problems.push(`${at}: names a picture that does not exist`); continue; }
      used.set(source, (used.get(source) ?? new Set()).add(space));
    }
  });
  const textures = [...used].sort(([a], [b]) => a - b).map(([image, spaces]): TextureFact => {
    const im = json.images[image], usedAs = [...spaces].sort(), view = json.bufferViews?.[im.bufferView];
    if (!view) { const uri = String(im.uri ?? ""); outside.push(uri.startsWith("data:") ? "a picture written into the JSON" : uri); return { image, type: "not read", width: null, height: null, usedAs, ownProfile: false }; }
    const start = view.byteOffset ?? 0, part = bin.subarray(start, start + view.byteLength);
    if (part.length !== view.byteLength) bad(`picture ${image} runs past the buffer`);
    return { image, ...imageHeader(part), usedAs };
  });
  return {
    triangles, drawCalls, shadowTriangles, shadowCalls, textures, outside, extensions: [...new Set<string>(json.extensionsUsed ?? [])].sort(), problems,
    // A mesh without a material gets the default one, and glTF makes that a metal.
    materials: [...drawn].sort((a, b) => a - b).map((i) => [materials[i] ?? {}, i] as const).map(([m, i]) => ({ name: i < 0 ? "default" : String(m.name ?? i), metalness: m.pbrMetallicRoughness?.metallicFactor ?? 1, roughness: m.pbrMetallicRoughness?.roughnessFactor ?? 1, blend: m.alphaMode === "BLEND", doubleSided: m.doubleSided === true, missingUv: noUv.has(i), textured: slots(m).length > 0, metalMap: m.pbrMetallicRoughness?.metallicRoughnessTexture !== undefined, unlit: m.extensions?.KHR_materials_unlit !== undefined })),
  };
}
