// Turns what the product's learning loop hands out into memory records. Input is
// the result of its `LearningLoop.read` (or `GenerationStore.read`) and one snapshot
// of its admission records. The product has already verified signatures, epoch and
// expiry; the links between the parts are checked again here, because this side
// combines them. Shapes: repair/v1, admission/v1, generation/v1 at product
// 0c3769060f444938eb1e9a7a3e7d8a85b444665f.
import { digestOf } from "../research/canonical.ts";
import { requireThat, type Rights } from "../research/ports.ts";
import type { AdmissionRecord, AuthoritySnapshot } from "./reader.ts";
import { recordId, type MemoryRecord } from "./records.ts";

interface RepairV1 {
  schema: "sceno.intelligence.repair/v1"; repository: string; testedSha: string; id: string; status: "verified" | "rejected";
  failure: { fingerprint: string; beforeSha: string; assertions: string[]; evidence: string[] };
  fix: { commits: string[]; patchSha256: string };
  verification: { passed: string[]; failed: string[]; evidence: string[] };
}
interface AdmissionV1 {
  id: string; repository: string; testedSha: string; state: AdmissionRecord["state"]; rights: Rights;
  subject: { kind: string; digest: string }; producer: { principal: string }; reviewer: { principal: string } | null;
}
interface GenerationV1 { repository: string; testedSha: string; manifestDigest: string; admissions: string[]; revocationEpoch: number }

export interface ProductReading {
  installed: { generation: unknown; evidence: readonly unknown[] };
  admissions: Readonly<Record<string, unknown>>;
  epoch: number;
  killSwitchEngaged: boolean;
  activeReviewers: readonly string[];
  /** From the signed manifest: when each admission stops being usable. */
  expiresAt: Readonly<Record<string, number>>;
  /** The owner's qualification catalogue, as VerifiedMemory reads it, plus the isolated receipt it rests on. */
  proofOf(repairDigest: string): { verifier: string; author: string; sourceTasks: readonly string[]; receiptDigest: string } | null;
  /** repair/v1 names no files. The index (#9) supplies them from the patch. */
  touches(repair: { testedSha: string; fix: { commits: readonly string[] } }): { component: string; applies: MemoryRecord["applies"] } | null;
}

const isRepair = (v: unknown): v is RepairV1 => (v as RepairV1 | null)?.schema === "sceno.intelligence.repair/v1";

export function fromProduct(p: ProductReading): { records: MemoryRecord[]; snapshot: AuthoritySnapshot } {
  const g = p.installed.generation as GenerationV1;
  requireThat(g.revocationEpoch === p.epoch, "product-epoch-mismatch");
  requireThat(g.admissions.length === p.installed.evidence.length, "product-evidence-mismatch");
  const records: MemoryRecord[] = [], admissions: Record<string, AdmissionRecord> = {};
  g.admissions.forEach((id, i) => {
    const repair = p.installed.evidence[i], a = p.admissions[id] as AdmissionV1 | undefined;
    // Only repairs become engineering memory. Test events and receipts are evidence for something else.
    if (!isRepair(repair) || a?.subject.kind !== "repair") return;
    const digest = digestOf(repair), proof = p.proofOf(digest), touched = p.touches(repair);
    requireThat(a.id === id && a.subject.digest === digest && a.testedSha === repair.testedSha && a.repository === repair.repository && a.reviewer, "product-admission-mismatch");
    // Without a proof or a file list the record cannot be shown to be independent or current. It is left out, not guessed.
    if (!proof || !touched) return;
    const verified = repair.status === "verified", one = (value: unknown) => digestOf(value);
    const record: MemoryRecord = {
      kind: verified ? "repair" : "negative", project: repair.repository, origin: "agent", producer: a.producer.principal,
      summary: `Product repair ${repair.id}`, fingerprint: digestOf(repair.failure.fingerprint), component: touched.component, applies: touched.applies, testedSha: repair.testedSha,
      patch: { digest: repair.fix.patchSha256, author: proof.author },
      baseline: { sha: repair.failure.beforeSha, attempts: ["fail"], assertions: repair.failure.assertions, receipt: one(repair.failure.evidence) },
      // A verified repair that still lists a failed assertion reads as mixed, and is refused as such.
      fixed: { sha: repair.testedSha, attempts: verified ? (repair.verification.failed.length ? ["pass", "fail"] : ["pass"]) : ["fail"],
        assertions: [...repair.verification.passed, ...repair.verification.failed], receipt: one(repair.verification.evidence) },
      reproduction: { by: proof.verifier, startSha: repair.failure.beforeSha, resultSha: repair.testedSha, isolated: true, outcome: verified ? "pass" : "fail", receipt: proof.receiptDigest },
      review: { by: a.reviewer.principal, decision: "approve", receipt: one(a) }, admissionId: id,
      sourceTasks: proof.sourceTasks, derivedFrom: [], supersedes: null, rollbackSha: repair.failure.beforeSha,
    };
    records.push(record);
    admissions[id] = { state: a.state, subject: recordId(record), project: a.repository, testedSha: a.testedSha, reviewer: a.reviewer.principal, rights: a.rights, expiresAt: p.expiresAt[id] ?? 0 };
  });
  const expiries = g.admissions.map((id) => p.expiresAt[id] ?? 0);
  return { records, snapshot: { epoch: p.epoch, killSwitchEngaged: p.killSwitchEngaged, reviewers: p.activeReviewers, admissions,
    generation: { digest: digestOf(g), epoch: g.revocationEpoch, expiresAt: Math.min(...expiries), admissions: g.admissions } } };
}
/** Failure fingerprints arrive as f_<32 hex>; memory keys them by digest. */
export const productFingerprint = (fingerprint: string): string => digestOf(fingerprint);
