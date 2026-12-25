// An invented code base and claim list with hand-written labels.
import { PURPOSES, type AdmissionPort, type PolicyPort } from "../../src/research/ports.ts";
import { sha256 } from "../../src/research/canonical.ts";
import { chunk, subjectOf, symbolChunks, type Chunk } from "../../src/retrieval/corpus.ts";
import type { Hit } from "../../src/retrieval/engine.ts";
import type { LabelledQuery } from "../../src/retrieval/evaluate.ts";

export const SHA = "a".repeat(40);
export const allow: PolicyPort = { decide: () => ({ allow: true, reason: "test" }) };

/** Admission with a mutable list of subjects. Every change raises the epoch. */
export class FakeAdmission implements AdmissionPort {
  #granted = new Set<string>();
  #epoch = 1;
  onEpoch: (() => void) | null = null;
  constructor(chunks: readonly Chunk[] = []) { for (const c of chunks) this.#granted.add(subjectOf(c)); }
  grant(digest: string): void { this.#granted.add(digest); this.#epoch++; }
  revoke(digest: string): void { this.#granted.delete(digest); this.#epoch++; }
  setEpoch(n: number): void { this.#epoch = n; }
  epoch(): number { this.onEpoch?.(); return this.#epoch; }
  check({ subjectDigest, purpose }: { subjectDigest: string; purpose: string }) {
    return { granted: this.#granted.has(subjectDigest) && purpose === "retrieval" && PURPOSES.includes(purpose), epoch: this.#epoch, reason: "test" };
  }
}

export const FILES: Record<string, string> = {
  "scene/units.ts": `export function toDisplayUnits(metres: number, unit: "ft" | "m") {
  // Convert stored metres to the length unit the designer selected.
  return unit === "ft" ? metres / 0.3048 : metres;
}
export function snapToGrid(value: number, step: number) {
  // Round a coordinate to the nearest grid step.
  return Math.round(value / step) * step;
}`,
  "scene/batch.ts": `export function applyBatch(scene: Scene, batch: Batch) {
  // Reject a batch whose base revision is older than the scene revision.
  if (batch.baseRevision !== scene.revision) throw new StaleRevision();
}
export class StaleRevision extends Error {
  // Raised when an edit was prepared against an outdated scene.
}`,
  "export/queue.ts": `export async function consumeExportMessage(message: ExportMessage) {
  // Take one export job from the queue and render the package.
}
export function retryDelay(attempt: number) {
  // Wait longer after every failed delivery, up to five minutes.
  return Math.min(300, 2 ** attempt);
}`,
  "export/fonts.ts": `export function embedFonts(document: Doc) {
  // Copy each licensed typeface into the exported drawing.
}`,
  "light/beam.ts": `export function beamDiameter(throwDistance: number, angle: number) {
  // Width of the light cone where it reaches the stage floor.
  return 2 * throwDistance * Math.tan(angle / 2);
}
export function clampIntensity(level: number) {
  // Keep a dimmer level between zero and full.
}`,
};
const bodies: { path: string; symbol: string; startLine: number; endLine: number; text: string }[] = [];
for (const [path, text] of Object.entries(FILES)) {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const symbol = /^export (?:async )?(?:function|class) (\w+)/.exec(lines[i] as string)?.[1];
    if (!symbol) continue;
    const end = lines.indexOf("}", i);
    bodies.push({ path, symbol, startLine: i + 1, endLine: end + 1, text: lines.slice(i, end + 1).join("\n") });
  }
}
export const records = bodies.map((b) => ({ ...b, kind: "function", signature: b.text.split("\n")[0] as string, blob: sha256(FILES[b.path] as string).slice(0, 40), commit: SHA, stale: false }));

export const CLAIMS: Record<string, { text: string; domain: string; group?: string }[]> = {
  "SYN-101": [{ domain: "rights", text: "A font licence for desktop use does not cover embedding in a distributed file." }],
  "SYN-102": [{ domain: "rights", text: "Consent for a photograph is recorded per production and expires with it." }],
  "SYN-103": [{ domain: "light", group: "SYN-103", text: "Gobo focus shifts by two percent when the fixture warms up." },
    { domain: "light", group: "SYN-103", text: "Gobo focus does not shift measurably when the fixture warms up." }],
  "SYN-104": [{ domain: "scene", text: "Camera matching needs four surveyed points that are not on one line." }],
  "SYN-105": [{ domain: "export", text: "Receivers may drop layer names longer than 255 bytes." }],
};
const claims = Object.entries(CLAIMS).flatMap(([id, list]) => list.map((c, i) => chunk({
  kind: "claim", project: "synthetic", domain: c.domain, keys: [id], text: c.text, locator: { source: `register:${id}`, startLine: i + 1, endLine: i + 1, revision: sha256(c.text) },
  version: "1", commit: null, license: "CC0-1.0", classification: ["public"], conflictGroup: c.group ?? null })));
export const CHUNKS: Chunk[] = [...symbolChunks(records, { project: "synthetic", license: "MIT", classification: ["public"] }), ...claims];

/** Reads the cited lines from the files or claims above, not from the chunks. */
export function supported(hit: Hit): boolean {
  const { source, startLine, endLine } = hit.locator, file = FILES[source];
  if (startLine === null || endLine === null) return false;
  if (file !== undefined) return file.split("\n").slice(startLine - 1, endLine).join("\n") === hit.text;
  return CLAIMS[source.replace("register:", "")]?.[startLine - 1]?.text === hit.text;
}

const q = (id: string, domain: string, kind: LabelledQuery["kind"], text: string, ...relevant: string[]): LabelledQuery => ({ id, domain, kind, text, relevant });
export const QUERIES: LabelledQuery[] = [
  q("i1", "scene", "identifier", "applyBatch", "scene/batch.ts"),
  q("i2", "scene", "identifier", "What does snapToGrid do?", "scene/units.ts"),
  q("i3", "export", "identifier", "export/queue.ts#retryDelay", "export/queue.ts"),
  q("i4", "rights", "identifier", "SYN-102", "register:SYN-102"),
  q("i5", "light", "identifier", "Where is beamDiameter used", "light/beam.ts"),
  q("l1", "scene", "lexical", "reject a batch with an older base revision", "scene/batch.ts"),
  q("l2", "export", "lexical", "render package from export queue", "export/queue.ts"),
  q("l3", "rights", "lexical", "font licence embedding distributed file", "register:SYN-101"),
  q("l4", "scene", "lexical", "camera matching surveyed points", "register:SYN-104"),
  q("l5", "export", "lexical", "layer names longer than 255 bytes", "register:SYN-105"),
  q("l6", "light", "lexical", "dimmer level between zero and full", "light/beam.ts"),
  q("p1", "scene", "paraphrase", "show lengths in feet instead of metric", "scene/units.ts"),
  q("p2", "export", "paraphrase", "back off after repeated errors", "export/queue.ts"),
  q("p3", "light", "paraphrase", "how big is the spot on the ground", "light/beam.ts"),
  q("p4", "rights", "paraphrase", "permission to use someone's picture ends with the show", "register:SYN-102"),
  q("p5", "scene", "paraphrase", "someone edited an outdated copy of the scene", "scene/batch.ts"),
  q("c1", "light", "conflict", "does gobo focus shift when the fixture warms up", "register:SYN-103"),
  q("n1", "export", "no-answer", "Which version is deployed in production right now?"),
  q("n2", "rights", "no-answer", "Who approved the Hamburg venue contract?"),
  q("n3", "light", "no-answer", "maximum safe rigging load of the truss"),
  q("n4", "scene", "no-answer", "SYN-999"),
];
