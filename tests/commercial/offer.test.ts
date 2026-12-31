// #428: engineering consistency fixture. Product remains the source of plans, readiness and approvals.
import assert from "node:assert/strict";
import { test } from "node:test";

type Feature = "manual" | "checkout" | "model" | "feedback" | "export" | "region";
type Role = "disabled" | "manual-only" | "trial" | "active" | "lapsed" | "paused" | "missing-config";
type RegionLayer = "files" | "metadata" | "logs" | "inference" | "backups";
type Surface = "sign-up" | "plans" | "model picker" | "confirmation" | "API refusal" | "support" | "export";
type EvidenceRef = { revision: string; locale: string; purpose: string };
type Price = { id: string; currency: string; amount: number; interval: "month"; entitlement: string };
type Claim =
  | { kind: "checkout"; price: Price; allowance: number; expiry: string; renewal: string; processor: string }
  | { kind: "checkout-availability"; available: boolean }
  | { kind: "model"; id: string }
  | { kind: "feedback"; allow: boolean; policy: EvidenceRef }
  | { kind: "export"; condition: string }
  | { kind: "region"; layer: RegionLayer; region: string }
  | { kind: "manual"; available: boolean };
interface Page {
  surface: Surface;
  visibility: "public" | "private";
  claims: readonly Claim[];
  paidSteps: readonly string[];
  accountFields: readonly string[];
}
interface Authority {
  schema: "offer-evidence/1";
  role: Role;
  environment: string;
  manual: boolean;
  checkout: (Extract<Claim, { kind: "checkout" }> & { ready: boolean }) | null;
  models: readonly string[];
  adapterReady: boolean;
  outputConditions: readonly string[];
  policy: EvidenceRef;
  feedbackConsent: (EvidenceRef & { optIn: boolean; expiresAt: number }) | null;
  region: Partial<Record<RegionLayer, { region: string; environment: string }>>;
}

const samePolicy = (a: EvidenceRef, b: EvidenceRef) =>
  a.revision === b.revision && a.locale === b.locale && a.purpose === b.purpose;
const samePrice = (a: Price, b: Price) => a.id === b.id && a.currency === b.currency && a.amount === b.amount
  && a.interval === b.interval && a.entitlement === b.entitlement;

function inspect(pages: readonly Page[], available: Authority, now: number) {
  const findings: { surface: Surface; feature: Feature; reason: string }[] = [];
  const cleared = { manual: available.manual, checkout: available.checkout?.ready === true && available.role !== "missing-config"
    && available.role !== "paused" && available.role !== "disabled",
  model: available.adapterReady && available.models.length > 0, feedback: false,
  export: available.outputConditions.length > 0, region: true };
  const consent = available.feedbackConsent;
  cleared.feedback = !!consent?.optIn && consent.expiresAt > now && samePolicy(consent, available.policy);
  for (const page of pages) {
    const report = (feature: Feature, reason: string) => findings.push({ surface: page.surface, feature, reason });
    if (page.visibility === "public" && page.accountFields.length) report("checkout", "public account content");
    if (page.paidSteps.some(step => !["review", "confirm", "cancel"].includes(step))
      || (page.paidSteps.includes("confirm") && (!page.paidSteps.includes("review") || !page.paidSteps.includes("cancel"))))
      report("checkout", "paid action lacks explicit review or cancellation");
    for (const claim of page.claims) {
      switch (claim.kind) {
        case "manual":
          if (claim.available !== available.manual) report("manual", "manual entitlement mismatch");
          break;
        case "checkout": {
          const sold = available.checkout;
          if (!cleared.checkout || !sold || !samePrice(claim.price, sold.price) || claim.allowance !== sold.allowance
            || claim.expiry !== sold.expiry || claim.renewal !== sold.renewal || claim.processor !== sold.processor)
            report("checkout", "monthly amount, entitlement or terms lack current offer approval");
          break;
        }
        case "checkout-availability":
          if (claim.available !== cleared.checkout) report("checkout", "display disagrees with checkout capability");
          break;
        case "model":
          if (!cleared.model || !available.models.includes(claim.id)) report("model", "model is unapproved or not ready");
          break;
        case "feedback":
          if (!samePolicy(claim.policy, available.policy) || claim.allow !== cleared.feedback)
            report("feedback", "policy version, purpose, locale or consent conflicts");
          break;
        case "export":
          if (!available.outputConditions.includes(claim.condition)) report("export", "output condition is unapproved");
          break;
        case "region": {
          const observed = available.region[claim.layer];
          if (!observed || observed.environment !== available.environment || observed.region !== claim.region)
            report("region", `${claim.layer} regional claim is unverified`);
          break;
        }
      }
    }
  }
  for (const finding of findings) cleared[finding.feature] = false;
  return { findings, cleared };
}

const monthly = { kind: "checkout", price: { id: "studio-month", currency: "eur", amount: 2500, interval: "month",
  entitlement: "studio-v1" }, allowance: 20, expiry: "at-cycle-end", renewal: "monthly-authorized", processor: "fixture-processor" } as const;
const policy: EvidenceRef = { revision: "approved-doc-a", locale: "en", purpose: "evaluation-feedback" };
const allowed: Authority = {
  schema: "offer-evidence/1", role: "active", environment: "controlled-fixture", manual: true, checkout: { ...monthly, ready: true },
  models: ["brief-assistant"], adapterReady: true, outputConditions: ["synthetic-preview-only"], policy,
  feedbackConsent: { ...policy, optIn: true, expiresAt: 50 },
  region: { files: { region: "eu", environment: "controlled-fixture" }, logs: { region: "eu", environment: "controlled-fixture" } },
};
function page(surface: Surface, claims: readonly Claim[], more: Partial<Page> = {}): Page {
  return { surface, claims, visibility: "public", paidSteps: [], accountFields: [], ...more };
}
const pages: Page[] = [
  page("sign-up", [{ kind: "manual", available: true }, { kind: "feedback", allow: true, policy }]),
  page("plans", [monthly]),
  page("model picker", [{ kind: "model", id: "brief-assistant" }], { visibility: "private" }),
  page("confirmation", [monthly], { visibility: "private", paidSteps: ["review", "confirm", "cancel"] }),
  page("API refusal", [{ kind: "checkout-availability", available: true }], { visibility: "private" }),
  page("support", [{ kind: "region", layer: "files", region: "eu" }, { kind: "region", layer: "logs", region: "eu" }]),
  page("export", [{ kind: "export", condition: "synthetic-preview-only" }], { visibility: "private" }),
];

test("approved values, gated statuses and manual entitlements stay distinct", () => {
  assert.deepEqual(inspect(pages, allowed, 10).findings, []);
  for (const role of ["disabled", "manual-only", "trial", "active", "lapsed", "paused", "missing-config"] as const) {
    const checkout = role === "trial" || role === "active" ? allowed.checkout : null;
    const updated = { ...allowed, role, manual: role !== "disabled", checkout };
    const manual = page("sign-up", [{ kind: "manual", available: role !== "disabled" }]);
    const api = page("API refusal", [{ kind: "checkout-availability", available: checkout !== null }]);
    assert.deepEqual(inspect([manual, api], updated, 10).findings, []);
    assert.equal(inspect([manual, api], updated, 10).cleared.manual, role !== "disabled");
  }
});

test("injected contradictions each suppress only the relevant feature", () => {
  const removed: [Feature, Authority, number][] = [
    ["model", { ...allowed, models: [] }, 10],
    ["model", { ...allowed, adapterReady: false }, 10],
    ["checkout", { ...allowed, checkout: { ...monthly, price: { ...monthly.price, amount: 2750 }, ready: true } }, 10],
    ["feedback", { ...allowed, policy: { ...policy, revision: "approved-doc-b" } }, 10],
    ["feedback", allowed, 50],
    ["export", { ...allowed, outputConditions: [] }, 10],
    ["region", { ...allowed, region: { files: allowed.region.files! } }, 10],
  ];
  for (const [feature, current, now] of removed) {
    const out = inspect(pages, current, now);
    assert.deepEqual(new Set(out.findings.map(f => f.feature)), new Set([feature]));
    assert.equal(out.cleared[feature], false);
    assert.equal(out.cleared.manual, true);
  }
  assert.equal(inspect(pages, allowed, 10).findings.length, 0);
});

test("privacy updates invalidate the old tab, including feedback eligibility", () => {
  const latest = { ...policy, revision: "approved-doc-b" };
  const rolled = { ...allowed, policy: latest };
  const old = page("sign-up", [{ kind: "feedback", allow: true, policy }]);
  assert.equal(inspect([old], rolled, 10).cleared.feedback, false);
  const optedOut = page("sign-up", [{ kind: "feedback", allow: false, policy: latest }]);
  assert.deepEqual(inspect([optedOut], rolled, 10).findings, []);
  const corrected = { ...rolled, feedbackConsent: { ...latest, optIn: true, expiresAt: 100 } };
  const current = page("sign-up", [{ kind: "feedback", allow: true, policy: latest }]);
  assert.equal(inspect([current], corrected, 10).cleared.feedback, true);
  assert.equal(inspect([old], corrected, 10).cleared.feedback, false);
});

test("public claims and paid steps may expose only the approved view", () => {
  const exposed = page("plans", [monthly], { accountFields: ["private-account-fixture"], paidSteps: ["confirm", "charge-in-background"] });
  const result = inspect([exposed], allowed, 10);
  assert.deepEqual(result.findings.map(f => f.reason), [
    "public account content", "paid action lacks explicit review or cancellation",
  ]);
  assert.equal(result.cleared.checkout, false);
  const separateBackups = page("support", [{ kind: "region", layer: "backups", region: "eu" }]);
  assert.equal(inspect([separateBackups], allowed, 10).cleared.region, false);
});
