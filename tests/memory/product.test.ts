import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { digestOf } from "../../src/research/canonical.ts";
import { MemoryReader, type AuthoritySnapshot } from "../../src/memory/reader.ts";
import { fromProduct, productFingerprint, type ProductReading } from "../../src/memory/product.ts";
import { evidenceProblems } from "../../src/memory/records.ts";
import { git, requireCommit } from "../../src/product/git.ts";
import { PRODUCT_REPOSITORY, PRODUCT_SHA } from "../../src/product/pin.ts";
import { FILE, hex, sha } from "./fixtures.ts";

const FINGERPRINT = `f_${"1".repeat(32)}`, ASSERTION = `a_${"2".repeat(32)}`;
const repairV1 = (id: string) => ({
  schema: "sceno.intelligence.repair/v1", repository: PRODUCT_REPOSITORY, testedSha: sha("fixed"), run: null, id, status: "verified",
  failure: { fingerprint: FINGERPRINT, beforeSha: sha("broken"), assertions: [ASSERTION], evidence: [hex("before-run")] },
  fix: { commits: [sha("fixed")], patchSha256: hex("patch") }, verification: { passed: [ASSERTION], failed: [] as string[], evidence: [hex("after-run")] }, recordedAt: "2026-12-20T09:00:00.000Z",
});
const RIGHTS = { retrieval: "granted", evaluation: "denied", "repair-guidance": "granted", training: "denied" } as const;
const query = { principal: "p", project: PRODUCT_REPOSITORY, purpose: "repair-guidance" as const, fingerprint: productFingerprint(FINGERPRINT), blobs: { [FILE.path]: FILE.blob } };
const proof = { verifier: "verifier-local", author: "agent-local", sourceTasks: ["task-9"], receiptDigest: hex("isolated") };
const recall = (snapshot: () => AuthoritySnapshot, records: ReturnType<typeof fromProduct>["records"]) =>
  new MemoryReader({ authority: { snapshot }, policy: { decide: () => ({ allow: true, reason: "" }) }, now: () => 0, holdout: new Set() }, records);

function reading(over: Partial<ProductReading> = {}): ProductReading {
  const repair = repairV1(`r_${"3".repeat(32)}`), id = `adm_${"4".repeat(32)}`;
  return { installed: { generation: { repository: PRODUCT_REPOSITORY, testedSha: repair.testedSha, manifestDigest: hex("m"), admissions: [id], revocationEpoch: 3 }, evidence: [repair] },
    admissions: { [id]: { id, repository: repair.repository, testedSha: repair.testedSha, state: "approved", rights: RIGHTS, subject: { kind: "repair", digest: digestOf(repair) }, producer: { principal: "producer-local" }, reviewer: { principal: "reviewer-local" } } },
    epoch: 3, killSwitchEngaged: false, activeReviewers: ["reviewer-local"], expiresAt: { [id]: 100 }, proofOf: () => proof, touches: () => ({ component: "scene/batch", applies: [FILE] }), ...over };
}

test("a product reading becomes a complete record and keeps its admission", () => {
  const { records, snapshot } = fromProduct(reading());
  assert.deepEqual(records.map(evidenceProblems), [[]]);
  assert.equal(recall(() => snapshot, records).recall(query).status, "found");
});

test("parts that do not belong together are refused, and unprovable ones are left out", () => {
  const good = reading(), [id] = Object.keys(good.admissions) as [string], repair = good.installed.evidence[0] as ReturnType<typeof repairV1>;
  assert.throws(() => fromProduct(reading({ epoch: 4 })), { code: "product-epoch-mismatch" });
  assert.throws(() => fromProduct(reading({ installed: { ...good.installed, evidence: [] } })), { code: "product-evidence-mismatch" });
  assert.throws(() => fromProduct(reading({ installed: { ...good.installed, evidence: [{ ...repair, recordedAt: "2026-12-21T09:00:00.000Z" }] } })), { code: "product-admission-mismatch" });
  assert.deepEqual(fromProduct(reading({ proofOf: () => null })).records, []);
  assert.deepEqual(fromProduct(reading({ touches: () => null })).records, []);
  // The reviewer also wrote the patch.
  const own = fromProduct(reading({ proofOf: () => ({ ...proof, author: "reviewer-local" }) }));
  assert.deepEqual(own.records.map(evidenceProblems), [["not-independent"]]);
  const mixed = structuredClone(repair);
  mixed.verification.failed.push(`a_${"5".repeat(32)}`);
  const flaky = fromProduct(reading({ installed: { ...good.installed, evidence: [mixed] }, admissions: { [id]: { ...(good.admissions[id] as object), subject: { kind: "repair", digest: digestOf(mixed) } } } }));
  assert.deepEqual(flaky.records.map(evidenceProblems), [["flaky-result"]]);
});

/** The product's own modules, taken from its Git objects at the pinned commit. Never from its working tree. */
async function product(t: TestContext) {
  const repo = process.env["SCENO_PRODUCT_PATH"];
  if (!repo) return null;
  requireCommit(repo, PRODUCT_SHA);
  const root = mkdtempSync(join(tmpdir(), "sceno-product-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const names = git(repo, ["ls-tree", "-r", "--name-only", PRODUCT_SHA, "scripts/intelligence", "schemas/intelligence", "docs/intelligence/authority-matrix.json"]).stdout.toString().trim().split("\n");
  for (const name of names.filter((n) => /^scripts\/intelligence\/[a-z0-9-]+\.mjs$|\.json$/.test(n) && !n.includes(".test."))) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), git(repo, ["show", `${PRODUCT_SHA}:${name}`]).stdout);
  }
  const load = (name: string) => import(pathToFileURL(join(root, "scripts/intelligence", `${name}.mjs`)).href) as Promise<Record<string, any>>;
  return { admission: await load("admission"), authority: await load("authority"), sync: await load("generation-sync"), schemas: await load("schemas") };
}

test("against the real product modules at the pin: sign, install, read, recall, revoke", async (t) => {
  const m = await product(t);
  if (!m) return t.skip("set SCENO_PRODUCT_PATH to a clone that holds the pinned commit");
  const repair = repairV1(m.schemas.repairId({ fingerprint: FINGERPRINT, beforeSha: sha("broken"), testedSha: sha("fixed"), patchSha256: hex("patch") }));
  assert.deepEqual(m.schemas.validate("repair", repair), []);
  // The same digest on both sides, or no admission could ever be matched.
  assert.equal(digestOf(repair), m.schemas.recordDigest(repair));

  // A fixed test key. It signs nothing outside this test.
  const privateKey = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 7)]), format: "der", type: "pkcs8" });
  const reviewer = { role: "reviewer", principal: "reviewer-local" }, signer = { keyId: reviewer.principal, privateKey };
  const publicKeys = [{ keyId: reviewer.principal, identity: "reviewer", algorithm: "Ed25519", publicKey: m.authority.encodePublicKey(createPublicKey(privateKey)), status: "active" }];
  const ledger = new m.admission.MemoryStore(), authority = new m.admission.AdmissionAuthority({ store: ledger, publicKeys });
  const pending = m.admission.requestReview({ repository: PRODUCT_REPOSITORY, testedSha: repair.testedSha, subject: { kind: "repair", digest: digestOf(repair) }, producer: { role: "producer", principal: "producer-local" }, at: "2026-12-20T10:00:00Z" });
  authority.submit(pending);
  const decision = authority.decide(pending.id, m.schemas.recordDigest(pending), { decision: "approved", reviewer, rights: RIGHTS, at: "2026-12-20T11:00:00Z", killSwitchEngaged: false, ...signer });

  const now = Date.parse("2026-12-20T12:00:00Z"), expiresAt = "2026-12-20T13:00:00.000Z", dir = mkdtempSync(join(tmpdir(), "sceno-store-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new m.sync.GenerationStore(dir, { repository: PRODUCT_REPOSITORY, maxApprovalAgeMs: 7_200_000, clock: () => now, readAuthority: () => ledger.read(), controls: () => ({ publicKeys, killSwitchEngaged: false }) });
  store.install(m.sync.signGeneration({ repository: PRODUCT_REPOSITORY, testedSha: repair.testedSha, rights: RIGHTS, entries: [{ admissionId: decision.id, evidence: repair, expiresAt }], ...signer },
    { readAuthority: () => ledger.read(), publicKeys, now, maxApprovalAgeMs: 7_200_000, killSwitchEngaged: false }));

  const read = () => fromProduct(reading({ installed: store.read("repair-guidance", repair.testedSha), admissions: ledger.read().records, epoch: authority.epoch(), expiresAt: { [decision.id]: Date.parse(expiresAt) } }));
  const { records } = read();
  assert.deepEqual(records.map(evidenceProblems), [[]]);
  const reader = recall(() => read().snapshot, records), found = reader.recall(query);
  assert.deepEqual(found.status === "found" && found.candidates.map((c) => c.evidence.admission), [decision.id]);

  authority.revoke(decision.id, m.schemas.recordDigest(decision), { by: reviewer, reason: "incorrect", at: "2026-12-20T12:10:00Z", ...signer });
  // The product store now refuses to read. A reader that cannot see its authority recalls nothing.
  assert.throws(read, { code: "stale-epoch" });
  assert.deepEqual(reader.recall(query), { status: "insufficient-evidence" });
});
