// What this side needs from the policy (#5) and admission (#6) modules. They are
// declared here so that work can proceed, and implemented there: nothing in this
// file grants anything, and the defaults refuse everything.

import { Refusal } from "../core/refusal.ts";

export const PURPOSES = ["retrieval", "evaluation", "repair-guidance", "training"] as const;
export type Purpose = (typeof PURPOSES)[number];
export type Rights = Readonly<Record<Purpose, "granted" | "denied">>;
export const NO_RIGHTS: Rights = Object.freeze({ retrieval: "denied", evaluation: "denied", "repair-guidance": "denied", training: "denied" });

export const CLASSIFICATIONS = ["public", "internal", "confidential", "licensed", "safety-critical"] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

export type Operation = "read" | "parse" | "index" | "retrieve" | "decode" | "export";

export interface PolicyRequest {
  principal: string;
  project: string;
  /** Every class that applies. The strictest rule wins, so none may be dropped. */
  classification: readonly Classification[];
  purpose: Purpose | "reconciliation";
  operation: Operation;
  origin: string;
  /**
   * SHA-256 of what is asked about. A policy that keeps its own record of an asset
   * goes by this, and not by the class and origin above, which the caller wrote.
   */
  subject: string;
  now: number;
}
export interface PolicyDecision {
  allow: boolean; reason: string;
  /** Whether this same decision still holds. An approval for one use is spent by `decide`, so asking that a second time would refuse. */
  still?(): boolean;
}
export interface PolicyPort { decide(request: PolicyRequest): PolicyDecision }

export interface AdmissionQuery { subjectDigest: string; project: string; purpose: Purpose; now: number }
export interface AdmissionDecision { granted: boolean; epoch: number; reason: string }
export interface AdmissionPort {
  /** Monotonic. Any grant or withdrawal raises it. */
  epoch(): number;
  check(query: AdmissionQuery): AdmissionDecision;
}

export const denyAllPolicy: PolicyPort = { decide: () => ({ allow: false, reason: "no-policy-installed" }) };
export const denyAllAdmission: AdmissionPort = { epoch: () => 0, check: () => ({ granted: false, epoch: 0, reason: "no-admission-installed" }) };

/** A policy that throws or answers with anything but an explicit true has refused. */
export function allowed(policy: PolicyPort, request: PolicyRequest): boolean {
  try {
    return policy.decide(request).allow === true;
  } catch {
    return false;
  }
}

/** Training is refused here whatever the admission side answers. */
export function admitted(admission: AdmissionPort, query: AdmissionQuery, epoch: number): boolean {
  if (query.purpose === "training") return false;
  try {
    const decision = admission.check(query);
    return decision.granted === true && decision.epoch === epoch;
  } catch {
    return false;
  }
}

/**
 * Library codes are kebab-case, like the product's. The CLI prints them in its own
 * upper-case form. Neither the code nor `at` ever carries input content.
 */
export function requireThat(ok: unknown, code: string, at: string | null = null): asserts ok {
  if (!ok) throw new Refusal(code, at ?? code);
}
