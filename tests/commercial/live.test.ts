// #432: release-specific Plans fallback. All catalogue and checkout events are injected locally.
import assert from "node:assert/strict";
import { test } from "node:test";

interface Release { frontend: string; worker: string; environment: string }
interface Offer { tier: string; priceId: string; amount: number; currency: string; interval: "month"; entitlement: string }
type Response =
  | { kind: "unavailable"; http: 503 | 429; reason: "setting_missing" | "transient" | "rate_limited"; retryAt?: number }
  | { kind: "paused"; http: 200 }
  | { kind: "catalogue"; http: 200; release: Release; revision: string; validUntil: number; offers: readonly Offer[] };
interface Preview {
  release: Release;
  freeAllowed: boolean;
  status: "loading" | "unavailable" | "paused" | "stale" | "empty" | "ready";
  generation: number;
  retriesLeft: number;
  retryAfter: number;
  validUntil: number;
  revision: string;
  offers: readonly Offer[];
  intent: { revision: string; offer: Offer } | null;
  message: string;
  focus: "status" | "retry";
}
const MAX_RETRIES = 3;
const release: Release = { frontend: "front-fixture-a", worker: "worker-fixture-a", environment: "isolated" };
const studio: Offer = { tier: "studio", priceId: "studio-reviewed", amount: 2500, currency: "eur", interval: "month", entitlement: "studio-1" };
const fresh = (offers: readonly Offer[], changes: Partial<Extract<Response, { kind: "catalogue" }>> = {}):
  Extract<Response, { kind: "catalogue" }> =>
  ({ kind: "catalogue", http: 200, release, revision: "approved-a", validUntil: 100, offers, ...changes });

const sameRelease = (a: Release, b: Release) =>
  a.frontend === b.frontend && a.worker === b.worker && a.environment === b.environment;

const sameOffer = (a: Offer, b: Offer) => a.tier === b.tier && a.priceId === b.priceId && a.amount === b.amount
  && a.currency === b.currency && a.interval === b.interval && a.entitlement === b.entitlement;

function open(expected = release, freeAllowed = true): Preview {
  return { release: expected, freeAllowed, status: "loading", generation: 1, retriesLeft: MAX_RETRIES,
    retryAfter: 0, validUntil: 0, revision: "", offers: [], intent: null, message: "Checking plan availability.", focus: "status" };
}

function apply(before: Preview, generation: number, reply: Response, now: number): Preview {
  if (generation !== before.generation || before.status !== "loading") return before;
  const cleared = { ...before, offers: [], revision: "", validUntil: 0, intent: null, retryAfter: 0 };
  if (reply.kind === "unavailable") {
    const message = reply.reason === "setting_missing" ? "Payments are unavailable for this release."
      : reply.http === 429 ? "Prices are temporarily rate limited." : "Prices could not be loaded.";
    return { ...cleared, status: "unavailable", message, focus: "retry", retryAfter: Math.max(now, reply.retryAt ?? now) };
  }
  if (reply.kind === "paused") return { ...cleared, status: "paused", message: "Paid plans are paused.", focus: "status" };
  if (!sameRelease(before.release, reply.release) || !reply.revision || reply.validUntil <= now
    || !Number.isSafeInteger(reply.validUntil) || new Set(reply.offers.map(o => o.tier)).size !== reply.offers.length
    || new Set(reply.offers.map(o => o.priceId)).size !== reply.offers.length
    || reply.offers.some(o => !o.tier || !o.priceId || !o.entitlement || o.interval !== "month"
      || !Number.isSafeInteger(o.amount) || o.amount <= 0 || !/^[a-z]{3}$/.test(o.currency)))
    return { ...cleared, status: "stale", message: "A current approved price is unavailable.", focus: "retry" };
  if (!reply.offers.length) return { ...cleared, status: "empty", message: "No paid plans are available.", focus: "status" };
  return { ...cleared, status: "ready", validUntil: reply.validUntil, revision: reply.revision,
    offers: reply.offers.map(o => ({ tier: o.tier, priceId: o.priceId, amount: o.amount, currency: o.currency,
      interval: o.interval, entitlement: o.entitlement })), message: "Prices loaded.", focus: "status" };
}

function refresh(previous: Preview, now: number): Preview {
  if (previous.status === "loading" || now < previous.retryAfter || previous.retriesLeft === 0) return previous;
  return { ...previous, generation: previous.generation + 1, retriesLeft: previous.retriesLeft - 1, status: "loading",
    message: "Checking plan availability.", offers: [], intent: null, revision: "", validUntil: 0 };
}

function select(state: Preview, tier: string, now: number): Preview {
  const offer = view(state, now).offers.find(o => o.tier === tier);
  return { ...state, intent: offer ? { offer: { ...offer }, revision: state.revision } : null };
}

function view(state: Preview, now: number) {
  const expired = state.status === "ready" && now >= state.validUntil;
  return { offers: state.status === "ready" && !expired ? state.offers : [],
    manual: state.freeAllowed, retryEnabled: (expired || state.focus === "retry") && state.status !== "loading"
      && state.retriesLeft > 0 && now >= state.retryAfter,
    focus: expired ? "status" : state.focus, message: expired ? "A current approved price is unavailable." : state.message };
}

function confirm(state: Preview, now: number, signedIn: boolean, gesture: boolean, send: (id: string) => void): Preview {
  const intent = state.intent;
  if (!signedIn || !gesture || !intent || state.revision !== intent.revision
    || !view(state, now).offers.some(offer => sameOffer(offer, intent.offer))) return state;
  send(intent.offer.priceId);
  return { ...state, intent: null };
}

test("503, 429, empty, paused and stale responses show truthful status and cannot buy", () => {
  const cases: [Response, string][] = [
    [{ kind: "unavailable", http: 503, reason: "setting_missing" }, "Payments are unavailable for this release."],
    [{ kind: "unavailable", http: 503, reason: "transient" }, "Prices could not be loaded."],
    [{ kind: "unavailable", http: 429, reason: "rate_limited" }, "Prices are temporarily rate limited."],
    [fresh([]), "No paid plans are available."],
    [{ kind: "paused", http: 200 }, "Paid plans are paused."],
    [fresh([studio], { release: { ...release, worker: "older-worker" } }), "A current approved price is unavailable."],
    [fresh([studio], { validUntil: 0 }), "A current approved price is unavailable."],
    [fresh([studio, { ...studio, priceId: "ambiguous" }]), "A current approved price is unavailable."],
  ];
  for (const [result, message] of cases) {
    for (const signedIn of [false, true]) {
      const current = apply(open(), 1, result, 0);
      assert.equal(view(current, 0).message, message);
      assert.deepEqual(view(current, 0).offers, []);
      assert.equal(view(current, 0).manual, true);
      confirm(select(current, "studio", 0), 0, signedIn, true, () => assert.fail("unavailable checkout"));
    }
  }
  assert.equal(view(apply(open(release, false), 1, fresh([]), 0), 0).manual, false);
});

test("bounded retry preserves fresh evidence and ignores stale return; a recovered price is shown once", () => {
  const limited = apply(open(), 1, { kind: "unavailable", http: 429, reason: "rate_limited", retryAt: 20 }, 8);
  assert.equal(refresh(limited, 19), limited);
  assert.equal(view(limited, 19).retryEnabled, false);
  assert.equal(view(limited, 20).retryEnabled, true);
  const retrying = refresh(limited, 20);
  assert.equal(apply(retrying, 1, fresh([studio]), 20), retrying);
  const ready = apply(retrying, 2, fresh([studio]), 21);
  assert.deepEqual(view(ready, 21).offers, [studio]);
  assert.equal(view(ready, 21).focus, "status");
  assert.deepEqual(view(ready, 100).offers, []);
  let status = limited;
  for (let retry = 0; retry < 3; retry++) {
    status = refresh(status, 20 + retry);
    status = apply(status, status.generation, { kind: "unavailable", http: 503, reason: "transient" }, 20 + retry);
  }
  assert.equal(status.retriesLeft, 0);
  assert.equal(refresh(status, 30), status);
});

test("reload and withdrawal discard earlier intent; successful confirmation is explicit", () => {
  const old = select(apply(open(), 1, fresh([studio]), 0), "studio", 1);
  const calls: string[] = [];
  const send = (id: string) => calls.push(id);
  confirm(old, 1, false, true, send);
  confirm(old, 1, true, false, send);
  assert.deepEqual(calls, []);
  const reloading = refresh(old, 2);
  assert.equal(reloading.intent, null);
  const withdrawn = apply(reloading, reloading.generation, fresh([], { revision: "approved-b" }), 3);
  confirm(withdrawn, 3, true, true, send);
  assert.deepEqual(calls, []);
  const reopened = apply(open(), 1, fresh([]), 3);
  assert.equal(select(reopened, "studio", 3).intent, null);
  const reviewed = select(apply(refresh(withdrawn, 4), 3, fresh([studio], { revision: "approved-c" }), 4), "studio", 4);
  const confirmed = confirm(reviewed, 5, true, true, send);
  confirm(confirmed, 6, true, true, send);
  assert.deepEqual(calls, ["studio-reviewed"]);
});
