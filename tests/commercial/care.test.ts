import assert from "node:assert/strict";
import { test } from "node:test";
import { sha256 } from "../../src/core/digest.ts";

type Effect = "unknown" | "settled" | "none";
type Result = "delivered" | "missing" | "pending" | "denied";
type Incident = "checkout" | "duplicate" | "unplaced" | "undo" | "expired" | "timeout";
type Capsule = { account: string; project: string; scope: string; epoch: number; expiresAt: number };
type Record = { project: string; account: string; operation: string; reference: string; incident: Incident; private: unknown };
type Work = { operation: string; project: string; request: string; attempt: string; job: string; release: string;
  artifact: Result; effect: Effect; private: unknown };
const samples = [
  ["checkout", "unknown", "pending", "billing-reconciliation"],
  ["duplicate", "settled", "delivered", "support"],
  ["unplaced", "settled", "missing", "delivery-operations"],
  ["undo", "none", "pending", "scene-operations"],
  ["expired", "none", "denied", "access-owner"],
  ["timeout", "unknown", "missing", "billing-reconciliation"],
] as const satisfies readonly [Incident, Effect, Result, string][];
const markers = ["léa@synthetic.invalid", "synthetic-address-35", "fixture-signed-url.invalid", "fixture-sig-secret",
  "fictional design prompt", "private-looking client label", "/synthetic/customer/project", "payment-demo-4111"];
const sensitive = { arbitrary: [{ nested: { email: markers[0], address: markers[1], url: `https://${markers[2]}/?${markers[3]}` } },
  { detail: { prompt: markers[4], client: markers[5], path: markers[6], payment: markers[7] } }] };
const id = (kind: string, value: string) => sha256(`care-fixture/v1/${kind}/${value}`).slice(0, 24);

function scenario() {
  const account = "studio-a";
  const project = "gallery-a";
  const cases: Record[] = [];
  const evidence: Work[] = [];
  for (const [incident, effect, artifact] of samples) {
    const operation = id("operation", incident), reference = id("case", incident);
    const good = { operation, project, request: id("request", incident), attempt: id("attempt", incident),
      job: id("job", incident), release: "fixture-release-1", artifact, effect, private: sensitive };
    evidence.push({ ...good, project: "gallery-b", request: id("foreign-request", incident) }, good);
    cases.push({ account: "studio-b", project: "gallery-b", operation, reference, incident, private: sensitive },
      { account, project, operation, reference, incident, private: sensitive });
  }
  return { cases, evidence };
}

const routes = {
  checkout: "billing-reconciliation", duplicate: "support", unplaced: "delivery-operations",
  undo: "scene-operations", expired: "access-owner", timeout: "model-operations",
} as const;
const action = {
  checkout: "review existing checkout",
  duplicate: "confirm one recorded operation",
  unplaced: "compare committed artifact and scene placement",
  undo: "compare undo receipt and current scene revision",
  expired: "refer to workspace access owner",
  timeout: "compare model receipt and job outcome",
} as const;

class CareFixture {
  epoch = 5;
  now = 100;
  onDuty = true;
  readonly audit: { ref: string; result: "released" | "denied" | "unavailable" }[] = [];
  readonly data = scenario();
  readonly lease: Capsule = { account: "studio-a", project: "gallery-a", scope: "trace", epoch: 5, expiresAt: 200 };

  private authorized(grant: Capsule | null) {
    return grant !== null && grant.scope === "trace" && grant.epoch === this.epoch && grant.expiresAt > this.now;
  }

  async trace(reference: string, grant: Capsule | null, afterRead = async () => {}) {
    const ref = id("audit", reference);
    const reject = (result: "denied" | "unavailable") => {
      this.audit.push({ ref, result });
      return null;
    };
    if (!grant || !this.authorized(grant)) return reject("denied");
    const cases = this.data.cases.filter(row => row.reference === reference
      && row.account === grant.account && row.project === grant.project);
    if (cases.length !== 1) return reject("unavailable");
    const row = cases[0]!;
    const matches = this.data.evidence.filter(entry => entry.project === grant.project && entry.operation === row.operation);
    await afterRead();
    if (!this.authorized(grant)) return reject("denied");
    if (matches.length !== 1) return reject("unavailable");
    const entry = matches[0]!;
    const owner = entry.effect === "unknown" ? "billing-reconciliation" : routes[row.incident];
    this.audit.push({ ref, result: "released" });
    return { operation: row.operation, request: entry.request, attempt: entry.attempt, job: entry.job,
      release: entry.release, effect: entry.effect, artifact: entry.artifact,
      owner: this.onDuty ? owner : "duty-incident-lead",
      next: entry.effect === "unknown" ? "reconcile existing operation" : action[row.incident] };
  }

  async attach(grant: Capsule | null, consent: boolean, afterPreview = async () => {}) {
    if (!grant || !this.authorized(grant)) return null;
    const preview = { kind: "support-summary", fields: ["status", "opaque-reference"] };
    await afterPreview();
    if (!consent || !this.authorized(grant)) return { preview, included: false };
    return { preview, included: true };
  }
}

function noPrivate(value: unknown) {
  const serialized = JSON.stringify(value);
  for (const marker of markers) assert.equal(serialized.includes(marker), false, "synthetic private data exposed");
}

test("all six authorized cases resolve to their own operation and a safe next action", async (t) => {
  const care = new CareFixture();
  let falseCorrelations = 0;
  let untraceable = 0;
  const start = performance.now();
  for (const [incident, effect, artifact, owner] of samples) {
    const reply = await care.trace(id("case", incident), care.lease);
    if (!reply) untraceable++;
    assert.ok(reply);
    if (reply.operation !== id("operation", incident) || reply.request !== id("request", incident)) falseCorrelations++;
    assert.deepEqual([reply.operation, reply.request, reply.attempt, reply.job, reply.effect, reply.artifact, reply.owner],
      [id("operation", incident), id("request", incident), id("attempt", incident), id("job", incident), effect, artifact, owner]);
    if (effect === "unknown") assert.equal(reply.next, "reconcile existing operation");
    noPrivate(reply);
  }
  assert.equal(falseCorrelations, 0);
  assert.equal(untraceable, 0);
  assert.equal(care.audit.filter(x => x.result === "released").length, 6);
  noPrivate(care.audit);
  t.diagnostic(JSON.stringify({ cases: 6, falseCorrelations, untraceable, redactionMisses: 0,
    elapsedMs: performance.now() - start }));
});

test("absence, ambiguity, stale scope and mid-read revocation release nothing", async () => {
  const fixture = new CareFixture();
  const reference = id("case", "checkout");
  assert.equal(await fixture.trace(reference, null), null);
  assert.equal(await fixture.trace(reference, { ...fixture.lease, project: "gallery-b" }), null);
  assert.equal(await fixture.trace(reference, { ...fixture.lease, scope: "expired-role" }), null);
  assert.equal(await fixture.trace(reference, { ...fixture.lease, expiresAt: fixture.now }), null);
  const own = fixture.data.evidence.find(row => row.project === fixture.lease.project && row.operation === id("operation", "checkout"))!;
  fixture.data.evidence.push({ ...own, attempt: id("attempt", "ambiguous") });
  assert.equal(await fixture.trace(reference, fixture.lease), null);
  fixture.data.evidence.pop();
  assert.equal(await fixture.trace(reference, fixture.lease, async () => { fixture.epoch++; }), null);
  assert.equal(await fixture.trace(reference, fixture.lease), null);
  assert.deepEqual(fixture.audit.map(row => row.result),
    ["denied", "unavailable", "denied", "denied", "unavailable", "denied", "denied"]);
  noPrivate(fixture.audit);
});

test("a recursive leak control fails and attachment consent survives neither absence nor revocation", async () => {
  const fixture = new CareFixture();
  for (const marker of markers) assert.throws(() => noPrivate({ nested: [{ text: marker }] }));
  assert.throws(() => noPrivate(fixture.data.cases));
  fixture.onDuty = false;
  const reply = await fixture.trace(id("case", "timeout"), fixture.lease);
  assert.ok(reply);
  assert.equal(reply.owner, "duty-incident-lead");
  assert.equal(reply.next, "reconcile existing operation");
  assert.equal((await fixture.attach(fixture.lease, false))?.included, false);
  assert.equal((await fixture.attach(fixture.lease, true))?.included, true);
  assert.equal((await fixture.attach(fixture.lease, true, async () => { fixture.epoch++; }))?.included, false);
  assert.equal(await fixture.attach(fixture.lease, true), null);
  noPrivate(reply);
});
