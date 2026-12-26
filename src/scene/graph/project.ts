/**
 * Projects product records into one graph per scene revision.
 *
 * The product's validators decide what a valid scene, score, manifest or
 * rehearsal is. A record that points at something absent keeps its edge as
 * "unresolved"; nothing is repaired, joined by label or guessed. Throwing the
 * graph away loses nothing.
 */
import { canonical, compare, deepFreeze, digestOf, Refusal } from "../../product/index.ts";
import type { SceneContract } from "../contract/index.ts";
import type { ProductReaders, TargetRef } from "./product.ts";
import { takeRow } from "./resolve.ts";
import { AREAS, GRAPH_CONTRACT, type Area, type AreaReport, type Cardinality, type Edge, type Entity, type ExperienceGraph, type Frame, type Grant, type Locator, type Mapping, type Provenance, type RecordKind, type ReviewLinkRecord, type SourceRecords } from "./types.ts";

export const MAPPINGS: Readonly<Record<Area, { readonly mapping: Mapping; readonly productSource: string | null; readonly gaps: readonly string[] }>> = {
  intent: { mapping: "directly-stored", productSource: "shared/authoring-constraints.ts", gaps: ["only authored distance and width requirements name objects; free brief text is not linked to them"] },
  references: { mapping: "directly-stored", productSource: "shared/brief-reference-evidence.ts", gaps: ["a reference names draft outputs, and no stored record maps those to scene objects"] },
  "spatial-structure": { mapping: "directly-stored", productSource: "shared/lens/experience/saved.ts", gaps: ["which spaces an opening connects is not stored"] },
  objects: { mapping: "directly-stored", productSource: "shared/scene.ts", gaps: [] },
  geometry: { mapping: "directly-stored", productSource: "shared/scene.ts", gaps: ["a generated or captured mesh is represented by its box only"] },
  "materials-light": { mapping: "directly-stored", productSource: "shared/scene.ts", gaps: ["fixtures store a beam angle and no photometric output"] },
  "visitor-experience": { mapping: "directly-stored", productSource: "shared/lens/experience/saved.ts", gaps: ["whether a route can be walked is a geometry question and is not answered here"] },
  environment: { mapping: "external-evidence", productSource: "shared/lens/arch/schema.ts", gaps: ["the product stores a sun setting only; daylight, acoustic and climate readings are external"] },
  time: { mapping: "directly-stored", productSource: "shared/playback/score48.ts", gaps: [] },
  sensors: { mapping: "missing", productSource: null, gaps: ["the product has no sensor or actuator record"] },
  constraints: { mapping: "derivable", productSource: "shared/authoring-constraints.ts", gaps: ["two rule kinds are evaluated; codes, safety and accessibility are not"] },
  simulation: { mapping: "external-evidence", productSource: "shared/playback/offline-rehearsal.ts", gaps: ["the product stores no rehearsal; plan and journal are supplied", "no physical simulation, seed or convergence is recorded"] },
  "revisions-approvals": { mapping: "directly-stored", productSource: "migrations/0007_review.sql", gaps: ["a decision stores a take id and a typed reviewer name, with no digest and no proof of authority"] },
  deliverables: { mapping: "directly-stored", productSource: "shared/export/take-publication.ts", gaps: ["purpose and per-file losses beyond exact or visual_only are not stored"] },
};
const UNITS = { "sound-level": "dB", reverberation: "s", temperature: "K", daylight: "lx" } as const;
const TARGET_KIND: Readonly<Record<TargetRef["kind"], string>> = { object: "object", light: "object", camera: "object", zone: "zone", stop: "stop", media: "asset" };

/** Settings some fact above is read from. Every other setting is kept by digest and marked unsupported. */
const INTERPRETED = new Set(["parts-materials", "lens-experience", "authoring-requirements/v1", "lens-arch", "playback-score", "takes"]);
const SETTING_AREA: Readonly<Record<string, Area>> = {
  sound: "environment", "lens-av": "materials-light", dress: "materials-light", "lens-film": "time", "lens-stage": "spatial-structure", "lens-games": "visitor-experience",
  blockout: "geometry", "native-composition": "geometry", "lens-venue-calibration": "geometry",
};

const VALIDATOR = { scene: "shared/scene.ts#validateScene", score: "shared/playback/score48.ts#versionedScoreSchema", here: "src/scene/graph/project.ts" } as const;
interface Fact { area: Area; kind: string; key: string; source: Locator; label?: string | null; properties?: Record<string, unknown>; frame?: Frame; units?: Entity["units"]; issues?: string[]; revision?: number | null; provenance?: Partial<Provenance>; unsupported?: boolean }
interface Link { area: Area; kind: string; from: string; to: string; cardinality: Cardinality; source: Locator; order?: number; issues?: string[]; revision?: number | null; provenance?: Partial<Provenance> }

export interface Selection { /** A take id, or "live". */ readonly revisionOf: string }

export type LinkState = "active" | "revoked" | "expired";
/** Same rule as the product's review authenticator. */
const linkState = (l: ReviewLinkRecord, now: number): LinkState => (l.revokedAt !== null ? "revoked" : l.expiresAt !== null && Date.parse(l.expiresAt) <= now ? "expired" : "active");

/** Records arrive in whatever order a query returned them. Order them by content, so it cannot matter. */
function inContentOrder(records: SourceRecords): SourceRecords {
  return Object.fromEntries(Object.entries(records).map(([key, value]) => [key, Array.isArray(value) && key !== "live" ? [...value].map((v) => [canonical(v), v] as const).sort((a, b) => compare(a[0], b[0])).map(([, v]) => v) : value])) as unknown as SourceRecords;
}
/** Identifies every input. Time counts only through the review links it has expired. */
export function inputDigestOf(records: SourceRecords): string {
  const { asOf, ...rest } = inContentOrder(records), now = Date.parse(asOf);
  return digestOf({ ...rest, live: records.live ?? null, linkStates: (rest.reviewLinks ?? []).map((l) => [l.id, linkState(l, now)]) });
}

export async function projectExperience(contract: SceneContract, readers: ProductReaders, supplied: SourceRecords, { revisionOf }: Selection): Promise<ExperienceGraph> {
  const records = inContentOrder(supplied);
  if (!Number.isFinite(Date.parse(records.asOf))) throw new Refusal("invalid-time", "asOf must be an ISO time");
  const takes = new Map<string, NonNullable<SourceRecords["takes"]>[number]>();
  for (const t of records.takes ?? []) {
    if (takes.has(t.id)) throw new Refusal("ambiguous-identity", `take ${t.id} is listed twice`);
    if (t.sceneId !== records.sceneId) throw new Refusal("scope-mismatch", `take ${t.id} belongs to another scene`);
    takes.set(t.id, t);
  }
  const take = revisionOf === "live" ? null : takes.get(revisionOf);
  if (take === undefined) throw new Refusal("unknown-take", `no record of take ${revisionOf}`);
  if (!take && records.live === undefined) throw new Refusal("missing-scene", "the live scene was not supplied");
  const read = contract.readScene(take ? take.snapshot : records.live);
  if (!read.ok) throw new Refusal(read.refusal.code, read.refusal.message, { violations: read.refusal.violations });
  const scene = read.value;
  if (scene.id !== records.sceneId || scene.projectId !== records.projectId) throw new Refusal("scope-mismatch", "the scene document names another project or scene");
  if (take && take.sceneRevision !== scene.revision) throw new Refusal("revision-mismatch", `take ${take.id} records revision ${take.sceneRevision}, its snapshot is ${scene.revision}`);

  const sceneDigest = contract.digest(scene);
  const scope = `${encodeURIComponent(scene.projectId)}/${encodeURIComponent(scene.id)}`;
  const ref = (kind: string, key: string) => `${scope}#${kind}:${encodeURIComponent(key)}`;
  const grants = new Map<string, Grant>();
  for (const g of records.grants ?? []) {
    const key = `${g.record}\0${g.id}`;
    if (grants.has(key)) throw new Refusal("ambiguous-grant", `two decisions for ${g.record} ${g.id}`);
    grants.set(key, { status: g.status, reference: g.reference });
  }
  const grantOf = (l: Locator): Grant => grants.get(`${l.record === "take-row" ? "take" : l.record}\0${l.id}`) ?? { status: "unknown", reference: null };
  const closed = (g: Grant) => g.status === "denied" || g.status === "revoked" || g.status === "expired";
  // Object and zone ids are part of the document, so a closed document gives no graph at all rather than an outline of it.
  const document = take ? { record: "take" as const, id: take.id } : { record: "scene" as const, id: scene.id };
  for (const d of [document, { record: "scene" as const, id: scene.id }]) if (closed(grantOf({ ...d, digest: "", pointer: "" }))) throw new Refusal("access-withdrawn", "this revision may not be read");

  const entities = new Map<string, Entity>();
  const edges: (Edge & { area: Area })[] = [];
  const gaps = new Map<Area, string[]>(AREAS.map((a) => [a, [...MAPPINGS[a].gaps]]));
  const gap = (area: Area, text: string) => { gaps.get(area)!.push(text); };
  const provenance = (p: Partial<Provenance> | undefined): Provenance => ({ evidence: "stored", author: null, derivation: null, validator: VALIDATOR.scene, ...p });
  const add = (f: Fact): string => {
    const id = ref(f.kind, f.key);
    if (entities.has(id)) throw new Refusal("ambiguous-identity", `two ${f.kind} records share the key ${f.key}`, { ref: id });
    const grant = grantOf(f.source), withheld = closed(grant), issues = withheld ? [] : [...(f.issues ?? [])];
    entities.set(id, {
      ref: id, area: f.area, kind: f.kind, nativeKey: f.key, label: withheld ? null : f.label ?? null, projectId: scene.projectId, sceneId: scene.id,
      revision: f.revision === undefined ? scene.revision : f.revision, digest: digestOf(withheld ? { withheld: f.source.digest } : { kind: f.kind, key: f.key, label: f.label ?? null, properties: f.properties ?? {} }),
      source: f.source, properties: withheld ? {} : f.properties ?? {}, frame: f.frame ?? "none", units: withheld ? {} : f.units ?? {},
      status: withheld ? "withheld" : f.unsupported ? "unsupported" : issues.length ? "unresolved" : "valid", issues, grant, ...provenance(f.provenance),
    });
    return id;
  };
  const link = (l: Link) => {
    edges.push({
      area: l.area, kind: l.kind, from: l.from, to: l.to, order: l.order ?? null, cardinality: l.cardinality, revision: l.revision === undefined ? scene.revision : l.revision,
      source: l.source, status: "valid", issues: [...(l.issues ?? [])], ...provenance(l.provenance),
    });
  };
  const locate = (record: RecordKind, id: string, digest: string, pointer = ""): Locator => ({ record, id, digest, pointer });
  const at = (pointer: string) => locate(take ? "take" : "scene", take ? take.id : scene.id, sceneDigest, pointer);

  // ---- scene, objects, geometry -------------------------------------------------
  const root = add({ area: "spatial-structure", kind: "scene", key: scene.id, label: scene.title, source: at(""), frame: "scene-world", units: { bounds: "m" }, properties: { discipline: scene.discipline, bounds: scene.bounds } });
  scene.objects.forEach((o, i) => {
    const source = at(`/objects/${i}`);
    const node = add({
      area: "objects", kind: "object", key: o.id, label: o.name, source, frame: "scene-world",
      properties: { kind: o.kind, role: o.role, group: o.group, status: o.status, visible: o.visible, locked: o.locked, provenance: o.provenance },
    });
    link({ area: "objects", kind: o.parentId === null ? "in-scene" : "child-of", from: node, to: o.parentId === null ? root : ref("object", o.parentId), cardinality: "many-to-one", source: at(`/objects/${i}/parentId`) });
    const shape = add({
      area: "geometry", kind: "geometry", key: o.id, source, frame: "scene-world", units: { position: "m", size: "m", rotation: "deg" },
      properties: { representation: o.kind === contract.cadKind ? "authored-cad" : o.asset ? "asset-in-box" : "parametric", kind: o.kind, position: o.position, size: o.size, rotation: o.rotation, asset: o.asset, paramsDigest: digestOf(o.params) },
      ...(o.provenance === "visual only" ? { issues: ["visual only: the box is not a measurement of the mesh"] } : {}),
    });
    link({ area: "geometry", kind: "represents", from: shape, to: node, cardinality: "one-to-one", source });
    if (o.kind === "camera") {
      const p = o.params, lens = add({
        area: "objects", kind: "camera", key: o.id, label: o.name, source: at(`/objects/${i}/params`), frame: "scene-world", units: { sensorWidth: "mm", sensorHeight: "mm", focalLength: "mm", focusDistance: "m" },
        properties: { sensorFormat: p.sensorFormat, sensorWidth: p.sensorWidth, sensorHeight: p.sensorHeight, focalLength: p.focalLength, focusDistance: p.focusDistance, aperture: p.aperture, aspect: p.aspect },
      });
      link({ area: "objects", kind: "is", from: lens, to: node, cardinality: "one-to-one", source });
    }
    if (o.kind === "opening") link({ area: "spatial-structure", kind: "opens", from: node, to: o.parentId === null ? root : ref("object", o.parentId), cardinality: "many-to-one", source: at(`/objects/${i}/parentId`), ...(o.parentId === null ? { issues: ["the opening has no host wall"] } : {}) });
  });

  // ---- materials and light --------------------------------------------------------
  const palette = readers.paletteOf(scene);
  palette?.materials.forEach((m, i) => add({ area: "materials-light", kind: "material", key: m.id, label: m.name, source: at(`/settings/parts-materials/materials/${i}`), properties: { color: m.color, roughness: m.roughness, metalness: m.metalness } }));
  const inPalette = new Set(palette?.materials.map((m) => m.id));
  scene.objects.forEach((o, i) => {
    const key = readers.effectiveMaterialKey(scene, o);
    if (key !== null) {
      const own = (o.kind === "part" ? o.params.materialId : o.material) === key;
      const to = ref("material", key);
      if (!inPalette.has(key) && !entities.has(to)) add({ area: "materials-light", kind: "material", key, label: key, source: at(`/objects/${i}/${o.kind === "part" ? "params/materialId" : "material"}`), issues: ["the name is not in the scene's palette, so its surface is unknown"] });
      link({
        area: "materials-light", kind: "assigned", from: ref("object", o.id), to, cardinality: "many-to-one", source: at(`/objects/${i}`),
        ...(own ? {} : { provenance: { evidence: "derived", derivation: { method: "shared/scene.ts#effectiveMaterialKey", inputs: [ref("object", o.id), ...(o.kind === "part" && o.parentId !== null ? [ref("object", o.parentId)] : [])] } } }),
      });
    }
    if (o.kind === "fixture") {
      const { positionId, focus } = o.params as { positionId: string | null; focus: unknown };
      const fixture = add({ area: "materials-light", kind: "light", key: o.id, label: o.name, source: at(`/objects/${i}/params`), frame: "scene-world", units: { focus: "m", beamAngle: "deg" }, properties: { type: o.params.type, colour: o.params.colour, beamAngle: o.params.beamAngle, focus, luminousFlux: null }, issues: ["photometric output is not stored"] });
      link({ area: "materials-light", kind: "is", from: fixture, to: ref("object", o.id), cardinality: "one-to-one", source: at(`/objects/${i}`) });
      if (positionId !== null) link({ area: "materials-light", kind: "mounted-on", from: ref("object", o.id), to: ref("object", positionId), cardinality: "many-to-one", source: at(`/objects/${i}/params/positionId`) });
    }
  });

  // ---- zones, routes and stops ------------------------------------------------------
  const plan = readers.experienceOf(scene), P = "/settings/lens-experience";
  if (!plan) { gap("spatial-structure", "this revision has no zone plan"); gap("visitor-experience", "this revision has no route plan"); }
  plan?.zones.forEach((z, i) => {
    const zone = add({ area: "spatial-structure", kind: "zone", key: z.id, label: z.name, source: at(`${P}/zones/${i}`), frame: "scene-floor", units: { outline: "m" }, properties: { kind: z.kind, outline: z.outline } });
    link({ area: "spatial-structure", kind: "contains", from: root, to: zone, cardinality: "one-to-many", source: at(`${P}/zones/${i}`) });
    z.objectIds.forEach((id, j) => link({ area: "spatial-structure", kind: "contains", from: zone, to: ref("object", id), cardinality: "many-to-many", source: at(`${P}/zones/${i}/objectIds/${j}`) }));
  });
  plan?.routes.forEach((r, i) => {
    const source = at(`${P}/routes/${i}`);
    const route = add({
      area: "visitor-experience", kind: "route", key: r.id, label: r.name, source, frame: "scene-floor", units: { points: "m", targetWidthM: "m" },
      properties: { points: r.points, targetWidthM: r.targetWidthM, assumedSpeedMps: r.assumedSpeedMps, traversable: "not-evaluated" },
    });
    r.stopIds.forEach((id, order) => {
      const stop = add({ area: "visitor-experience", kind: "stop", key: id, source: at(`${P}/routes/${i}/stopIds/${order}`), properties: { order, beat: r.beats?.find((b) => b.stopId === id) ?? null } });
      link({ area: "visitor-experience", kind: "visits", from: route, to: stop, order, cardinality: "one-to-many", source });
      link({ area: "visitor-experience", kind: "in-zone", from: stop, to: ref("zone", r.zoneIds[order]!), cardinality: "many-to-one", source: at(`${P}/routes/${i}/zoneIds/${order}`) });
      if (order) link({ area: "visitor-experience", kind: "follows", from: stop, to: ref("stop", r.stopIds[order - 1]!), order, cardinality: "one-to-one", source });
    });
  });
  plan?.pointsOfInterest.forEach((p, i) => {
    const source = at(`${P}/pointsOfInterest/${i}`);
    const poi = add({ area: "visitor-experience", kind: "point-of-interest", key: p.id, label: p.name, source, frame: "scene-floor", units: { position: "m", assumedDwellSeconds: "s" }, properties: { kind: p.kind, position: p.position, assumedDwellSeconds: p.assumedDwellSeconds } });
    if (p.zoneId) link({ area: "visitor-experience", kind: "in-zone", from: poi, to: ref("zone", p.zoneId), cardinality: "many-to-one", source });
    if (p.objectId) link({ area: "visitor-experience", kind: "about", from: poi, to: ref("object", p.objectId), cardinality: "many-to-one", source });
  });
  plan?.equipment.forEach((e, i) => {
    const source = at(`${P}/equipment/${i}`);
    const item = add({ area: "visitor-experience", kind: "equipment", key: e.id, source, properties: { kind: e.kind, ratedWatts: e.ratedWatts, powerSource: e.powerSource }, ...(e.ratedWatts === null ? { issues: ["rated power is unknown"] } : {}) });
    link({ area: "visitor-experience", kind: "is", from: item, to: ref("object", e.objectId), cardinality: "one-to-one", source });
  });

  for (const [key, value] of Object.entries(scene.settings)) {
    if (INTERPRETED.has(key) || value === null) continue;
    add({ area: SETTING_AREA[key] ?? "objects", kind: "setting", key, source: at(`/settings/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`), properties: { valueDigest: digestOf(value) }, unsupported: true, issues: ["stored and validated by the product, not interpreted here"] });
  }

  // ---- intent and constraints --------------------------------------------------------
  const assessed = readers.assessAuthoringRules(scene);
  if (assessed.state !== "checked") gap("constraints", "the stored requirements could not be read");
  if (!assessed.rules.length) gap("intent", "this revision has no authored requirement");
  assessed.rules.forEach((r, i) => {
    const source = at(`/settings/authoring-requirements~1v1/${i}`);
    const need = add({ area: "intent", kind: "requirement", key: r.ruleId, label: r.requirement, source, units: { required: "m" }, properties: { rule: r.rule, required: r.required } });
    const verdict = add({
      area: "constraints", kind: "evaluation", key: r.ruleId, source, units: { required: "m", actual: "m" },
      properties: { rule: r.rule, required: r.required, actual: r.actual, outcome: r.status, toleranceM: 1e-7 },
      provenance: { evidence: "derived", validator: "shared/authoring-constraints.ts#assessAuthoringRules", derivation: { method: "shared/authoring-constraints.ts#assessAuthoringRules", inputs: [need, ...r.objectIds.map((id) => ref("geometry", id))] } },
      ...(r.status === "unknown" ? { issues: ["a named object is missing, so the rule cannot be checked"] } : {}),
    });
    link({ area: "constraints", kind: "evaluates", from: verdict, to: need, cardinality: "one-to-one", source });
    r.objectIds.forEach((id, order) => link({ area: "intent", kind: "constrains", from: need, to: ref("object", id), order, cardinality: "many-to-many", source }));
  });

  // ---- references ----------------------------------------------------------------------
  const parsedReferences = (records.references ?? []).map((raw, i) => {
    const p = readers.referenceSchema.safeParse(raw);
    if (!p.success) throw new Refusal("invalid-reference", `reference ${i}: ${p.error.issues[0]?.path.join(".")} ${p.error.issues[0]?.message}`);
    return { value: p.data, source: locate("reference-assertion", p.data.id, digestOf(p.data)) };
  });
  if (!parsedReferences.length) gap("references", "no reference assertion was supplied");
  for (const { value: r, source } of parsedReferences) {
    const issues = [...(r.status === "needs-review" || r.status === "suggested" ? [`status is ${r.status}`] : []), ...(r.confidence === "unverified" ? ["nobody attested it"] : []), ...(r.intent.role === "dimension" && r.intent.metresPerUnit === null ? ["the drawing scale is unknown"] : [])];
    const node = add({
      area: "references", kind: "reference", key: r.id, source, revision: null, frame: r.locator.kind === "pdf" || r.locator.kind === "image" ? "document-region" : "none",
      properties: { locator: r.locator, intent: r.intent, status: r.status, confidence: r.confidence, draftRevision: r.draftRevision, sourceDigest: r.digest }, issues, provenance: { evidence: "external", validator: "shared/brief-reference-evidence.ts" },
    });
    for (const output of r.outputIds) {
      const to = ref("draft-output", output);
      if (!entities.has(to)) add({ area: "references", kind: "draft-output", key: output, source, revision: null, issues: ["no stored record maps this draft output to a scene object"], provenance: { evidence: "external", validator: "shared/brief-reference-evidence.ts" } });
      link({ area: "references", kind: "supports", from: node, to, cardinality: "many-to-many", source, revision: null, provenance: { evidence: "external", validator: "shared/brief-reference-evidence.ts" }, ...(r.status === "dismissed" ? { issues: ["the reference was dismissed"] } : {}) });
    }
  }
  for (const c of readers.referenceConflicts(parsedReferences.map((p) => p.value))) {
    const [a, b] = c.assertions as [string, string];
    link({
      area: "references", kind: "contradicts", from: ref("reference", a), to: ref("reference", b), cardinality: "many-to-many", revision: null, source: parsedReferences.find((p) => p.value.id === a)!.source,
      issues: [`${c.axis} is ${c.valuesMetres.join(" m and ")} m`], provenance: { evidence: "derived", validator: VALIDATOR.here, derivation: { method: "shared/brief-reference-evidence.ts#referenceConflicts", inputs: [ref("reference", a), ref("reference", b)] } },
    });
  }

  // ---- environment ------------------------------------------------------------------------
  const sun = (scene.settings["lens-arch"] as { sun?: Record<string, unknown> | null } | undefined)?.sun;
  if (sun) {
    const setting = add({ area: "environment", kind: "sun-setting", key: "lens-arch.sun", label: String(sun.label), source: at("/settings/lens-arch/sun"), units: { latitude: "deg", longitude: "deg" }, properties: { ...sun, northAngle: readers.northAngle(scene) } });
    add({
      area: "environment", kind: "sun-position", key: "lens-arch.sun", source: at("/settings/lens-arch/sun"), units: { azimuth: "deg", elevation: "deg" }, properties: { ...readers.sunPosition(sun) },
      provenance: { evidence: "derived", validator: "shared/lens/arch/sun.ts", derivation: { method: "shared/lens/arch/sun.ts#sunPosition", inputs: [setting] } }, issues: ["a preview position, not a daylight measurement"],
    });
  }
  for (const o of records.environment ?? []) {
    if (o.unit !== UNITS[o.quantity]) throw new Refusal("invalid-units", `${o.quantity} ${o.id} must be in ${UNITS[o.quantity]}, got ${JSON.stringify(o.unit)}`);
    if (!Number.isFinite(o.value)) throw new Refusal("not-finite", `${o.quantity} ${o.id} has no finite value`);
    const source = locate("environment-observation", o.id, digestOf(o));
    const node = add({
      area: "environment", kind: "observation", key: o.id, source, revision: null, units: { value: UNITS[o.quantity] }, properties: { quantity: o.quantity, value: o.value, observedAt: o.observedAt, assumptions: o.assumptions, origin: o.source },
      issues: o.observedAt === null ? ["the time of the reading is unknown"] : [], provenance: { evidence: "external", validator: VALIDATOR.here },
    });
    if (o.zoneId !== null) link({ area: "environment", kind: "affects", from: node, to: ref("zone", o.zoneId), cardinality: "many-to-one", source, revision: null, provenance: { evidence: "external", validator: VALIDATOR.here } });
  }

  // ---- time --------------------------------------------------------------------------------
  const rawScore = scene.settings["playback-score"];
  if (rawScore === undefined || rawScore === null) gap("time", "this revision has no playback score");
  else {
    const parsed = readers.scoreSchema.safeParse(rawScore);
    if (!parsed.success) throw new Refusal("invalid-score", parsed.error.issues[0]?.message ?? "the score is not readable");
    const score = parsed.data, S = "/settings/playback-score", by = { validator: VALIDATOR.score };
    const clock = add({ area: "time", kind: "score", key: "playback-score", source: at(S), units: { durationTicks: "tick" }, properties: { version: score.version, ticksPerSecond: score.ticksPerSecond ?? readers.TICKS_PER_SECOND, durationTicks: score.durationTicks }, provenance: by });
    const dangling = new Set(readers.resolveTargets(score, readers.snapshotTargets(scene)).dangling.map((d) => `${d.owner}\0${d.ownerId}\0${d.target.kind}\0${d.target.id}`));
    const missing = (owner: string, id: string, t: TargetRef) => (dangling.has(`${owner}\0${id}\0${t.kind}\0${t.id}`) ? { issues: [`${t.kind} ${t.id} is not in this revision`] } : {});
    const targetRef = (t: TargetRef) => ref(TARGET_KIND[t.kind], t.id);
    for (const [i, t] of score.tracks.entries()) {
      const track = add({ area: "time", kind: "track", key: t.id, label: t.label ?? null, source: at(`${S}/tracks/${i}`), properties: { param: t.param, target: t.target }, provenance: by });
      if (t.target.kind === "media" && !entities.has(targetRef(t.target)) && scene.objects.some((o) => o.asset === t.target.id)) add({ area: "geometry", kind: "asset", key: t.target.id, source: at(`${S}/tracks/${i}/target`), properties: { key: t.target.id } });
      link({ area: "time", kind: "targets", from: track, to: targetRef(t.target), cardinality: "many-to-one", source: at(`${S}/tracks/${i}/target`), provenance: by, ...missing("track", t.id, t.target) });
    }
    for (const [i, c] of score.cues.entries()) {
      const source = at(`${S}/cues/${i}`);
      const cue = add({ area: "time", kind: "cue", key: c.id, label: c.label ?? null, source, units: { at: "tick" }, properties: { order: c.order, trigger: c.trigger, at: c.trigger.at ?? c.trigger.after ?? null }, provenance: by });
      link({ area: "time", kind: "in-score", from: cue, to: clock, order: c.order, cardinality: "many-to-one", source, provenance: by });
      for (const id of new Set(c.changes.map((x) => x.trackId))) link({ area: "time", kind: "changes", from: cue, to: ref("track", id), cardinality: "many-to-many", source, provenance: by });
      if (c.stopId) link({ area: "time", kind: "at-stop", from: cue, to: ref("stop", c.stopId), cardinality: "many-to-one", source, provenance: by, ...missing("cue", c.id, { kind: "stop", id: c.stopId }) });
      if (c.trigger.zoneId) link({ area: "time", kind: "triggered-by-entry", from: cue, to: ref("zone", c.trigger.zoneId), cardinality: "many-to-one", source, provenance: by, ...missing("cue", c.id, { kind: "zone", id: c.trigger.zoneId }) });
    }
  }

  // ---- sensors ---------------------------------------------------------------------------------
  for (const s of records.sensors ?? []) {
    const source = locate("sensor-proposal", s.id, digestOf(s)), by = { evidence: "external" as const, validator: VALIDATOR.here };
    const issues = [...(s.calibration ? [] : ["no calibration was supplied"]), ...(s.maxAgeSeconds === null ? ["no freshness limit was supplied"] : [])];
    const node = add({ area: "sensors", kind: "sensor-proposal", key: s.id, source, revision: null, properties: { sensor: s.sensor, event: s.event, calibration: s.calibration, maxAgeSeconds: s.maxAgeSeconds, physicalAuthority: "none" }, units: { maxAgeSeconds: "s" }, issues, provenance: by });
    link({ area: "sensors", kind: "would-fire", from: node, to: ref("cue", s.cueId), cardinality: "many-to-one", source, revision: null, provenance: by, issues: ["proposed and simulated only"] });
  }

  // ---- takes, reviews and approvals ----------------------------------------------------------------
  const by = { validator: VALIDATOR.here };
  const digests = new Map<string, string>();
  for (const t of takes.values()) {
    // Another take's snapshot is identified here and projected only when it is selected.
    const row = takeRow(t), digest = row.snapshotDigest, source = locate("take-row", t.id, digestOf(row));
    digests.set(t.id, digest);
    const path = new Set([t.id]);
    for (let p = t.parentTakeId; p !== null; p = takes.get(p)?.parentTakeId ?? null) {
      if (path.has(p)) throw new Refusal("take-cycle", `take ${p} is its own ancestor`);
      path.add(p);
    }
    const node = add({ area: "revisions-approvals", kind: "take", key: t.id, label: t.name, source, revision: t.sceneRevision, properties: { number: t.number, snapshotDigest: digest, createdAt: t.createdAt }, provenance: { ...by, author: t.author } });
    if (t.parentTakeId !== null) link({ area: "revisions-approvals", kind: "supersedes", from: node, to: ref("take", t.parentTakeId), cardinality: "many-to-one", source: { ...source, pointer: "/parentTakeId" }, revision: t.sceneRevision, provenance: by });
  }
  if (take) link({ area: "revisions-approvals", kind: "frozen-as", from: root, to: ref("take", take.id), cardinality: "one-to-many", source: at("") });
  const pointer = readers.takesSettings(scene).approvedTakeId;
  if (pointer !== null) link({ area: "revisions-approvals", kind: "marks-approved", from: root, to: ref("take", pointer), cardinality: "one-to-one", source: at("/settings/takes/approvedTakeId"), issues: ["set by the owner; it names no reviewer and no digest"] });
  const links = new Map((records.reviewLinks ?? []).map((l) => [l.id, l]));
  const now = Date.parse(records.asOf);
  const decisions = [...(records.reviewDecisions ?? [])].sort((a, b) => compare(a.createdAt, b.createdAt) || compare(a.id, b.id));
  if (!decisions.length) gap("revisions-approvals", "no review decision was supplied");
  for (const d of decisions) {
    if (d.sceneId !== scene.id) throw new Refusal("scope-mismatch", `decision ${d.id} belongs to another scene`);
    const via = links.get(d.linkId), state = via && linkState(via, now), source = locate("review-decision", d.id, digestOf(d));
    const later = decisions.filter((x) => x.takeId === d.takeId && x.linkId === d.linkId).at(-1)!;
    const issues = [
      ...(!via ? ["its review link was not supplied"] : state === "active" ? [] : [`its review link is ${state}`]),
      ...(later.id !== d.id ? [`replaced by decision ${later.id}`] : []), ...(d.takeId === null ? ["it names no take"] : []),
    ];
    const node = add({ area: "revisions-approvals", kind: "review-decision", key: d.id, source, revision: d.takeId === null ? null : takes.get(d.takeId)?.sceneRevision ?? null, properties: { decision: d.decision, at: d.createdAt, reviewerIdentity: "typed name, not verified", snapshotDigest: d.takeId === null ? null : digests.get(d.takeId) ?? null }, issues, provenance: { ...by, author: d.reviewerName } });
    if (d.takeId !== null) link({ area: "revisions-approvals", kind: d.decision === "approved" ? "approves" : "requests-changes", from: node, to: ref("take", d.takeId), cardinality: "many-to-one", source, revision: takes.get(d.takeId)?.sceneRevision ?? null, provenance: by, issues });
  }

  // ---- deliverables -----------------------------------------------------------------------------------
  const packages = records.packages ?? [], publications = records.publications ?? [];
  if (!packages.length && !publications.length) gap("deliverables", "no package or publication was supplied");
  for (const p of packages) {
    if (p.sceneId !== scene.id) throw new Refusal("scope-mismatch", `package ${p.id} belongs to another scene`);
    const snapshot = digestOf(p.snapshot), source = locate("export-package", p.id, digestOf(p));
    const node = add({ area: "deliverables", kind: "package", key: p.id, source, revision: (p.snapshot as { revision?: number } | null)?.revision ?? null, properties: { kind: p.kind, status: p.status, snapshotDigest: snapshot }, provenance: by, ...(p.status === "succeeded" ? {} : { issues: [`the export is ${p.status}`] }) });
    const matching = [...digests].filter(([, d]) => d === snapshot).map(([id]) => id).sort(compare);
    for (const id of matching) link({ area: "deliverables", kind: "derived-from", from: node, to: ref("take", id), cardinality: "many-to-many", source, provenance: { evidence: "derived", validator: VALIDATOR.here, derivation: { method: "equal snapshot digest", inputs: [node, ref("take", id)] } } });
    if (!matching.length) link({ area: "deliverables", kind: "derived-from", from: node, to: root, cardinality: "many-to-one", source, provenance: by, ...(snapshot === sceneDigest ? {} : { issues: ["exported from content that is neither this revision nor a supplied take"] }) });
    p.files.forEach((f, i) => {
      const file = add({ area: "deliverables", kind: "file", key: f.id, label: f.path, source: { ...source, pointer: `/files/${i}` }, properties: { path: f.path, writer: f.writer, fidelity: f.fidelity, status: f.status, sha256: null }, provenance: by, issues: ["the package row stores no file digest"] });
      link({ area: "deliverables", kind: "contains", from: node, to: file, cardinality: "one-to-many", source: { ...source, pointer: `/files/${i}` }, provenance: by });
    });
  }
  for (const p of publications) {
    const parsed = readers.manifestSchema.safeParse(p.manifest);
    if (!parsed.success) throw new Refusal("invalid-publication", parsed.error.issues[0]?.message ?? "the manifest is not readable");
    const m = parsed.data;
    if (digestOf(m) !== p.digest || p.publicationId !== `pub_${p.digest.slice(0, 24)}`) throw new Refusal("digest-mismatch", `publication ${p.publicationId} does not match its manifest`);
    if (m.source.projectId !== scene.projectId || m.source.sceneId !== scene.id || m.source.takeId !== p.takeId) throw new Refusal("scope-mismatch", `publication ${p.publicationId} belongs to another take or scene`);
    const source = locate("publication", p.publicationId, p.digest), seal = { validator: "shared/export/take-publication.ts#publicationManifestSchema" };
    const node = add({ area: "deliverables", kind: "publication", key: p.publicationId, source, revision: m.source.sceneRevision, properties: { digest: p.digest, takeId: p.takeId, proxies: m.objects.filter((o) => o.fidelity === "visual_only").map((o) => o.id) }, provenance: seal });
    link({ area: "deliverables", kind: "derived-from", from: node, to: ref("take", p.takeId), cardinality: "one-to-one", source, revision: m.source.sceneRevision, provenance: seal });
    if (packages.some((x) => x.id === p.packageId)) link({ area: "deliverables", kind: "copied-from", from: node, to: ref("package", p.packageId), cardinality: "many-to-one", source, provenance: by });
    m.files.forEach((f, i) => {
      const file = add({ area: "deliverables", kind: "published-file", key: `${p.publicationId}/${digestOf(f.path).slice(0, 16)}`, label: f.path, source: { ...source, pointer: `/files/${i}` }, revision: m.source.sceneRevision, units: { bytes: "count" }, properties: { ...f }, provenance: seal });
      link({ area: "deliverables", kind: "contains", from: node, to: file, cardinality: "one-to-many", source: { ...source, pointer: `/files/${i}` }, provenance: seal });
    });
    if (p.target === null) gap("deliverables", `no receiving tool is recorded for ${p.publicationId}`);
    else {
      const received = locate("receipt", p.publicationId, digestOf(p.target)), external = { evidence: "external" as const, validator: VALIDATOR.here };
      const tool = add({ area: "deliverables", kind: "receipt", key: p.publicationId, label: p.target.system, source: received, revision: m.source.sceneRevision, properties: { ...p.target }, provenance: external });
      link({ area: "deliverables", kind: "received-by", from: node, to: tool, cardinality: "one-to-many", source: received, provenance: external });
    }
  }

  // ---- rehearsal ----------------------------------------------------------------------------------------
  if (!records.rehearsals?.length) gap("simulation", "no rehearsal was supplied");
  for (const r of records.rehearsals ?? []) {
    const source = locate("rehearsal", r.id, digestOf(r)), method = "shared/playback/offline-rehearsal.ts#replayOfflineRehearsal";
    let run;
    try {
      run = await readers.replayOfflineRehearsal(r.plan, r.journal, r.throughTick);
    } catch (error) {
      throw new Refusal("invalid-rehearsal", error instanceof Error ? error.message.slice(0, 300) : "the rehearsal cannot be replayed");
    }
    const frozen = digests.get(run.takeId);
    const issues = frozen === undefined ? ["the take it was frozen from was not supplied"] : frozen !== run.takeDigest ? ["its take has other content than the supplied take"] : [];
    const external = { evidence: "derived" as const, validator: method, derivation: { method, inputs: [`rehearsal:${r.id}`] } };
    const node = add({ area: "simulation", kind: "rehearsal", key: r.id, source, revision: takes.get(run.takeId)?.sceneRevision ?? null, units: { projectTick: "tick" }, properties: { planDigest: run.planDigest, takeDigest: run.takeDigest, projectTick: run.projectTick, seed: null, occurrences: run.ledger.map(({ id, cue, projectTick, status }) => ({ id, cue, projectTick, status })), notes: run.notes.length }, issues, provenance: external });
    link({ area: "simulation", kind: "rehearses", from: node, to: ref("take", run.takeId), cardinality: "many-to-one", source, revision: takes.get(run.takeId)?.sceneRevision ?? null, provenance: external, issues });
  }

  // ---- close the graph --------------------------------------------------------------------------------------
  const finished = edges.map(({ area: _area, ...e }): Edge => {
    const ends = [entities.get(e.from), entities.get(e.to)];
    const issues = [...e.issues, ...(ends[1] ? [] : ["the target is not in this graph"])];
    const withheld = ends.some((x) => x?.status === "withheld") || closed(grantOf(e.source));
    return { ...e, issues: withheld ? [] : issues, status: withheld ? "withheld" : issues.length ? "unresolved" : "valid" };
  });
  const perArea = (area: Area) => ({ entities: [...entities.values()].filter((e) => e.area === area).length, edges: edges.filter((e) => e.area === area).length });
  const areas: AreaReport[] = AREAS.map((area) => ({ area, mapping: MAPPINGS[area].mapping, productSource: MAPPINGS[area].productSource, ...perArea(area), gaps: gaps.get(area)! }));
  const body = {
    contract: GRAPH_CONTRACT, projectId: scene.projectId, sceneId: scene.id, revision: scene.revision, takeId: take?.id ?? null, sceneDigest,
    productCommit: contract.productCommit, registrationDigest: contract.registrationDigest, inputDigest: inputDigestOf(records),
    entities: [...entities.values()].sort((a, b) => compare(a.ref, b.ref)),
    edges: finished.sort((a, b) => compare(a.from, b.from) || compare(a.kind, b.kind) || (a.order ?? 0) - (b.order ?? 0) || compare(a.to, b.to) || compare(canonical(a.source), canonical(b.source))),
    areas,
  } as const;
  return deepFreeze(JSON.parse(canonical({ ...body, digest: digestOf(body) })) as ExperienceGraph);
}
