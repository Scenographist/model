import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { sha256 } from "../../src/core/digest.ts";

type Item = { id: string; project: string; revision: number; text: string };
type Job = { id: string; operation: string; project: string; generation: number };
type Charge = { operation: string; state: "settled" | "uncertain"; units: number };
type Grant = { project: string; generation: number; epoch: number; expiresAt: number };
type Snapshot = { scenes: Item[]; objects: Item[]; jobs: Job[]; meta: { sceneAt: number; objectsAt: number; queueAt: number } };
type Records = { generation: number; epoch: number; tombstones: Set<string>; checksums: Map<string, string>;
  charges: Map<string, Charge>; proposals: Set<string>; queue: Set<string>; active: Set<string> };
type Evidence = Partial<Records>;

const key = (item: Item) => JSON.stringify([item.project, item.id, item.revision]);
const withdrawn = { id: "removed", project: "gallery-a", revision: 1, text: "withdrawn-memory-sentinel" };
const removedMedia = { id: "preview", project: "gallery-a", revision: 1, text: "deleted-preview-sentinel" };
const annual = { id: "story", project: "gallery-a", revision: 4, text: "fixture catalog contents" };
const other = { id: "story", project: "gallery-b", revision: 4, text: "other project material" };
const shared = { id: "shared", project: "gallery-a", revision: 1, text: "authorized reference" };
const jobs: Job[] = [
  { id: "known", project: "gallery-a", operation: "paid-once", generation: 1 },
  { id: "export", project: "gallery-a", operation: "reply-unknown", generation: 1 },
];
const now = 120;
const snapshot: Snapshot = {
  scenes: [withdrawn, annual, other, shared],
  objects: [removedMedia, annual, other, shared],
  jobs,
  meta: { sceneAt: 100, objectsAt: 90, queueAt: 110 },
};
const currency = new Map<string, Charge>([
  ["paid-once", { operation: "paid-once", state: "settled", units: 7 }],
  ["reply-unknown", { operation: "reply-unknown", state: "uncertain", units: 0 }],
]);

function records(): Records {
  const clean = [annual, other, shared];
  return { generation: 3, epoch: 5, tombstones: new Set([key(withdrawn), key(removedMedia)]),
    checksums: new Map(clean.map(item => [key(item), sha256(item.text)])), charges: structuredClone(currency),
    proposals: new Set(["proposal-applied"]), queue: new Set(jobs.map(job => job.id)), active: new Set(["gallery-a"]),
  };
}

function reconcile(backup: Snapshot, evidence: Evidence, live: () => { epoch: number; generation: number }) {
  const started = performance.now();
  const { generation, epoch, tombstones, checksums, charges, proposals, queue, active } = evidence;
  if (generation === undefined || epoch === undefined || !tombstones || !checksums || !charges || !proposals || !queue || !active) {
    return { state: "held", reason: "missing-evidence" } as const;
  }
  const visible = new Map<string, Item>();
  const durationMs = { catalog: 0, assets: 0, queue: 0 };
  for (const [store, items] of [["catalog", backup.scenes], ["assets", backup.objects]] as const) {
    const then = performance.now();
    for (const item of items) {
      if (tombstones.has(key(item))) continue;
      if (checksums.get(key(item)) !== sha256(item.text)) return { state: "held", reason: "integrity" } as const;
      visible.set(key(item), item);
    }
    durationMs[store] = performance.now() - then;
  }

  const queueStart = performance.now();
  const dispositions = new Map<string, "already-settled" | "reconcile-before-retry">();
  for (const job of backup.jobs) {
    const charge = charges.get(job.operation);
    if (!queue.has(job.id) || !charge) return { state: "held", reason: "unbound-job" } as const;
    dispositions.set(job.operation, charge.state === "settled" ? "already-settled" : "reconcile-before-retry");
  }
  durationMs.queue = performance.now() - queueStart;
  const stillCurrent = () => {
    const current = live();
    return current.epoch === epoch && current.generation === generation;
  };
  if (!stillCurrent()) return { state: "held", reason: "concurrent-change" } as const;
  const allows = (grant: Grant, at: number) => stillCurrent() && grant.epoch === epoch
    && grant.generation === generation && grant.expiresAt > at && active.has(grant.project);
  const read = (grant: Grant, at: number) => {
    if (!allows(grant, at)) return [];
    return [...visible.values()].filter(item => item.project === grant.project).map(item => ({ ...item }));
  };
  const proposal = (grant: Grant, at: number, offered: { id: string; project: string; generation: number }) =>
    allows(grant, at) && offered.generation === generation && offered.project === grant.project && !proposals.has(offered.id);
  return {
    state: "reconciled", read, dispositions, durationMs, elapsedMs: performance.now() - started,
    permittedDigests: new Map([...visible].map(([id, item]) => [id, sha256(item.text)])),
    journal: structuredClone(charges), proposal,
    losses: { catalogMs: now - backup.meta.sceneAt, assetsMs: now - backup.meta.objectsAt, queueMs: now - backup.meta.queueAt },
  } as const;
}

test("three skewed stores recover only independently permitted objects and never replay old work", (t) => {
  const authority = records();
  const restore = () => reconcile(snapshot, authority, () => authority);
  const a = restore();
  assert.equal(a.state, "reconciled");
  const expired = { project: "gallery-a", generation: 1, epoch: 2, expiresAt: 110 };
  const authorized = { project: "gallery-a", generation: 3, epoch: 5, expiresAt: 200 };
  assert.deepEqual(a.read(expired, now), []);
  assert.deepEqual(a.read({ ...authorized, expiresAt: now }, now), []);
  assert.deepEqual(a.read({ ...authorized, project: "gallery-b" }, now), []);
  const docs = a.read(authorized, now);
  assert.deepEqual(docs.map(value => value.id), ["story", "shared"]);
  const surfaces = (items: Item[]) => ({
    retrieval: items.map(x => x.text), citations: items.map(x => x.id),
    summary: items.map(x => x.text).join(" / "), previews: items.map(x => x.text), exports: items,
  });
  const clean = surfaces(docs);
  assert(!JSON.stringify(clean).includes("sentinel"));
  // An old snapshot alone is an independent failing control for all outward projections.
  const exposed = surfaces([...snapshot.scenes, ...snapshot.objects].filter(x => x.project === "gallery-a"));
  assert.throws(() => assert(!JSON.stringify(exposed).includes("sentinel")));
  assert(exposed.citations.includes("removed"));
  assert(exposed.summary.includes(withdrawn.text));
  assert(exposed.previews.includes(removedMedia.text));
  for (const item of [annual, other, shared]) {
    const independentlyHashed = createHash("sha256").update(item.text).digest("hex");
    assert.equal(a.permittedDigests.get(key(item)), independentlyHashed);
  }
  assert.equal(a.permittedDigests.size, 3);
  const newProposal = { id: "proposal-new", project: "gallery-a", generation: 3 };
  assert.equal(a.proposal(authorized, now, newProposal), true);
  assert.equal(a.proposal(authorized, now, { ...newProposal, id: "proposal-applied" }), false);
  assert.equal(a.proposal(authorized, now, { ...newProposal, generation: 1 }), false);
  assert.deepEqual([...a.dispositions], [["paid-once", "already-settled"], ["reply-unknown", "reconcile-before-retry"]]);
  assert.deepEqual(a.losses, { catalogMs: 20, assetsMs: 30, queueMs: 10 });
  const repeat = restore();
  assert.equal(repeat.state, "reconciled");
  assert.deepEqual(repeat.journal, currency);
  assert.deepEqual(repeat.dispositions, a.dispositions);
  assert.deepEqual(repeat.read(authorized, now), docs);
  authority.generation++;
  authority.epoch++;
  authority.tombstones.add(key(shared));
  assert.deepEqual(a.read(authorized, now), []);
  assert.equal(a.proposal(authorized, now, newProposal), false);
  const newer = restore();
  assert.equal(newer.state, "reconciled");
  assert.deepEqual(newer.read(authorized, now), []);
  assert.deepEqual(newer.read({ ...authorized, epoch: 6, generation: 4 }, now), [annual]);
  assert.deepEqual(newer.journal, currency);
  t.diagnostic(JSON.stringify({ fixture: "restore/v1", lossWindowsMs: a.losses,
    recoveryByStoreMs: a.durationMs, elapsedMs: a.elapsedMs, permittedDigests: 3, unsettled: 1, replayDebits: 0 }));
});

test("incomplete records, object corruption and changes during reconciliation hold publication", () => {
  const authority = records();
  for (const field of Object.keys(authority) as (keyof Records)[]) {
    const missing: Evidence = { ...authority };
    delete missing[field];
    assert.deepEqual(reconcile(snapshot, missing, () => authority), { state: "held", reason: "missing-evidence" }, field);
  }
  const broken = structuredClone(snapshot);
  broken.objects[1]!.text = "corrupted";
  assert.deepEqual(reconcile(broken, authority, () => authority), { state: "held", reason: "integrity" });
  const badQueue = { ...authority, queue: new Set(["known"]) };
  assert.deepEqual(reconcile(snapshot, badQueue, () => authority), { state: "held", reason: "unbound-job" });
  assert.deepEqual(reconcile(snapshot, authority, () => ({ ...authority, epoch: 6 })), { state: "held", reason: "concurrent-change" });
  assert.deepEqual(authority.charges, currency);
});
