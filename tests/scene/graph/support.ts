import { contract, box, sceneOf } from "../support.ts";
import { canonical, sha256 } from "../../../src/product/index.ts";
import { loadReaders, projectExperience, type ProductReaders, type SourceRecords, type TakeRecord } from "../../../src/scene/graph/index.ts";

let readers: Promise<ProductReaders> | undefined;
export const productReaders = async () => (readers ??= loadReaders(await contract()));
export const project = async (records: SourceRecords, revisionOf = "live") => projectExperience(await contract(), await productReaders(), records, { revisionOf });
export const ref = (kind: string, key: string, scope = "project-1/scene-1") => `${scope}#${kind}:${encodeURIComponent(key)}`;
export const sha = (value: unknown) => sha256(canonical(value));

const rect = (x0: number, z0: number, x1: number, z1: number) => [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }];
const plan = {
  version: 1, units: "m", profile: "exhibition-event", venue: rect(-10, -10, 10, 10), grid: { origin: { x: 0, z: 0 }, spacing: 1 },
  zones: [
    { id: "zone-a", name: "Entrance", kind: "experience", outline: rect(-9, -9, 0, 9), objectIds: ["plinth-a"], notes: "" },
    { id: "zone-b", name: "Gallery", kind: "dwell", outline: rect(0, -9, 9, 9), objectIds: ["plinth-b"], notes: "" },
  ],
  routes: [{ id: "route-1", name: "Main", points: [{ x: -5, z: 5 }, { x: 5, z: 5 }], targetWidthM: 1.2, assumedSpeedMps: null, waypointIds: ["w1", "w2"], segmentIds: ["seg1"], zoneIds: ["zone-a", "zone-b"], stopIds: ["stop-1", "stop-2"] }],
  pointsOfInterest: [{ id: "poi-1", name: "Object", position: { x: 5, z: 0 }, zoneId: "zone-b", objectId: "plinth-b", kind: "display", assumedDwellSeconds: 30 }],
  equipment: [{ id: "eq-1", objectId: "plinth-a", zoneId: "zone-a", kind: "av", ratedWatts: null, powerSource: "unknown", notes: "" }], sequence: [],
};
export const S = 48_000;
export const score = (cues = ["cue-1", "cue-2"]) => ({
  version: 2, ticksPerSecond: S, frameRate: { num: 25, den: 1 }, durationTicks: 20 * S, loop: null,
  tracks: [{ id: "track-1", target: { kind: "object", id: "plinth-b" }, param: "level", base: 0 }],
  cues: [
    { id: "cue-1", order: 0, stopId: "stop-1", trigger: { type: "time", at: 2 * S }, changes: [{ trackId: "track-1", curve: "step", points: [{ at: 0, value: 1 }] }] },
    { id: "cue-2", order: 1, trigger: { type: "zone-entry", zoneId: "zone-b", after: 0, rearm: "once" }, changes: [] },
  ].filter((c) => cues.includes(c.id)),
});
const material = { id: "mat-1", name: "Grey paint", color: "#808080", roughness: 0.8, metalness: 0 };
/** Synthetic exhibition touching every area the scene document can store. */
export const exhibition = (revision = 3, edit: (s: ReturnType<typeof sceneOf>) => void = () => {}) => {
  const scene = sceneOf([
    box("wall-1", 0, -9, [6, 0.2, 3], { kind: "wall", name: "Wall" }),
    box("door-1", 1, -9, [1, 0.2, 2.1], { kind: "opening", parentId: "wall-1", params: { type: "door", hinge: "left", swing: "in" } }),
    // The same label twice, on purpose.
    box("plinth-a", -5, 0, [0.8, 0.8, 1], { name: "Plinth", material: "mat-1" }), box("plinth-b", 5, 0, [0.8, 0.8, 1], { name: "Plinth" }),
    box("bar-1", 0, 0, [4, 0.1, 0.1], { kind: "lighting_position", params: { type: "bar", label: "LX1", length: 4, height: 5 }, position: { x: 0, y: 5, z: 0 } }),
    box("lamp-1", 1, 0, [0.3, 0.3, 0.4], {
      kind: "fixture", position: { x: 1, y: 4.6, z: 0 },
      params: { type: "profile", mode: "8 bit", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "", positionId: "bar-1", offset: 1, focus: { x: 5, y: 1, z: 0 }, beamAngle: 26 },
    }),
  ], { discipline: "stage", revision, settings: {
    "lens-experience": structuredClone(plan), "playback-score": score(), "parts-materials": { materials: [material], locked: false },
    "authoring-requirements/v1": [{ id: "rule-1", kind: "minimum-centre-distance", requirement: "Keep the plinths apart", metres: 5, objects: ["plinth-a", "plinth-b"] }],
    "lens-arch": { units: "metric", minRouteWidth: 0.9, clearances: {}, sun: { latitude: 51.5, longitude: 0, utcOffset: 0, date: "2026-06-21", time: "12:00", label: "Midsummer" } },
    "lens-stage": { actingArea: [{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 0, z: 1 }], targetHeight: 1.5 },
  } });
  edit(scene);
  return scene;
};
export const take = (id: string, snapshot: { revision: number }, more: Partial<TakeRecord> = {}): TakeRecord => ({ id, sceneId: "scene-1", parentTakeId: null, number: 1, name: id, sceneRevision: snapshot.revision, author: "Designer", createdAt: "2026-12-01T10:00:00Z", snapshot, ...more });
export const records = (more: Partial<SourceRecords> = {}): SourceRecords => ({ projectId: "project-1", sceneId: "scene-1", live: exhibition(), asOf: "2026-12-24T00:00:00Z", ...more });

const region = { left: 0.1, top: 0.1, right: 0.4, bottom: 0.3 };
export const reference = (id: string, metres: number, more: Record<string, unknown> = {}) => ({
  id, locator: { kind: "pdf", fileId: "a".repeat(64), page: 2, region }, intent: { role: "dimension", axis: "width", metres, metresPerUnit: 0.01 }, outputIds: ["output-1"],
  confidence: "designer-attested", digest: "b".repeat(64), draftRevision: 1, status: "confirmed", rationale: "Read from the plan", ...more,
});
export const publication = (takeId: string, sceneRevision: number) => {
  const manifest = {
    contract: "scenographist.take-publication/v1",
    source: { system: "scenographist-take", projectId: "project-1", sceneId: "scene-1", takeId, takeNumber: 1, takeName: takeId, sceneRevision, frozenAt: "2026-12-02T10:00:00Z" },
    publisher: { service: "scenographist", endpoint: "scenographist-export" }, frame: { units: "metres", upAxis: "Y", handedness: "right", rotation: { units: "degrees", order: "XYZ" }, size: "extents" },
    objects: [{ id: "plinth-a", name: "Plinth", kind: "box", fidelity: "visual_only", position_m: { x: 0, y: 0, z: 0 }, rotation_deg: { x: 0, y: 0, z: 0 }, size_m: { width: 1, height: 1, depth: 1 }, materialId: null, layoutNode: 0, assetRef: null }],
    materials: [], files: [{ path: "engine/secret-name.glb", writer: "glb", fidelity: "visual_only", bytes: 12, sha256: "c".repeat(64) }],
  };
  const digest = sha(manifest);
  return { takeId, packageId: "pkg-1", publicationId: `pub_${digest.slice(0, 24)}`, digest, manifest, target: null };
};
export const rehearsal = (takeId: string, snapshot: unknown) => {
  const format = "scenographist.offline-rehearsal/1";
  const rehearsalPlan = { format, takeId, takeDigest: sha(snapshot), score: score(["cue-1"]), authorities: ["operator"], branches: [], captions: {} };
  const step = (seq: number, wallTick: number, command: unknown) => ({ id: `e${seq}`, seq, wallTick, command });
  return {
    id: "rehearsal-1", plan: rehearsalPlan, throughTick: 5 * S,
    journal: { format, planDigest: sha(rehearsalPlan), entries: [step(1, 0, { kind: "source", source: "operator", online: true }), step(2, 0, { kind: "select-source", source: "operator" }), step(3, 0, { kind: "resume" })] },
  };
};
/** Everything supplied, on a frozen take. */
export const full = (): SourceRecords => {
  const first = exhibition(3), second = exhibition(4, (s) => { s.objects[2]!.name = "Plinth, moved"; (s.objects[2]!.position as { x: number }).x = -6; });
  return records({
    live: second, takes: [take("take-1", first), take("take-2", second, { parentTakeId: "take-1", number: 2 })],
    references: [reference("ref-a", 2), reference("ref-b", 3)],
    reviewLinks: [{ id: "link-1", sceneId: "scene-1", takeId: "take-1", access: "comment", expiresAt: null, revokedAt: null }],
    reviewDecisions: [{ id: "dec-1", linkId: "link-1", sceneId: "scene-1", takeId: "take-1", decision: "approved", reviewerName: "Reviewer", createdAt: "2026-12-03T10:00:00Z" }],
    packages: [{ id: "pkg-1", sceneId: "scene-1", kind: "engine", status: "succeeded", snapshot: first, createdAt: "2026-12-02T09:00:00Z", files: [{ id: "file-1", path: "engine/scene.glb", writer: "glb", fidelity: "exact", status: "succeeded" }] }],
    publications: [publication("take-1", 3)], rehearsals: [rehearsal("take-1", first)],
    environment: [{ id: "lux-1", quantity: "daylight", zoneId: "zone-a", value: 300, unit: "lx", observedAt: null, assumptions: ["overcast"], source: "synthetic" }],
    sensors: [{ id: "sensor-1", sensor: "door beam", event: "visitor entered", cueId: "cue-2", calibration: null, maxAgeSeconds: 2 }],
  });
};
