export interface ReadinessRow {
  gate: string;
  order?: number;
  status: string;
  reason: string | null;
  owner: string;
  url: string;
  requiredProof: string;
  expectedEvidenceClass: string;
  observedEvidenceClass: string | null;
  reportedOutcome: string | null;
  run: string | null;
  reviewer: string | null;
  at: string | null;
  expiresAt: string | null;
}

export interface ReadinessReport {
  schema: 'scenographist-model.commercial-readiness/v1';
  asOf: string;
  phase: string;
  decisionOwner: string;
  profiles: {
    profile: 'manual' | 'paid' | 'assisted';
    includedAddOns: string[];
    status: 'no-go' | 'ready-for-human-decision';
    rows: ReadinessRow[];
    remediation: ReadinessRow[];
  }[];
}

export function assess(input: unknown, profile?: string): ReadinessReport;
