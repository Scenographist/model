// What a scene asks of the viewport (#26). Expected numbers are worked out by hand beside each check.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { brightestGain, checkLook, imageHeader, lensAngles, readLook, shadowTexelM, textureBytes, toLinear, upwardGain, VIEWPORT, type LookInput } from "../../../src/scene/look/index.ts";
import { accepted, box, contract, needsProduct, sceneOf } from "../support.ts";

const near = (a: number, b: number, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `${a} is not ${b}`);
const be32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const chunk = (type: string, body: number[]) => [...be32(body.length), ...[...type].map((c) => c.charCodeAt(0)), ...body, 0, 0, 0, 0];
/** Header only: enough for a size, not a picture. */
const png = (w: number, h: number, extra: number[] = []) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, ...chunk("IHDR", [...be32(w), ...be32(h), 8, 6, 0, 0, 0]), ...extra, ...chunk("IDAT", [0])]);
const jpeg = (w: number, h: number) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0]);
const glb = (json: object, pictures: Uint8Array[] = []): Uint8Array => {
  let at = 0; const views = pictures.map((p) => { const v = { buffer: 0, byteOffset: at, byteLength: p.length }; at += p.length; return v; });
  const pad = (b: Uint8Array, fill: number) => Uint8Array.from([...b, ...Array.from({ length: (4 - (b.length % 4)) % 4 }, () => fill)]);
  const j = pad(new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" }, bufferViews: views, images: views.map((_, i) => ({ bufferView: i, mimeType: "image/png" })), textures: views.map((_, i) => ({ source: i })), ...json })), 32), b = pad(Uint8Array.from(pictures.flatMap((p) => [...p])), 0);
  const out = new Uint8Array(12 + 8 + j.length + 8 + b.length), v = new DataView(out.buffer);
  v.setUint32(0, 0x46546c67, true); v.setUint32(4, 2, true); v.setUint32(8, out.length, true); v.setUint32(12, j.length, true); v.setUint32(16, 0x4e4f534a, true); out.set(j, 20); v.setUint32(20 + j.length, b.length, true); v.setUint32(24 + j.length, 0x004e4942, true); out.set(b, 28 + j.length);
  return out;
};
const one = (material: object, primitive: object = {}, more: object = {}) => ({ scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], accessors: [{ count: 24 }, { count: 36 }], meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 0 }, indices: 1, material: 0, ...primitive }] }], materials: [material], ...more });
const look = async (objects: ReturnType<typeof box>[], materials: Parameters<typeof checkLook>[1] = [], input: LookInput = {}) => {
  const scene = accepted((await contract()).readScene(sceneOf(objects))), rows = checkLook(scene, materials, input);
  return (check: string) => rows.find((r) => r.check === check);
};
const LAMP = { type: "profile", mode: "8 bit", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "", positionId: null, offset: 0, focus: { x: 5, y: 1, z: 0 }, beamAngle: 26 };

test("the viewport facts are what the product's source says at the pin", needsProduct, () => {
  const read = (f: string) => readFileSync(join(process.env["SCENO_PRODUCT_PATH"]!, f), "utf8"), studio = read("client/src/components/studio/viewport.tsx"), shapes = read("client/src/components/lens/renderers.ts");
  for (const line of ["new THREE.HemisphereLight(0xffffff, 0x292d30, 2)", "new THREE.DirectionalLight(0xffffff, 2)", "light.position.set(10, 20, 10)", `new THREE.DirectionalLight(0x${VIEWPORT.sun.color.slice(1)}, ${VIEWPORT.sun.intensity})`, `new THREE.Color(0x${VIEWPORT.background.slice(1)})`, "sun.shadow.mapSize.set(2048, 2048)", "left: -extent, right: extent, top: extent, bottom: -extent", "new THREE.PerspectiveCamera(45, 1, 0.01, 200000)", "light.visible = !b.sun", "Math.max(scene.bounds.width, scene.bounds.depth)"]) assert.ok(studio.includes(line), line);
  assert.ok(shapes.includes("new THREE.SpotLight(new THREE.Color(p.colour), 40, 0, THREE.MathUtils.degToRad(p.beamAngle / 2), 0.3, 1.5)"));
  assert.ok(!/toneMapping|outputColorSpace|\.environment\b/.test(studio + shapes), "the viewport now sets one of the defaults"); assert.ok(!/spot\.castShadow/.test(shapes));
  assert.equal(JSON.parse(read("package.json")).dependencies.three, VIEWPORT.version);
  // Three angles give another position in another order. The viewport names the order each time it turns something.
  const turns = (source: string) => [...source.matchAll(/rotation\.set\(([^;]*)\);/g)].map((m) => /"ZYX"/.test(m[1]!));
  assert.deepEqual(turns(studio), [true, true]);
  // A known fault of the product: the dashed preview of a suggested change leaves the order out. When this fails, take it out of docs/look.md.
  assert.deepEqual(turns(read("client/src/components/studio/command-rail.tsx")), [false]);
});

test("white on top is too bright, and a metal has nothing to reflect", needsProduct, async () => {
  // Sky 2, key 2 · 20/√600 = 1.63299; together 3.63299 / π = 1.15641. So 0.86474 linear is the most that fits: sRGB 239.2 of 255.
  near(upwardGain, 1.156417, 1e-6);
  const m = (id: string, color: string, metalness = 0) => ({ id, color, roughness: 0.8, metalness }), r = await look([], [m("ok", "#efefef"), m("over", "#f0f0f0"), m("red", "#ff0000"), m("gold", "#ffd700", 1)]);
  assert.deepEqual([r("highlights")!.state, r("highlights")!.ids], ["not-met", ["over", "red"]]); assert.deepEqual(r("metals")!.ids, ["gold"]);
  // The brightest slope gets (1 + g + |(1 − g)·up + 2·key|) / π with g = 0.0319, the ground's blue: about 1.2377, so 0.808 linear, 232 of 255.
  near(brightestGain(false), (1.0319 + Math.sqrt(0.9681 ** 2 + 4 + 4 * 0.9681 * (20 / Math.sqrt(600)))) / Math.PI, 1e-3); near(brightestGain(true), 5 / Math.PI);
  const state = async (color: string, o: ReturnType<typeof box>[] = [], input: LookInput = {}) => (await look(o, [m("m", color)], input))("highlights")!.state;
  assert.deepEqual([await state("#e8e8e8"), await state("#eaeaea"), await state("#f0f0f0")], ["met", "unknown", "not-met"]);
  assert.deepEqual([await state("#d8d8d8", [], { sun: true }), await state("#c8c8c8", [], { sun: true })], ["unknown", "met"], "the key light is off, and a high sun is stronger");
  assert.equal(await state("#808080", [box("lamp", 0, 0, [0.3, 0.3, 0.4], { kind: "fixture", position: { x: 1, y: 4, z: 0 }, params: LAMP })]), "unknown");
  assert.equal((await look([], [m("half", "#808080", 0.4)]))("metals")!.state, "unknown"); assert.equal((await look([], [m("paint", "#808080")]))("metals")!.state, "met");
  near(toLinear(0.04045), 0.0031308, 1e-6); near(toLinear(1), 1);
});

test("light levels stay unknown, and thin things may lose their shadow", needsProduct, async () => {
  const lamp = box("lamp", 0, 0, [0.3, 0.3, 0.4], { kind: "fixture", position: { x: 1, y: 4, z: 0 }, params: LAMP }), self = { ...lamp, id: "self", params: { ...LAMP, focus: { x: 1, y: 4, z: 0 } } };
  // 20 m wide: the shadow camera covers 40 m with 2,048 cells, 19.53 mm each.
  near(shadowTexelM({ width: 20, depth: 12 }), 0.01953125);
  const r = await look([lamp, self, box("pole", 3, 3, [0.0195, 0.05, 2]), box("post", -3, 3, [0.0196, 0.05, 2])], [], { sun: true });
  assert.deepEqual([r("light-levels")!.state, r("light-shadows")!.state, r("light-aim")!.ids, r("sun-shadows")!.ids], ["unknown", "not-met", ["self"], ["pole"]]);
  assert.equal((await look([lamp]))("sun-shadows"), undefined);
});

test("the lens angle uses the part of the sensor that the format keeps", needsProduct, async () => {
  // 36 × 24 at 1.85: 19.459 mm high. 2·atan(18/35) = 54.4322°, 2·atan(9.7297/35) = 31.0716°.
  const wide = lensAngles({ sensorWidth: 36, sensorHeight: 24, focalLength: 35, aspect: "1.85:1" })!; near(wide.horizontal, 54.43222, 1e-4); near(wide.vertical, 31.0716, 1e-3);
  // 4:3 on the same sensor loses the sides: 32 mm wide.
  near(lensAngles({ sensorWidth: 36, sensorHeight: 24, focalLength: 35, aspect: "4:3" })!.horizontal, (2 * Math.atan(16 / 35) * 180) / Math.PI);
  assert.equal(lensAngles({ sensorWidth: 36, sensorHeight: 24, focalLength: 35, aspect: "toString" }), null);
  const { cameraOptics } = await (await contract()).modules.load("shared/lens/film/optics.ts") as { cameraOptics(p: object): { horizontal: number; vertical: number } };
  for (const aspect of ["2.39:1", "1.85:1", "16:9", "4:3"]) for (const [sensorWidth, sensorHeight] of [[36, 24], [24.89, 18.66], [17.3, 13]] as const) { const p = { sensorWidth, sensorHeight, focalLength: 50, aspect }, a = lensAngles(p)!, b = cameraOptics(p); near(a.horizontal, b.horizontal); near(a.vertical, b.vertical); }
});

test("picture sizes come from the header", () => {
  assert.deepEqual(imageHeader(png(300, 200)), { type: "png", width: 300, height: 200, ownProfile: false }); assert.equal(imageHeader(png(3, 2, chunk("gAMA", be32(45455)))).ownProfile, false, "sRGB's own gamma"); assert.equal(imageHeader(png(3, 2, chunk("gAMA", be32(100000)))).ownProfile, true); assert.equal(imageHeader(png(3, 2, chunk("iCCP", [0]))).ownProfile, true);
  assert.deepEqual(imageHeader(Uint8Array.from([0xff, 0xd8, 0xff, 0xff, 0xff, ...jpeg(640, 480).subarray(3)])), { type: "jpeg", width: 640, height: 480, ownProfile: false }, "fill bytes");
  assert.deepEqual(imageHeader(jpeg(640, 480)), { type: "jpeg", width: 640, height: 480, ownProfile: false }); assert.equal(imageHeader(Uint8Array.of(1, 2, 3)).type, "unknown");
  // 4 × 2, then 2 × 1, then 1 × 1: 8 + 2 + 1 texels.
  assert.equal(textureBytes(4, 2), 44); assert.equal(textureBytes(1, 1), 4);
});

test("a file: colour space, coordinates, values and count", () => {
  const colour = { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } };
  assert.deepEqual(readLook(glb(one(colour), [png(8, 8)])).textures[0]!.usedAs, ["srgb"]);
  const both = readLook(glb(one({ ...colour, normalTexture: { index: 0 } }), [png(8, 8)])); assert.deepEqual(both.textures[0]!.usedAs, ["linear", "srgb"]); assert.deepEqual([both.triangles, both.drawCalls], [12, 1]);
  assert.equal(readLook(glb(one(colour, { attributes: { POSITION: 0 } }), [png(8, 8)])).materials[0]!.missingUv, true); assert.equal(readLook(glb(one(colour), [png(8, 8)])).materials[0]!.missingUv, false);
  assert.deepEqual(readLook(glb(one({ name: "m", pbrMetallicRoughness: { metallicFactor: 1.2 } }))).problems, ["material m: metalness is outside 0 to 1"]);
  assert.deepEqual(readLook(glb(one({ name: "m", normalTexture: { index: 7 } }))).problems, ["material m: names a picture that does not exist"]);
  // glTF says a missing factor is 1: an unstated material is a metal.
  assert.equal(readLook(glb(one({}))).materials[0]!.metalness, 1);
  // Two nodes draw the mesh twice; a node outside the scene draws nothing. A strip of 24 has 22.
  assert.equal(readLook(glb(one({}, {}, { scenes: [{ nodes: [0, 1] }], nodes: [{ mesh: 0 }, { mesh: 0 }, { mesh: 0 }] }))).triangles, 24); assert.equal(readLook(glb(one({}, { mode: 5, indices: undefined }))).triangles, 22);
  assert.deepEqual(readLook(glb(one(colour, {}, { images: [{ uri: "wood.png" }], textures: [{ source: 0 }] }))).outside, ["wood.png"]);
  for (const broken of [{ scenes: [{ nodes: [0, 0] }] }, { scenes: [{ nodes: [4] }] }, { nodes: [{ mesh: 3 }] }, { accessors: [] }, { accessors: [{ count: 1 }, { count: 1e300 }] }]) assert.throws(() => readLook(glb(one({}, {}, broken))), { code: "MALFORMED_GLB" });
  const whole = glb(one(colour), [png(8, 8)]);
  for (let n = 0; n < whole.length; n += 7) assert.throws(() => readLook(whole.subarray(0, n)), { code: "MALFORMED_GLB" });
});

test("limits: a use counts each time, a texture once, and a missing file is never 'met'", needsProduct, async () => {
  const facts = readLook(glb(one({ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }), [png(1024, 512)])), at = (id: string, x: number, asset: string) => box(id, x, 0, [1, 1, 1], { asset });
  const pair = [at("a", 0, "users/u1/a.glb"), at("b", 3, "users/u1/a.glb")], files = { "users/u1/a.glb": facts }, state = async (o: typeof pair, limits: NonNullable<LookInput["limits"]>) => { const r = await look(o, [], { files, limits }); return [r("triangles")!.state, r("draw-calls")!.state, r("texture-memory")!.state, r("texture-size")!.state]; };
  // 1024 × 512 with its smaller copies: 4 · (699,050 + 1) bytes.
  assert.equal(textureBytes(1024, 512), 2_796_204);
  assert.deepEqual(await state(pair, { triangles: 24, drawCalls: 2, textureBytes: 2_796_204, maxTextureSize: 1024 }), ["met", "met", "met", "met"]);
  assert.deepEqual(await state(pair, { triangles: 23, drawCalls: 1, textureBytes: 2_796_203, maxTextureSize: 1023 }), ["not-met", "not-met", "not-met", "not-met"]);
  assert.deepEqual(await state(pair, {}), ["unknown", "unknown", "unknown", "unknown"]);
  assert.deepEqual(await state([...pair, at("c", 6, "users/u1/lost.glb")], { triangles: 1e6, drawCalls: 1e6, textureBytes: 1e9, maxTextureSize: 4096 }), ["unknown", "unknown", "unknown", "unknown"]);
  // Every finding about a file names the objects that use it.
  const said = async (file: Uint8Array, check: string) => { const r = (await look(pair, [], { files: { "users/u1/a.glb": readLook(file) } }))(check); return r && [r.state, r.ids]; }, map = { baseColorTexture: { index: 0 } }, wrong = ["not-met", ["a", "b"]];
  assert.deepEqual(await said(glb(one({ pbrMetallicRoughness: map, normalTexture: { index: 0 } }), [png(8, 8)]), "colour-space"), wrong); assert.equal((await said(glb(one({ pbrMetallicRoughness: map }), [png(8, 8)]), "colour-space"))![0], "met");
  assert.deepEqual(await said(glb(one({ pbrMetallicRoughness: map }, { attributes: { POSITION: 0 } }), [png(8, 8)]), "texture-coordinates"), wrong); assert.deepEqual(await said(glb(one({ pbrMetallicRoughness: { roughnessFactor: -1 } })), "file-values"), wrong);
  assert.deepEqual(await said(glb(one({ pbrMetallicRoughness: map }), [png(8, 8, chunk("iCCP", [0]))]), "colour-profile"), wrong); assert.equal(await said(glb(one({ normalTexture: { index: 0 } }), [png(8, 8, chunk("iCCP", [0]))]), "colour-profile"), undefined);
  assert.equal((await said(glb(one({ alphaMode: "BLEND" })), "transparency"))![0], "unknown"); assert.equal((await said(glb(one({}, {}, { extensionsUsed: ["KHR_materials_clearcoat"] })), "file-features"))![0], "unknown");
  const lost = await look([at("c", 6, "constructor")], [], { files }); assert.deepEqual([lost("files")!.state, lost("files")!.ids], ["unknown", ["c"]]);
});

// Faults that an independent review found in the first version. Most of them said "met" where nobody knew.
test("a file's own materials, copies, passes and extension pictures count", needsProduct, async () => {
  const asset = "users/u1/a.glb", thing = [box("a", 0, 0, [1, 1, 1], { asset })], rows = async (file: Uint8Array, input: LookInput = {}) => { const r = await look(thing, [], { ...input, files: { [asset]: readLook(file) } }); return (c: string) => r(c)!.state; };
  const metal = await rows(glb(one({ pbrMetallicRoughness: { metallicFactor: 1 }, emissiveFactor: [1, 1, 1] }))); assert.deepEqual([metal("metals"), metal("highlights")], ["not-met", "unknown"]);
  const mapped = { pbrMetallicRoughness: { metallicRoughnessTexture: { index: 0 } } }; assert.equal((await rows(glb(one(mapped), [png(8, 8)])))("metals"), "unknown");
  assert.equal((await rows(glb(one({ extensions: { KHR_materials_unlit: {} } }))))("metals"), "met"); assert.equal((await rows(glb(one({ pbrMetallicRoughness: { metallicFactor: 0 } }))))("metals"), "met");
  assert.equal((await rows(glb(one({ pbrMetallicRoughness: { metallicFactor: 0 } }, { material: undefined }))))("metals"), "not-met", "no material is glTF's default, a metal");
  assert.equal((await look(thing))("metals")!.state, "unknown", "a file that was not read");

  // 1,000 copies of 12 triangles are one call.
  const many = readLook(glb(one({}, {}, { nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 2 } } } }], accessors: [{ count: 24 }, { count: 36 }, { count: 1000 }] }))); assert.deepEqual([many.triangles, many.drawCalls], [12_000, 1]);
  // See-through and double-sided is drawn twice, and once more for a sun's shadow.
  const glass = glb(one({ alphaMode: "BLEND", doubleSided: true })), at = async (sun: boolean, drawCalls: number, triangles: number) => { const r = await rows(glass, { sun, limits: { drawCalls, triangles } }); return [r("draw-calls"), r("triangles")]; };
  assert.deepEqual([await at(false, 2, 24), await at(false, 1, 23), await at(true, 3, 36), await at(true, 2, 35)], [["met", "met"], ["not-met", "not-met"], ["met", "met"], ["not-met", "not-met"]]);

  const webp = Uint8Array.from([..."RIFF\0\0\0\0WEBPVP8 "].map((c) => c.charCodeAt(0)));
  const modern = readLook(glb(one({ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }, {}, { textures: [{ extensions: { EXT_texture_webp: { source: 0 } } }] }), [webp])); assert.deepEqual([modern.problems, modern.textures.map((t) => [t.type, t.width])], [[], [["webp", null]]]);
  const coat = readLook(glb(one({ extensions: { KHR_materials_clearcoat: { clearcoatNormalTexture: { index: 0 } }, KHR_materials_sheen: { sheenColorTexture: { index: 1 } } } }), [png(8192, 8192), png(4, 4)])); assert.deepEqual(coat.textures.map((t) => [t.width, t.usedAs]), [[8192, ["linear"]], [4, ["srgb"]]]);

  for (const broken of [one({}, {}, { scene: 5 }), one({}, { mode: 9 }), one({}, { material: 4 })]) assert.throws(() => readLook(glb(broken)), { code: "MALFORMED_GLB" });
  assert.deepEqual(readLook(glb({})).problems, ["no scene, so there is nothing to draw"]);
});

test("what the viewport builds itself is never part of a limit that is broken, and depth needs a tolerance", needsProduct, async () => {
  const r = await look([box("a", 0, 0)], [], { limits: { drawCalls: 0, triangles: 0 } }); assert.deepEqual([r("draw-calls")!.state, r("triangles")!.state], ["unknown", "unknown"]); assert.match(r("draw-calls")!.detail, /1 things that the viewport builds/);
  // Bounds 20 × 20 × 6: the far corner is √(30² + 7.8² + 30²) = 43.138 m away, and 43.138² / (0.01 · 2²⁴) = 11.09 mm.
  const depth = async (separationM?: number) => (await look([], [], { limits: separationM === undefined ? {} : { separationM } }))("depth")!; assert.match((await depth()).detail, /11\.09 mm/);
  assert.deepEqual([(await depth()).state, (await depth(0.012)).state, (await depth(0.011)).state], ["unknown", "met", "not-met"]);
});
