// #425: when a package may be handed over for commercial use, and what a later
// event takes away. The rules here are this issue's; the product applies none of
// them yet. What the product really does is measured in its own test
// (worker/test/commercial-handoff.test.ts) and recorded in docs/evidence.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";
import { git } from "../../src/product/git.ts";
import { PRODUCT_SHA } from "../../src/product/pin.ts";
import { needsProduct, productRepo } from "../product/support.ts";

const digest = z.string().regex(/^[0-9a-f]{64}$/), text = z.string().min(1), day = z.iso.date();
const rightsSchema = z.object({
  version: text, uses: z.array(z.enum(["commercial", "review"])), recipients: z.array(text), share: z.boolean(),
  until: day.nullable(), withdrawn: z.boolean(), supersededBy: text.nullable(),
}).strict();
const dependencySchema = z.object({
  path: text, sha256: digest, units: text.nullable(), origin: z.enum(["generated", "original", "referenced"]), model: text.nullable(),
  restricted: z.boolean(), critical: z.boolean(), needs: z.array(text),
  /** null: nobody decided. That is never a yes. */
  rights: rightsSchema.nullable(),
  /** Left out on purpose, by a named decision. */
  omitted: z.object({ reason: text, decision: text }).strict().nullable(),
  /** Another file, approved to stand in for this one. */
  replacement: z.object({ path: text, decision: text }).strict().nullable(),
}).strict();
const handoffSchema = z.object({
  take: text, revision: z.number().int().positive(), recipient: text, use: z.enum(["commercial", "review"]), dependencies: z.array(dependencySchema).min(1),
}).strict();
type Handoff = z.infer<typeof handoffSchema>;
type Rights = z.infer<typeof rightsSchema>;
/** Everywhere else a source can be seen: a thumbnail, a signed link, a cached review, a support bundle. */
type Surfaces = Record<string, readonly string[]>;

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const bytesOf = (path: string) => new TextEncoder().encode(`synthetic ${path}`);

function rightsProblem(rights: Rights | null, h: Handoff, today: string): string | null {
  if (!rights) return "rights unknown";
  if (rights.withdrawn) return "source withdrawn";
  if (rights.supersededBy) return `rights ${rights.version} superseded by ${rights.supersededBy}`;
  if (rights.until && rights.until < today) return `rights ended ${rights.until}`;
  if (!rights.uses.includes(h.use)) return `not for ${h.use} use`;
  return rights.recipients.includes(h.recipient) ? null : `not for ${h.recipient}`;
}

/** Everything that stops this handoff, against the files really delivered. An empty list is no licence, only no known obstacle. */
function obstacles(raw: unknown, delivered: ReadonlyMap<string, Uint8Array>, today: string, surfaces: Surfaces = {}): string[] {
  const h = handoffSchema.parse(raw), byPath = new Map(h.dependencies.map((d) => [d.path, d])), out: string[] = [];
  if (byPath.size !== h.dependencies.length) out.push("a path is listed twice");
  for (const path of delivered.keys()) if (!byPath.has(path)) out.push(`${path}: delivered but not listed`);
  for (const d of h.dependencies) {
    const bytes = delivered.get(d.path);
    if (d.origin === "generated" && !d.model) out.push(`${d.path}: generated, model version unknown`);
    if (d.restricted) {
      if (bytes && !d.omitted) out.push(`${d.path}: restricted, delivered`);
      for (const [surface, shown] of Object.entries(surfaces)) if (shown.includes(d.path)) out.push(`${d.path}: restricted, seen in ${surface}`);
    }
    if (d.omitted) {
      if (bytes) out.push(`${d.path}: omitted but delivered`);
      const other = d.replacement && byPath.get(d.replacement.path);
      if (d.critical && (!other || other.omitted || !delivered.has(other.path))) out.push(`${d.path}: critical and left out with nothing in its place`);
      continue;
    }
    for (const need of d.needs) {
      const target = byPath.get(need);
      if (!target) out.push(`${d.path}: needs ${need}, which is not listed`);
      else if (target.omitted) out.push(`${d.path}: needs ${need}, which is omitted`);
    }
    if (!bytes) out.push(`${d.path}: missing`);
    else if (hash(bytes) !== d.sha256) out.push(`${d.path}: contents differ`);
    if (!d.units) out.push(`${d.path}: units unknown`);
    const problem = rightsProblem(d.rights, h, today);
    if (problem) out.push(`${d.path}: ${problem}`);
  }
  return out;
}

/** The separate rights. A copy that has left is not reachable, so its row says what may be done with it, never that it is gone. */
function permits(h: Handoff, delivered: ReadonlyMap<string, Uint8Array>, today: string, has: { access: boolean }) {
  const clear = obstacles(h, delivered, today).length === 0, kept = h.dependencies.filter((d) => !d.omitted);
  return {
    /** Evidence of what was handed over: only the owner's access decides, not the rights. */
    readOldReceipt: has.access,
    download: has.access && clear, reissue: has.access && clear,
    share: has.access && clear && kept.every((d) => d.rights!.share),
    priorCopy: clear ? "may be used" : "exists, permission not established",
  };
}

const rights = (over: Partial<Rights> = {}): Rights => ({ version: "R1", uses: ["commercial"], recipients: ["Workshop"], share: false, until: "2027-06-30", withdrawn: false, supersededBy: null, ...over });
function fixture(): Handoff {
  const file = (path: string, over: Partial<Handoff["dependencies"][number]> = {}) => ({
    path, sha256: hash(bytesOf(path)), units: "metres, Y up", origin: "original" as const, model: null, restricted: false, critical: true, needs: [], rights: rights(), omitted: null, replacement: null, ...over,
  });
  return {
    take: "Opening", revision: 4, recipient: "Workshop", use: "commercial",
    dependencies: [
      file("engine/scene.glb", { needs: ["models/deck.glb", "textures/oak.png"] }),
      file("models/deck.glb", { origin: "generated", model: "synthetic-mesh 1" }),
      file("textures/oak.png", { origin: "referenced", units: "pixels" }),
      file("fonts/sign.otf", { origin: "referenced", units: "none", restricted: true, critical: false, rights: null, omitted: { reason: "licence does not allow passing it on", decision: "D7" } }),
    ],
  };
}
const files = (h: Handoff) => new Map(h.dependencies.filter((d) => !d.omitted).map((d) => [d.path, bytesOf(d.path)]));
const TODAY = "2026-12-28";
const at = (h: Handoff, path: string) => h.dependencies.find((d) => d.path === path)!;

test("a closed package with decided rights and one authorised omission has no known obstacle", () => {
  const h = fixture();
  assert.deepEqual(obstacles(h, files(h), TODAY, { thumbnail: ["models/deck.glb"], review: ["engine/scene.glb"] }), []);
});

test("each gap alone stops the handoff and is named, and the corrected package passes again", () => {
  type Change = (h: Handoff, f: Map<string, Uint8Array>) => void;
  const cases: [string, Change][] = [
    ["textures/oak.png: missing", (_h, f) => { f.delete("textures/oak.png"); }],
    ["textures/oak.png: contents differ", (_h, f) => { f.set("textures/oak.png", bytesOf("another")); }],
    ["extra.txt: delivered but not listed", (_h, f) => { f.set("extra.txt", bytesOf("extra.txt")); }],
    ["engine/scene.glb: needs textures/ash.png, which is not listed", (h) => { at(h, "engine/scene.glb").needs.push("textures/ash.png"); }],
    ["models/deck.glb: rights unknown", (h) => { at(h, "models/deck.glb").rights = null; }],
    ["models/deck.glb: source withdrawn", (h) => { at(h, "models/deck.glb").rights!.withdrawn = true; }],
    ["textures/oak.png: rights R1 superseded by R2", (h) => { at(h, "textures/oak.png").rights!.supersededBy = "R2"; }],
    ["textures/oak.png: rights ended 2026-12-27", (h) => { at(h, "textures/oak.png").rights!.until = "2026-12-27"; }],
    ["models/deck.glb: not for commercial use", (h) => { at(h, "models/deck.glb").rights!.uses = ["review"]; }],
    ["models/deck.glb: not for Workshop", (h) => { at(h, "models/deck.glb").rights!.recipients = ["Studio"]; }],
    ["models/deck.glb: generated, model version unknown", (h) => { at(h, "models/deck.glb").model = null; }],
    ["engine/scene.glb: units unknown", (h) => { at(h, "engine/scene.glb").units = null; }],
    ["fonts/sign.otf: omitted but delivered", (_h, f) => { f.set("fonts/sign.otf", bytesOf("fonts/sign.otf")); }],
    ["textures/oak.png: critical and left out with nothing in its place", (h, f) => {
      at(h, "engine/scene.glb").needs = ["models/deck.glb"];
      at(h, "textures/oak.png").omitted = { reason: "no licence", decision: "D8" };
      f.delete("textures/oak.png");
    }],
  ];
  for (const [problem, change] of cases) {
    const h = fixture(), f = files(h);
    change(h, f);
    assert.deepEqual(obstacles(h, f, TODAY), [problem]);
  }
  assert.deepEqual(obstacles(fixture(), files(fixture()), TODAY), []);
});

test("an approved replacement closes a critical omission only when it is in the package itself", () => {
  const h = fixture(), oak = at(h, "textures/oak.png");
  oak.omitted = { reason: "no licence", decision: "D8" };
  oak.replacement = { path: "textures/plain.png", decision: "D9" };
  h.dependencies.push({ ...oak, path: "textures/plain.png", sha256: hash(bytesOf("textures/plain.png")), omitted: null, replacement: null });
  const f = files(h);
  assert.deepEqual(obstacles(h, f, TODAY), ["engine/scene.glb: needs textures/oak.png, which is omitted"]);
  at(h, "engine/scene.glb").needs = ["models/deck.glb", "textures/plain.png"];
  assert.deepEqual(obstacles(h, f, TODAY), []);
  f.delete("textures/plain.png");
  assert.deepEqual(obstacles(h, f, TODAY), ["textures/oak.png: critical and left out with nothing in its place", "textures/plain.png: missing"]);
});

test("a restricted source is refused wherever else it can be seen", () => {
  const h = fixture();
  for (const surface of ["thumbnail", "signed link", "cached review", "support bundle"])
    assert.deepEqual(obstacles(h, files(h), TODAY, { [surface]: ["fonts/sign.otf"] }), [`fonts/sign.otf: restricted, seen in ${surface}`]);
});

test("an included restricted file blocks delivery even when its rights fields look complete", () => {
  const h = fixture(), font = at(h, "fonts/sign.otf");
  font.omitted = null;
  font.rights = rights({ share: true });
  const f = files(h);
  assert.deepEqual(obstacles(h, f, TODAY), ["fonts/sign.otf: restricted, delivered"]);
  assert.deepEqual(permits(h, f, TODAY, { access: true }), {
    readOldReceipt: true, download: false, reissue: false, share: false, priorCopy: "exists, permission not established",
  });
});

test("an authorized omission cannot leave a delivered file pointing at missing bytes", () => {
  const h = fixture(), scene = at(h, "engine/scene.glb");
  scene.needs.push("fonts/sign.otf");
  assert.deepEqual(obstacles(h, files(h), TODAY), ["engine/scene.glb: needs fonts/sign.otf, which is omitted"]);
  scene.needs.pop();
  assert.deepEqual(obstacles(h, files(h), TODAY), []);
});

test("downloading, sharing and an earlier copy are separate, and losing one never claims the copy is gone", () => {
  const h = fixture(), f = files(h);
  assert.deepEqual(permits(h, f, TODAY, { access: true }), { readOldReceipt: true, download: true, reissue: true, share: false, priorCopy: "may be used" });
  for (const d of h.dependencies) if (d.rights) d.rights.share = true;
  assert.equal(permits(h, f, TODAY, { access: true }).share, true);
  assert.deepEqual(permits(h, f, TODAY, { access: false }), { readOldReceipt: false, download: false, reissue: false, share: false, priorCopy: "may be used" });
  at(h, "models/deck.glb").rights!.withdrawn = true;
  assert.deepEqual(permits(h, f, TODAY, { access: true }), { readOldReceipt: true, download: false, reissue: false, share: false, priorCopy: "exists, permission not established" });
});

const status = z.number().int();
const recordSchema = z.object({
  schema: z.literal("scenographist.commercial-handoff-run/v1"), note: text,
  product: z.object({ repository: text, commit: z.string().regex(/^[0-9a-f]{40}$/), base: z.string().regex(/^[0-9a-f]{40}$/), test: text }).strict(),
  command: text, date: day, passed: z.number().int().positive(), skipped: status, wallSeconds: z.number().positive(), peakMiB: status.positive(),
  receivers: z.array(z.object({ format: text, application: text, version: text, evidence: text, openMs: status.positive() }).strict()),
  matrix: z.array(z.object({
    event: text, oldReceipt: z.union([z.enum(["current", "held", "revoked"]), status]), secondDownload: z.enum(["all", "none"]),
    reissue: status, newExport: status, guestTake: status, guestMesh: status, copyChecks: z.boolean(),
  }).strict()),
}).strict();
const recorded = () => recordSchema.parse(JSON.parse(readFileSync(new URL("../../docs/evidence/commercial-handoff.json", import.meta.url), "utf8")));
type Recorded = ReturnType<typeof recorded>;

/** Whether the record covers this issue's events, and whether any real receiver opened a file. */
function judge(record: Recorded) {
  const problems: string[] = [], row = (event: string) => record.matrix.find((r) => r.event === event);
  if (record.skipped) problems.push(`${record.skipped} skipped`);
  for (const event of ["nothing happens", "the plan lapses", "the owner's sessions end", "the guest link is revoked", "the guest link expires", "the project moves on",
    "a packaged file is no longer stored", "the source mesh is no longer stored", "the scene is deleted", "the project is deleted"]) if (!row(event)) problems.push(`no row: ${event}`);
  for (const r of record.matrix) {
    if (!r.copyChecks) problems.push(`${r.event}: an earlier copy no longer checks`);
    if (r.oldReceipt !== "current" && r.reissue < 400) problems.push(`${r.event}: a receipt was issued while the old one was not current`);
    if (r.guestTake >= 400 && r.guestMesh < 400) problems.push(`${r.event}: the guest still gets the mesh`);
  }
  return { problems, receivers: record.receivers.length ? "seen" : "open" };
}

test("the recorded product run covers every event, and no receiving application has opened a file", () => {
  assert.deepEqual(judge(recorded()), { problems: [], receivers: "open" });
});

test("a record that leaves something out or lets something through is refused", () => {
  const change = (event: string, over: Partial<Recorded["matrix"][number]>) => (r: Recorded) => { Object.assign(r.matrix.find((x) => x.event === event)!, over); };
  const cases: [string, (r: Recorded) => void][] = [
    ["1 skipped", (r) => { r.skipped = 1; }],
    ["no row: the plan lapses", (r) => { r.matrix = r.matrix.filter((x) => x.event !== "the plan lapses"); }],
    ["the guest link is revoked: the guest still gets the mesh", change("the guest link is revoked", { guestMesh: 200 })],
    ["a packaged file is no longer stored: a receipt was issued while the old one was not current", change("a packaged file is no longer stored", { reissue: 201 })],
    ["the project is deleted: an earlier copy no longer checks", change("the project is deleted", { copyChecks: false })],
  ];
  for (const [problem, apply] of cases) {
    const record = recorded();
    apply(record);
    assert.deepEqual(judge(record).problems, [problem]);
  }
});

test("the supported product commit has packages but no receipts", needsProduct, () => {
  const has = (path: string) => git(productRepo, ["cat-file", "-e", `${PRODUCT_SHA}:${path}`]).status === 0;
  assert.deepEqual(
    ["worker/routes/exports.ts", "shared/export/portable-handoff.ts", "worker/routes/export-receipts.ts", "shared/export/package-receipt.ts", recorded().product.test].map(has),
    [true, true, false, false, false],
  );
});
