// What a memory record must carry before it can be more than a note (#15).
//
//   failing baseline -> reviewed patch -> independent reproduction -> admission -> generation
//
// This file checks the evidence inside one record. Whether the record may be used
// today is a different question, answered by the authority on every query (reader.ts).
import { digestOf } from "../research/canonical.ts";

export const KINDS = ["repair", "negative", "test", "decision", "dependency", "limitation", "fact", "bug", "hypothesis", "document", "pull-request"] as const;
export type Kind = (typeof KINDS)[number];

/** What the evidence of a kind shows, and no more. The summary of a record is the words of its author. */
export const ESTABLISHES: Readonly<Record<Kind, string>> = Object.freeze({
  repair: "The named assertions failed before the change and pass after it. That does not prove the explanation in the summary.",
  negative: "The named assertions still fail after this change. Another change may still help.",
  test: "The named assertions pass at this commit.",
  decision: "This was decided and a reviewer approved it. It says what is wanted, not what the code does.",
  dependency: "An independent principal reproduced this finding about a dependency.",
  limitation: "An independent principal reproduced this limitation.",
  fact: "The quoted lines stand in these files. Whether they mean what the statement says was judged by a reader and a reviewer.",
  bug: "The named assertions fail at this commit. The cause is not known from this record.",
  hypothesis: "The failure remained after acting on this explanation, so it is not the whole cause.",
  document: "The document says this, and a verified fact about the code says otherwise.",
  "pull-request": "The named assertions passed at the head of this pull request, and a reviewer approved it.",
});
/** Lines that stand in a file, exactly. */
export interface Quote { readonly path: string; readonly startLine: number; readonly endLine: number; readonly text: string }
/** Something said about one topic. Two usable statements with one topic and different values contradict each other. */
export interface Statement { readonly topic: string; readonly value: string; readonly quotes: readonly Quote[] }

export interface Run {
  sha: string;
  /** Every attempt, oldest first. A mixed list is a flaky result, whatever its last entry says. */
  attempts: readonly ("pass" | "fail")[];
  assertions: readonly string[];
  receipt: string;
}
export interface Reproduction {
  by: string;
  startSha: string;
  resultSha: string;
  /** Read-only checkout without network. */
  isolated: boolean;
  outcome: "pass" | "fail";
  receipt: string;
}
export interface Review { by: string; decision: "approve" | "reject"; receipt: string }

export interface MemoryRecord {
  kind: Kind;
  project: string;
  /** Who or what wrote it. "model" can never stand on its own. */
  origin: "person" | "agent" | "model";
  producer: string;
  summary: string;
  /** Fingerprint of the failure for repairs and negatives, null for the rest. */
  fingerprint: string | null;
  component: string;
  /** Files the finding depends on, as they were. If one changes, the finding no longer applies. */
  applies: readonly { path: string; blob: string }[];
  testedSha: string;
  patch: { digest: string; author: string } | null;
  baseline: Run | null;
  fixed: Run | null;
  reproduction: Reproduction | null;
  review: Review | null;
  /** Admission that covers exactly this record, by the ID the authority knows. */
  admissionId: string | null;
  /** Tasks this was learned from. */
  sourceTasks: readonly string[];
  /** Records this one rests on. If one of them falls, so does this. */
  derivedFrom: readonly string[];
  supersedes: string | null;
  /** Commit to return to if the change has to be undone. */
  rollbackSha: string | null;
  /** For facts, rejected hypotheses and wrong documents. A decision may have one. */
  statement?: Statement;
  /** When the evidence was gathered, in milliseconds. It ages from then on. */
  observedAt?: number;
  pullRequest?: { readonly number: number; readonly headSha: string };
}
/** The admission names the record, so the record's own ID leaves the admission out. */
export const recordId = (record: MemoryRecord): string => `m_${digestOf({ ...record, admissionId: null })}`;

const SHA = /^[0-9a-f]{40}$/, HEX = /^[0-9a-f]{64}$/, TOPIC = /^[A-Za-z0-9][A-Za-z0-9./#:_-]{2,199}$/, NAME = /^[a-z][a-z0-9-]{2,63}$/;
const all = (run: Run | null, outcome: "pass" | "fail"): boolean => run !== null && run.attempts.length > 0 && run.attempts.every((a) => a === outcome);
const wellFormed = (run: Run | null): boolean => run === null || (SHA.test(run.sha) && HEX.test(run.receipt) && run.assertions.length > 0);

const NEW: ReadonlySet<Kind> = new Set(["fact", "bug", "hypothesis", "document", "pull-request"]);

/** Only spacing is ignored. Case can carry the meaning: 10 mW is not 10 MW. */
export const sameValue = (value: string): string => value.normalize("NFC").trim().replace(/\s+/g, " ");

/** Reasons a record is only a note. Empty when its evidence is complete. */
export function evidenceProblems(r: MemoryRecord): string[] {
  const out: string[] = [];
  const need = (ok: boolean, code: string) => void (ok || out.push(code));
  need(KINDS.includes(r.kind) && SHA.test(r.testedSha) && NAME.test(r.producer) && r.summary.trim() !== "" && r.component !== "" &&
    r.applies.length > 0 && r.applies.every((a) => a.path !== "" && SHA.test(a.blob)), "malformed");
  need(wellFormed(r.baseline) && wellFormed(r.fixed), "malformed-run");

  if (r.kind === "repair" || r.kind === "negative") {
    need(HEX.test(r.fingerprint ?? ""), "no-fingerprint");
    need(r.patch !== null && HEX.test(r.patch.digest) && NAME.test(r.patch.author), "no-patch");
    need(r.baseline !== null, "no-failing-baseline");
    need(r.baseline === null || all(r.baseline, "fail"), r.baseline?.attempts.includes("fail") ? "flaky-baseline" : "baseline-did-not-fail");
    need(r.fixed !== null, "no-run-after-the-change");
    const ended = r.kind === "repair" ? "pass" : "fail";
    need(r.fixed === null || all(r.fixed, ended), new Set(r.fixed?.attempts).size > 1 ? "flaky-result" : "result-contradicts-kind");
    // The same assertions, or a repair could pass by testing something else.
    need(r.baseline === null || r.fixed === null || r.baseline.assertions.every((a) => (r.fixed as Run).assertions.includes(a)), "assertion-dropped");
    need(r.baseline === null || r.fixed === null || (r.baseline.sha !== r.fixed.sha && r.fixed.sha === r.testedSha), "mixed-commits");
    if (r.reproduction) need(r.reproduction.startSha === r.baseline?.sha && r.reproduction.resultSha === r.testedSha, "reproduction-of-another-change");
    if (r.reproduction) need(r.reproduction.outcome === ended, "not-reproduced");
    need(r.kind === "negative" || SHA.test(r.rollbackSha ?? ""), "no-rollback");
  } else if (r.kind === "test") {
    need(all(r.fixed, "pass") && r.fixed?.sha === r.testedSha, "no-stable-pass");
  } else if (NEW.has(r.kind)) {
    need(Number.isSafeInteger(r.observedAt) && (r.observedAt as number) >= 0, "no-date");
    need(r.patch === null, "patch-without-a-repair");
    if (r.kind === "bug") {
      need(HEX.test(r.fingerprint ?? ""), "no-fingerprint");
      need(all(r.baseline, "fail") && r.baseline?.sha === r.testedSha, r.baseline?.attempts.includes("pass") ? "flaky-baseline" : "no-failing-baseline");
      need(r.fixed === null, "already-changed");
    } else if (r.kind === "hypothesis") {
      need(HEX.test(r.fingerprint ?? ""), "no-fingerprint");
      need(all(r.fixed, "fail") && r.fixed?.sha === r.testedSha, "not-refuted");
      // Something was changed because of the explanation, and what failed before still fails.
      need(all(r.baseline, "fail") && r.baseline?.sha !== r.testedSha && (r.baseline as Run).assertions.every((a) => r.fixed?.assertions.includes(a)), "nothing-was-tried");
    } else if (r.kind === "pull-request") {
      need(Number.isSafeInteger(r.pullRequest?.number) && (r.pullRequest?.number as number) > 0 && r.pullRequest?.headSha === r.testedSha, "no-pull-request");
      need(all(r.fixed, "pass") && r.fixed?.sha === r.testedSha, "no-stable-pass");
    } else {
      // A passing test is no reason to believe a sentence about the code. Quoted lines, a second reader and a reviewer are.
      need((r.statement?.quotes.length ?? 0) > 0, "nothing-quoted");
      need(r.kind !== "document" || r.derivedFrom.length > 0, "no-fact-against-it");
    }
    if (r.kind !== "pull-request" && r.kind !== "bug") need(r.statement !== undefined, "no-statement");
  }
  need(r.observedAt === undefined || (Number.isSafeInteger(r.observedAt) && r.observedAt >= 0), "malformed");
  if (r.statement) {
    // Green runs, a limitation or a merged pull request prove no sentence, so they may not carry one.
    need(r.kind === "fact" || r.kind === "document" || r.kind === "hypothesis" || (r.kind === "decision" && r.origin === "person"), "statement-not-allowed");
    need(TOPIC.test(r.statement.topic) && r.statement.value.trim() !== "" && r.statement.quotes.every((q) => q.text.trim() !== "" && Number.isSafeInteger(q.startLine) && Number.isSafeInteger(q.endLine) && q.startLine >= 1 && q.endLine >= q.startLine), "malformed-statement");
    // Otherwise a change to the quoted file would go unnoticed.
    need(r.statement.quotes.every((q) => r.applies.some((a) => a.path === q.path)), "quote-outside-its-files");
  }
  if (r.reproduction) {
    need(HEX.test(r.reproduction.receipt) && r.reproduction.isolated, "reproduction-not-isolated");
    need(r.kind !== "hypothesis" || r.reproduction.startSha === r.baseline?.sha, "reproduction-of-another-change");
    if (r.kind !== "repair" && r.kind !== "negative") need(r.reproduction.outcome === (r.kind === "bug" || r.kind === "hypothesis" ? "fail" : "pass") && r.reproduction.resultSha === r.testedSha, "not-reproduced");
  }
  // A decision is a judgement: it needs a reviewer, not a rerun. Everything else needs both.
  need(r.reproduction !== null || (r.kind === "decision" && r.origin !== "model"), r.origin === "model" ? "model-output-only" : "no-independent-reproduction");
  need(r.review !== null && HEX.test(r.review.receipt), "no-review");
  need(r.review === null || r.review.decision === "approve", "review-rejected");

  const makers = [r.producer, ...(r.patch ? [r.patch.author] : [])];
  const checkers = [r.reproduction?.by, r.review?.by].filter((x) => x !== undefined);
  need(checkers.every((by) => NAME.test(by) && !makers.includes(by)) && new Set(checkers).size === checkers.length, "not-independent");
  need(new Set(r.sourceTasks).size === r.sourceTasks.length, "malformed-lineage");
  return [...new Set(out)];
}
