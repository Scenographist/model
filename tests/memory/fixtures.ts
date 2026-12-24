import { sha256 } from "../../src/research/canonical.ts";
import type { AdmissionRecord, AuthorityPort, AuthoritySnapshot, MemoryQuery } from "../../src/memory/reader.ts";
import { recordId, type MemoryRecord } from "../../src/memory/records.ts";

export const hex = (label: string): string => sha256(label);
export const sha = (label: string): string => hex(label).slice(0, 40);
export const BEFORE = sha("before"), AFTER = sha("after"), FILE = { path: "scene/batch.ts", blob: sha("blob") };

export const repair = (over: Partial<MemoryRecord> = {}): MemoryRecord => ({
  kind: "repair", project: "synthetic", origin: "agent", producer: "agent-one", summary: "Compare the base revision before applying a batch.", fingerprint: hex("failure"), component: "scene/batch",
  applies: [FILE], testedSha: AFTER, patch: { digest: hex("patch"), author: "agent-one" },
  baseline: { sha: BEFORE, attempts: ["fail"], assertions: ["a1"], receipt: hex("r1") }, fixed: { sha: AFTER, attempts: ["pass", "pass"], assertions: ["a1", "a2"], receipt: hex("r2") },
  reproduction: { by: "verifier-one", startSha: BEFORE, resultSha: AFTER, isolated: true, outcome: "pass", receipt: hex("r3") }, review: { by: "reviewer-one", decision: "approve", receipt: hex("r4") },
  admissionId: "adm-1", sourceTasks: ["task-1"], derivedFrom: [], supersedes: null, rollbackSha: BEFORE, ...over,
});
export const negative = (over: Partial<MemoryRecord> = {}): MemoryRecord => repair({ kind: "negative", summary: "Retrying does not help.", patch: { digest: hex("patch-2"), author: "agent-one" }, admissionId: "adm-2",
  fixed: { sha: AFTER, attempts: ["fail"], assertions: ["a1"], receipt: hex("r5") }, reproduction: { ...(repair().reproduction as NonNullable<MemoryRecord["reproduction"]>), outcome: "fail" }, ...over });

/** A stand-in for the product authority: it admits what a test tells it to. */
export class FakeAuthority implements AuthorityPort {
  state: AuthoritySnapshot;
  constructor(records: readonly MemoryRecord[]) {
    const admissions = Object.fromEntries(records.map((r): [string, AdmissionRecord] => [r.admissionId as string, { state: "approved", subject: recordId(r), project: r.project, testedSha: r.testedSha, reviewer: "reviewer-one",
      rights: { retrieval: "granted", evaluation: "denied", "repair-guidance": "granted", training: "denied" }, expiresAt: 1_000 }]));
    this.state = { epoch: 1, killSwitchEngaged: false, reviewers: ["reviewer-one"], admissions, generation: { digest: hex("g1"), epoch: 1, expiresAt: 1_000, admissions: Object.keys(admissions) } };
  }
  snapshot(): AuthoritySnapshot { return structuredClone(this.state); }
  /** Withdraws one admission. The survivors are signed again under the new epoch, as the product requires. */
  revoke(id: string): void {
    const s = this.state, epoch = s.epoch + 1;
    this.state = { ...s, epoch, admissions: { ...s.admissions, [id]: { ...(s.admissions[id] as AdmissionRecord), state: "revoked" } },
      generation: s.generation && { ...s.generation, digest: hex(`g${epoch}`), epoch, admissions: s.generation.admissions.filter((x) => x !== id) } };
  }
}
export const ask = (over: Partial<MemoryQuery> = {}): MemoryQuery => ({ principal: "p", project: "synthetic", purpose: "repair-guidance", fingerprint: hex("failure"), blobs: { [FILE.path]: FILE.blob }, ...over });
