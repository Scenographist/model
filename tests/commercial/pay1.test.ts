// #420: the recovery policy and provider are synthetic. Product owns actual checkout and settlement.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

const checkoutSeconds = 3_600;
const providerMinimumSeconds = 1_800;

interface Identity {
  providerAccount: string;
  environment: "test";
  user: string;
  customer: string;
}
interface Request {
  priceId: string;
  success: string;
  cancel: string;
  expiresAt: number;
}
interface Attempt {
  version: 1;
  scope: Identity;
  operation: string;
  startedAt: number;
  body: Request;
  requestDigest: string;
  session: string | null;
}
type Evidence =
  | { kind: "unknown" }
  | { kind: "terminal-unpaid" | "open" | "complete"; scope: Identity; operation: string; requestDigest: string; session: string | null };

const scope: Identity = { providerAccount: "fixture-merchant", environment: "test", user: "visitor", customer: "fixture-customer" };
const requestDigest = (body: Request) => createHash("sha256").update(JSON.stringify([
  body.priceId, body.success, body.cancel, body.expiresAt,
])).digest("hex");
const sameScope = (a: Identity, b: Identity) =>
  a.providerAccount === b.providerAccount && a.environment === b.environment && a.user === b.user && a.customer === b.customer;

function attempt(operation: string, startedAt = 0): Attempt {
  const body = Object.freeze({ priceId: "studio-monthly", success: "/done", cancel: "/plans", expiresAt: startedAt + checkoutSeconds });
  return { version: 1, scope: { ...scope }, operation, startedAt, body, requestDigest: requestDigest(body), session: null };
}

type Decision = { kind: "unsupported" | "checking" | "support-needed" | "safely-retryable" | "replay-original" }
  | { kind: "complete" | "resume"; session: string };

function recovery(input: {
  configured: boolean; approvedPrice: boolean; now: number; scope: Identity; stored: Attempt; evidence: Evidence;
}): Decision {
  const { stored, evidence, now } = input;
  if (!input.configured) return { kind: "unsupported" };
  if (!sameScope(input.scope, stored.scope) || !stored.operation || !Number.isSafeInteger(now) || now < stored.startedAt
    || stored.requestDigest !== requestDigest(stored.body) || stored.body.expiresAt !== stored.startedAt + checkoutSeconds)
    return { kind: "support-needed" };
  if (evidence.kind !== "unknown") {
    if (!sameScope(evidence.scope, stored.scope) || evidence.operation !== stored.operation || evidence.requestDigest !== stored.requestDigest
      || (stored.session !== null && evidence.session !== stored.session))
      return { kind: "support-needed" };
    if (evidence.kind === "complete" && evidence.session) return { kind: "complete", session: evidence.session };
    if (evidence.kind === "terminal-unpaid" && input.approvedPrice) return { kind: "safely-retryable" };
    if (evidence.kind === "open" && evidence.session && input.approvedPrice && now < stored.body.expiresAt)
      return { kind: "resume", session: evidence.session };
    return { kind: "support-needed" };
  }
  if (stored.session || !input.approvedPrice) return { kind: "checking" };
  // The provider requires at least thirty minutes of validity for a new session.
  // Leave the exact boundary closed since a replay can arrive after this check.
  return { kind: stored.body.expiresAt - now > providerMinimumSeconds ? "replay-original" : "support-needed" };
}

/** A local deterministic double. It records acceptance before it can drop a reply. */
class ProviderDouble {
  readonly requests: { operation: string; requestDigest: string }[] = [];
  readonly sessions = new Map<string, Evidence & { kind: "open" | "complete" }>();
  readonly terminal = new Set<string>();
  down = false;
  loseNextReply = false;

  async create(stored: Attempt): Promise<string> {
    this.requests.push({ operation: stored.operation, requestDigest: stored.requestDigest });
    await Promise.resolve();
    if (this.down) throw new Error("provider unreachable");
    let previous = this.sessions.get(stored.operation);
    if (!previous) {
      previous = { kind: "open", scope: stored.scope, operation: stored.operation, requestDigest: stored.requestDigest,
        session: `session-${stored.operation}` };
      this.sessions.set(stored.operation, previous);
    }
    assert.equal(previous.requestDigest, stored.requestDigest);
    if (this.loseNextReply) {
      this.loseNextReply = false;
      throw new Error("reply lost after acceptance");
    }
    return previous.session!;
  }

  inspect(stored: Attempt): Evidence {
    // Definitive non-purchase is deliberately distinct from an absent lookup or a timeout.
    return this.sessions.get(stored.operation) ?? (this.terminal.has(stored.operation)
      ? { kind: "terminal-unpaid", scope: stored.scope, operation: stored.operation, requestDigest: stored.requestDigest, session: stored.session }
      : { kind: "unknown" });
  }
}

class DurableFixture {
  revision = 0;
  row: Attempt;
  loseNextSave = false;
  readonly allowances = new Set<string>();

  constructor(initial: Attempt) { this.row = initial; }

  save(ck: number, row: Attempt) {
    if (ck !== this.revision) return false;
    if (this.loseNextSave) {
      this.loseNextSave = false;
      return false;
    }
    this.row = row;
    this.revision++;
    return true;
  }
}

async function applyOriginal(store: DurableFixture, provider: ProviderDouble, now: number, configured = true) {
  const { row, revision } = store;
  const decision = recovery({ configured, approvedPrice: true, now, scope, stored: row, evidence: { kind: "unknown" } });
  if (decision.kind !== "replay-original") return decision;
  const session = await provider.create(row);
  return store.save(revision, { ...row, session }) || (store.row.operation === row.operation && store.row.session === session)
    ? { kind: "resume", session } : { kind: "checking" };
}

test("retry preserves the original body across a lost reply, tabs, restart and interrupted persistence", async () => {
  const stored = attempt("first");
  const durable = new DurableFixture(stored);
  const provider = new ProviderDouble();
  provider.loseNextReply = true;
  await assert.rejects(applyOriginal(durable, provider, 0), /lost after acceptance/);
  durable.loseNextSave = true;
  assert.deepEqual(await applyOriginal(durable, provider, 1_799), { kind: "checking" });
  const returned = await Promise.all([applyOriginal(durable, provider, 1_799), applyOriginal(durable, provider, 1_799)]);
  assert.deepEqual(returned, [{ kind: "resume", session: "session-first" }, { kind: "resume", session: "session-first" }]);
  assert.equal(provider.sessions.size, 1);
  assert.deepEqual(new Set(provider.requests.map(r => [r.operation, r.requestDigest].join(":"))),
    new Set([`first:${stored.requestDigest}`]));
});

test("unknown outcomes fail closed at the retry and expiry boundaries", async () => {
  const provider = new ProviderDouble();
  for (const [seconds, kind] of [[0, "replay-original"], [1_799, "replay-original"], [1_800, "support-needed"],
    [1_801, "support-needed"], [3_599, "support-needed"], [3_601, "support-needed"], [86_401, "support-needed"]] as const) {
    const row = attempt("first");
    assert.equal(recovery({ configured: true, approvedPrice: true, now: seconds, scope, stored: row, evidence: { kind: "unknown" } }).kind, kind);
  }
  const store = new DurableFixture(attempt("first"));
  assert.deepEqual(await applyOriginal(store, provider, 0, false), { kind: "unsupported" });
  assert.equal(provider.requests.length, 0);
  provider.down = true;
  await assert.rejects(applyOriginal(store, provider, 0), /provider unreachable/);
  assert.deepEqual(await applyOriginal(store, provider, 3_601), { kind: "support-needed" });
  assert.equal(provider.requests.length, 1);
});

test("stable ownership can reconcile after rotation; foreign and stale evidence cannot", async () => {
  const stored = attempt("accepted");
  const provider = new ProviderDouble();
  const input = { configured: true, approvedPrice: true, now: 1_801, scope, stored };
  await provider.create(stored);
  const evidence = provider.inspect(stored);
  assert.deepEqual(recovery({ ...input, evidence }), { kind: "resume", session: "session-accepted" });
  const active = provider.sessions.get(stored.operation)!;
  assert.deepEqual(recovery({ ...input, scope: { ...scope, providerAccount: "other-fixture" }, evidence }), { kind: "support-needed" });
  assert.deepEqual(recovery({ ...input, evidence: { ...active, scope: { ...scope, customer: "other-customer" } } }), { kind: "support-needed" });
  assert.deepEqual(recovery({ ...input, evidence: { ...active, operation: "another" } }), { kind: "support-needed" });
  assert.deepEqual(recovery({ ...input, now: 3_601, evidence }), { kind: "support-needed" });
  assert.deepEqual(recovery({ ...input, approvedPrice: false, evidence }), { kind: "support-needed" });
  provider.sessions.set(stored.operation, { ...active, kind: "complete" });
  assert.deepEqual(recovery({ ...input, now: 86_401, evidence: provider.inspect(stored) }), { kind: "complete", session: "session-accepted" });
  assert.equal(provider.requests.length, 1);
});

test("a confirmed non-purchase permits replacement; late events credit only the matched purchase", async () => {
  const provider = new ProviderDouble();
  const stored = attempt("original");
  provider.terminal.add(stored.operation);
  const box = new DurableFixture(stored);
  const input = { configured: true, approvedPrice: true, now: 3_601, scope, stored };
  assert.deepEqual(recovery({ ...input, evidence: provider.inspect(box.row) }), { kind: "safely-retryable" });
  const next = attempt("replacement", input.now);
  assert.equal(box.save(0, next), true);
  assert.equal(box.save(0, attempt("losing-tab", input.now)), false);
  await applyOriginal(box, provider, input.now);
  const available = provider.sessions.get(next.operation)!;
  const event = { ...available, kind: "complete" } as const;
  const reconcile = (proof: Evidence) => {
    const result = recovery({ ...input, stored: box.row, evidence: proof, now: 86_401 });
    if (result.kind === "complete") box.allowances.add(result.session);
  };
  reconcile({ ...event, operation: "original" });
  assert.equal(box.allowances.size, 0);
  reconcile(event);
  reconcile(event);
  assert.deepEqual([...box.allowances], ["session-replacement"]);
  assert.equal(provider.sessions.size, 1);
});
