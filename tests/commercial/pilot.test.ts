// #424: what the recorded manual journey does and does not show. The journey
// itself runs in the product (tests/e2e/commercial-manual.spec.ts); this reads
// its record and refuses one that claims more than was measured.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";
import { git } from "../../src/product/git.ts";
import { PRODUCT_SHA } from "../../src/product/pin.ts";
import { needsProduct, productRepo } from "../product/support.ts";

const count = z.number().int().nonnegative(), sha = z.string().regex(/^[0-9a-f]{40}$/);
const recordSchema = z.object({
  schema: z.literal("scenographist.commercial-pilot-run/v1"), note: z.string(),
  product: z.object({ repository: z.string(), commit: sha, base: sha, test: z.string(), fixtures: z.string() }).strict(),
  command: z.string(), date: z.string(), wallSeconds: z.number().positive(), peakMiB: z.object({ browserAndRunner: count, worker: count }).strict(), skipped: count,
  participants: z.object({ unaided: count, helped: count }).strict(),
  runs: z.array(z.object({
    project: z.enum(["gallery", "event"]), input: z.enum(["keyboard", "pointer"]), width: count, status: z.enum(["passed", "failed", "skipped"]),
    steps: count, firstSaveMs: count, exportDoneMs: count, endMs: count, waitedMs: count, requests: count, saves: count, lostReplies: count, files: count,
    counts: z.object({ jobs: count, breakdowns: count, commands: count, holds: count, payments: count, packages: count }).strict(),
  }).strict()),
}).strict();
type PilotRecord = z.infer<typeof recordSchema>;

/** `synthetic` is what the browser runs show. `customer` stays open until a person finished without help. */
function judge(raw: unknown): { synthetic: "passed" | "refused"; customer: "open" | "seen"; problems: string[] } {
  const record: PilotRecord = recordSchema.parse(raw), problems: string[] = [];
  if (record.skipped) problems.push(`${record.skipped} skipped`);
  const need = (what: string, has: (r: PilotRecord["runs"][number]) => boolean) => { if (!record.runs.some(has)) problems.push(`no run: ${what}`); };
  need("gallery", (r) => r.project === "gallery");
  need("event", (r) => r.project === "event");
  need("keyboard only", (r) => r.input === "keyboard");
  need("narrow screen", (r) => r.width <= 400);
  for (const r of record.runs) {
    const name = `${r.project} ${r.input} ${r.width}`;
    if (r.status !== "passed") problems.push(`${name}: ${r.status}`);
    for (const key of ["jobs", "breakdowns", "commands", "holds", "payments"] as const) if (r.counts[key]) problems.push(`${name}: ${r.counts[key]} ${key}`);
    // One save reply and one export reply are lost on purpose; the export must still be made once.
    if (r.lostReplies !== 2) problems.push(`${name}: ${r.lostReplies} lost replies, not 2`);
    if (r.counts.packages !== 1) problems.push(`${name}: ${r.counts.packages} packages, not 1`);
    if (!(r.firstSaveMs < r.exportDoneMs && r.exportDoneMs < r.endMs && r.waitedMs < r.endMs)) problems.push(`${name}: times out of order`);
  }
  return { synthetic: problems.length ? "refused" : "passed", customer: record.participants.unaided ? "seen" : "open", problems };
}
const recorded = () => JSON.parse(readFileSync(new URL("../../docs/evidence/commercial-pilot.json", import.meta.url), "utf8")) as PilotRecord;

test("the recorded runs cover both projects and spent nothing, and no customer has tried it", () => {
  assert.deepEqual(judge(recorded()), { synthetic: "passed", customer: "open", problems: [] });
});

test("a record that is short of the contract is refused, and accepted again once corrected", () => {
  const changes: [string, (r: PilotRecord) => void][] = [
    ["event pointer 1440: 1 jobs", (r) => { r.runs[2]!.counts.jobs = 1; }],
    ["gallery keyboard 1280: 1 holds", (r) => { r.runs[0]!.counts.holds = 1; }],
    ["gallery pointer 390: 2 packages, not 1", (r) => { r.runs[1]!.counts.packages = 2; }],
    ["gallery pointer 390: skipped", (r) => { r.runs[1]!.status = "skipped"; }],
    ["gallery keyboard 1280: 0 lost replies, not 2", (r) => { r.runs[0]!.lostReplies = 0; }],
    ["no run: event", (r) => { r.runs.pop(); }],
    ["no run: keyboard only", (r) => { r.runs.shift(); }],
    ["1 skipped", (r) => { r.skipped = 1; }],
  ];
  for (const [problem, change] of changes) {
    const record = recorded();
    change(record);
    assert.deepEqual(judge(record), { synthetic: "refused", customer: "open", problems: [problem] });
  }
  assert.equal(judge(recorded()).synthetic, "passed");
});

test("a helped participant is not an unaided one", () => {
  const record = recorded();
  record.participants.helped = 3;
  assert.equal(judge(record).customer, "open");
  record.participants.unaided = 1;
  assert.equal(judge(record).customer, "seen");
});

test("the supported product commit cannot run the event journey", needsProduct, () => {
  const has = (path: string) => git(productRepo, ["cat-file", "-e", `${PRODUCT_SHA}:${path}`]).status === 0;
  // The scene, its planning files and the engine pack are there; the equipment list, the cue files and the test are not.
  assert.deepEqual(
    ["shared/scene.ts", "shared/lens/experience/packs.ts", "worker/services/export/engine-profile.ts", "shared/equipment/catalogue.ts", "shared/export/timing-files.ts", recorded().product.test].map(has),
    [true, true, true, false, false, false],
  );
});
