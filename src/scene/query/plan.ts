/** Questions about doorways and sight, answered by the geometry checks of #24. */
import type { Entity } from "../graph/index.ts";
import type { Claim, Evidence, PlanEvidence, PlanScene, Witness, WitnessClaim, WitnessReport } from "./types.ts";
import type { View } from "./view.ts";

type P2 = readonly [number, number];
type Vec = { readonly x: number; readonly y: number; readonly z: number };
const AGREE_M = 1e-6;
/** The product leaves these out of its own route check (`journeys.ts`). */
const NOT_ON_FLOOR = new Set(["world", "lights", "cameras", "people"]);

/** Floor outline of an upright box in world metres, or null when it is tilted. */
export function outlineOf(geometry: Entity): P2[] | null {
  const { position: p, size, rotation: r } = geometry.properties as { position: Vec; size: { width: number; depth: number; height: number }; rotation: Vec };
  if (r.x % 360 !== 0 || r.z % 360 !== 0) return null;
  const a = (r.y * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), w = size.width / 2, d = size.depth / 2;
  return ([[-w, -d], [w, -d], [w, d], [-w, d]] as const).map(([x, z]) => [p.x + x * c + z * s, p.z - x * s + z * c]);
}
const span = (o: readonly P2[]) => [Math.min(...o.map((p) => p[0])), Math.max(...o.map((p) => p[0])), Math.min(...o.map((p) => p[1])), Math.max(...o.map((p) => p[1]))];
const inside = ([x, z]: P2, ring: readonly P2[]) => ring.reduce((odd, a, i) => { const b = ring[(i + 1) % ring.length]!; return a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0] ? !odd : odd; }, false);

const toEdge = (p: P2, ring: readonly P2[]) => Math.min(...ring.map((a, i) => { const b = ring[(i + 1) % ring.length]!, d = [b[0] - a[0], b[1] - a[1]] as const, l2 = d[0] ** 2 + d[1] ** 2, t = l2 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2)) : 0; return Math.hypot(a[0] + t * d[0] - p[0], a[1] + t * d[1] - p[1]); }));
/** One of them is a box: when all corners of each lie on the edges of the other, they are the same outline. */
const sameOutline = (a: readonly P2[], b: readonly P2[]) => a.every((p) => toEdge(p, b) <= AGREE_M) && b.every((p) => toEdge(p, a) <= AGREE_M);

export class PlanChecks {
  readonly evidence: PlanEvidence;
  readonly view: View;
  private readonly k: number;
  private readonly labels: ReadonlyMap<string, string>;
  constructor(evidence: PlanEvidence, view: View) {
    this.evidence = evidence; this.view = view; this.k = evidence.plan.units === "mm" ? 1000 : 1;
    this.labels = new Map([...view.entities.values()].filter((e) => e.kind === "object" && e.label !== null).map((e) => [e.nativeKey, e.label!]));
  }
  /** Plan units from world metres, and back. */
  toPlan = ({ x, z }: { x: number; z: number }): P2 => [(x - this.evidence.origin.x) * this.k, (z - this.evidence.origin.z) * this.k];
  toWorld = ([x, z]: P2): P2 => [x / this.k + this.evidence.origin.x, z / this.k + this.evidence.origin.z];
  mayNameSolid = (id: string) => this.view.mayName("object", id);

  /** Everything the plan shows differently from the scene it claims to describe. `hidden` says only that there is more. */
  differences(): { shown: { ids: string[]; detail: string }[]; hidden: boolean } {
    const { plan, knownDifferences } = this.evidence, known = new Set(knownDifferences.map((d) => d.id)), out: { id: string; detail: string }[] = [], solids = new Map(plan.solids.map((s) => [s.id, s]));
    const objects = this.view.graph.entities.filter((e) => e.kind === "object"), shapes = new Map(this.view.graph.entities.filter((e) => e.kind === "geometry").map((e) => [e.nativeKey, e]));
    for (const { nativeKey: id, properties, status } of objects) {
      if (known.has(id)) continue;
      const p = properties as { group: string; kind: string; visible: boolean }, solid = solids.get(id), shape = shapes.get(id);
      if (!solid) {
        if (status !== "withheld" && p.visible && !NOT_ON_FLOOR.has(p.group) && !["volume", "opening", "part"].includes(p.kind)) out.push({ id, detail: `the scene has ${id} and the plan does not` });
        continue;
      }
      const drawn = span(solid.outline.map(this.toWorld)), scene = shape && shape.status !== "withheld" ? outlineOf(shape) : null;
      const { position: at, size } = (scene ? shape!.properties : { position: { y: 0 }, size: { height: 0 } }) as { position: Vec; size: { height: number } }, heights = [["base", solid.base, at.y - size.height / 2], ["top", solid.top, at.y + size.height / 2]] as const;
      if (!scene) out.push({ id, detail: `${id} has no upright outline in the scene to compare with the plan` });
      else if (span(scene).some((v, i) => Math.abs(v - drawn[i]!) > AGREE_M)) out.push({ id, detail: `${id} spans x ${range(drawn, 0)}, z ${range(drawn, 2)} m in the plan and x ${range(span(scene), 0)}, z ${range(span(scene), 2)} m in the scene` });
      // A box turned the other way has the same span.
      else if (!sameOutline(scene, solid.outline.map(this.toWorld))) out.push({ id, detail: `${id} has another outline in the plan than in the scene, with the same span` });
      else for (const [what, h, now] of heights) if (h !== null && h !== undefined && Math.abs(h / this.k - now) > AGREE_M) { out.push({ id, detail: `the ${what} of ${id} is at ${round(h / this.k)} m in the plan and ${round(now)} m in the scene` }); break; }
    }
    const inScene = new Set(objects.map((e) => e.nativeKey));
    for (const { id } of plan.solids) if (!known.has(id) && !inScene.has(id)) out.push({ id, detail: `the plan has ${id} and the scene does not` });
    const shown = out.filter((d) => this.mayNameSolid(d.id));
    return { shown: shown.map(({ id, detail }) => ({ ids: [id], detail })), hidden: shown.length < out.length };
  }
  /** Where a route already stands in this room, so that no start point is made up. */
  standingPoint(roomId: string): P2 | null {
    const room = this.evidence.plan.rooms.find((r) => r.id === roomId)!;
    for (const r of this.evidence.plan.routes) if (this.view.mayName("route", r.id)) for (const p of r.points) if (inside(p, room.outline)) return p;
    return null;
  }
  roomOf = (p: P2): string | null => { const found = this.evidence.plan.rooms.filter((r) => inside(p, r.outline)); return found.length === 1 ? found[0]!.id : null; };

  travel(from: P2, to: P2, diameterM: number, marginM: number, plan: PlanScene = this.evidence.plan): WitnessReport {
    return this.evidence.assess(plan, { revision: this.view.graph.revision, travel: { from, to, footprint: { diameterM, marginM, heightM: null } } });
  }
  /**
   * Objects whose removal alone opens the way. The witness of a "no" names what
   * is near the tight spot, walls included; this says which of it is the cause.
   */
  causes(from: P2, to: P2, d: number, m: number, plan: PlanScene): { id: string; report: WitnessReport }[] {
    return plan.solids.filter((s) => s.role === "object").flatMap((s) => {
      const report = this.travel(from, to, d, m, { ...plan, solids: plan.solids.filter((x) => x !== s) });
      return clearance(report).answer === "yes" ? [{ id: s.id, report }] : [];
    });
  }
  /** False when a witness involves something this reader may not know about. */
  mayShow(claims: readonly WitnessClaim[]): boolean {
    const { plan } = this.evidence, rooms = new Set(plan.rooms.map((r) => r.id)), portals = new Set(plan.portals.map((p) => p.id));
    return claims.flatMap((c) => [...c.witnesses.flatMap((w) => w.ids), ...c.unknowns.map((u) => u.subject.replace(/^boundary:/, ""))]).every((id) => (rooms.has(id) ? this.view.mayName("room", id) : portals.has(id) ? this.view.mayName("opening", id) : plan.solids.some((s) => s.id === id) ? this.mayNameSolid(id) : true));
  }
  cite(report: WitnessReport, claim: WitnessClaim): Evidence[] {
    return claim.witnesses.map((witness): Evidence => {
      const { at } = witness, flat = at && this.toWorld(at.length === 3 ? [at[0]! * this.k, at[2]! * this.k] : [at[0]! * this.k, at[1]! * this.k]);
      return { kind: "witness", revision: report.sceneRevision, planSha256: report.sceneSha256, questionSha256: report.questionSha256, witness, worldAt: flat && { x: flat[0], y: at!.length === 3 ? at![1]! : null, z: flat[1] } };
    });
  }
  claim(report: WitnessReport, c: WitnessClaim, statement: string, ids: readonly string[]): Claim {
    return { statement, value: c.answer, unit: null, frame: "scene-floor", ids: [...new Set([...ids, ...c.witnesses.flatMap((w) => w.ids)])], evidence: this.cite(report, c), algorithm: report.schema };
  }
  label = (id: string) => (this.labels.has(id) && this.labels.get(id) !== id ? `${this.labels.get(id)} (${id})` : id);
}
const range = (s: readonly number[], i: number) => `${round(s[i]!)} to ${round(s[i + 1]!)}`;
export const round = (v: number) => Math.round(v * 1e6) / 1e6 || 0;
export const clearance = (r: WitnessReport): WitnessClaim => r.claims.find((c) => c.claim === "clearance")!;
/** The least room a witness reports, beyond the body on each side. */
export const tightest = (w: readonly Witness[]) => w.reduce<number | null>((min, x) => (x.clearanceM !== null && (min === null || x.clearanceM < min) ? x.clearanceM : min), null);
