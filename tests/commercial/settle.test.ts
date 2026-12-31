// #423: local settlement histories and independent economic and visibility expectations.
import assert from "node:assert/strict";
import { test } from "node:test";

interface Lineage {
  account: string; project: string; sceneRevision: number; operation: string; attempt: string; reservation: string; tariff: string;
}
interface FileProof extends Lineage { digest: string }
type Signal = { id: string; at: number } & (
  | { kind: "grant" | "refund" | "dispute"; economicId: string; account: string; amount: number; operation?: string; confirmed: boolean }
  | { kind: "downgrade"; account: string }
  | { kind: "reserve"; scope: Lineage; amount: number }
  | { kind: "stored" | "attach"; scope: FileProof }
  | { kind: "cancel" | "dead-letter" | "revoke"; scope: Lineage }
  | { kind: "release"; scope: Lineage; observedVersion: number; evidence: "never-sent" | "terminal-unpaid" | "unknown" }
);
type WithoutIdentifiers<T> = T extends Signal ? Omit<T, "id" | "at"> : never;
type JobInput = WithoutIdentifiers<Extract<Signal, { scope: Lineage }>>;
type Result = "applied" | "duplicate" | "pending" | "refused";
interface Reservation {
  scope: Lineage; amount: number; started: number; version: number; state: "held" | "settled" | "returned";
  cancelled: boolean; readable: boolean; reason: string; stored: string | null; attached: string | null;
}
interface Entry { account: string; key: string; units: number }
interface Snapshot {
  seen: [string, string][];
  economics: [string, string][];
  downgraded: string[];
  reservations: [string, Reservation][];
  entries: Entry[];
}

const keyOf = (s: Lineage) => JSON.stringify([s.account, s.operation]);
const fingerprint = (s: Lineage) =>
  JSON.stringify([s.account, s.project, s.sceneRevision, s.operation, s.attempt, s.reservation, s.tariff]);

class LocalSettlement {
  private seen: Map<string, string>;
  private economics: Map<string, string>;
  private downgraded: Set<string>;
  private reservations: Map<string, Reservation>;
  private entries: Entry[];
  private checks: { deduplicate: boolean; attachment: boolean };

  constructor(previous: Snapshot = { seen: [], economics: [], downgraded: [], reservations: [], entries: [] },
    checks = { deduplicate: true, attachment: true }) {
    const s = structuredClone(previous);
    this.seen = new Map(s.seen);
    this.economics = new Map(s.economics);
    this.downgraded = new Set(s.downgraded);
    this.reservations = new Map(s.reservations);
    this.entries = s.entries;
    this.checks = checks;
  }

  snapshot(): Snapshot {
    return structuredClone({
      seen: [...this.seen], economics: [...this.economics], downgraded: [...this.downgraded],
      reservations: [...this.reservations], entries: this.entries,
    });
  }

  balance(account: string) { return this.entries.filter(x => x.account === account).reduce((sum, line) => sum + line.units, 0); }

  entryCount(prefix: string) { return this.entries.filter(x => x.key.startsWith(prefix)).length; }

  readable(account: string, operation: string) {
    const job = this.reservations.get(JSON.stringify([account, operation]));
    return job?.state === "settled" && job.readable ? job.attached : null;
  }

  held(now: number) {
    return [...this.reservations.values()].filter(job => job.state === "held").map(job => ({
      reference: `support-${job.scope.reservation}`, ageMs: now - job.started, reason: job.reason,
      owner: "billing-review", next: "compare provider outcome, booking and attachment",
    })).sort((a, b) => b.ageMs - a.ageMs || a.reference.localeCompare(b.reference));
  }

  accept(event: Signal): Result {
    const canonical = JSON.stringify(event);
    const prior = this.seen.get(event.id);
    if (prior) return prior === canonical ? "duplicate" : "refused";
    const result = "scope" in event ? this.job(event) : this.money(event);
    if (result !== "pending") this.seen.set(event.id, canonical);
    return result;
  }

  private money(event: Exclude<Signal, { scope: Lineage }>): Result {
    if (event.kind === "downgrade") {
      this.downgraded.add(event.account);
      return "applied";
    }
    if (!event.confirmed || !Number.isSafeInteger(event.amount) || event.amount <= 0) return "refused";
    const key = `${event.account}/${event.kind}/${event.economicId}`;
    const fact = JSON.stringify([event.amount, event.operation ?? null]);
    const prior = this.economics.get(key);
    if (this.checks.deduplicate && prior) return prior === fact ? "duplicate" : "refused";
    if (event.kind === "refund") {
      const job = this.reservations.get(JSON.stringify([event.account, event.operation]));
      if (job?.state !== "settled") return "pending";
      const issued = this.entries.filter(line => line.account === event.account && line.key.startsWith(`refund/${event.operation}/`))
        .reduce((n, line) => n + line.units, 0);
      if (issued + event.amount > job.amount) return "refused";
    }
    const units = event.kind === "dispute" ? -event.amount : event.amount;
    if (this.balance(event.account) + units < 0) return "pending";
    this.entries.push({ account: event.account, units, key: `${event.kind}/${event.operation ?? ""}/${event.economicId}` });
    this.economics.set(key, fact);
    return "applied";
  }

  private job(event: Extract<Signal, { scope: Lineage }>): Result {
    const { scope } = event;
    const job = this.reservations.get(keyOf(scope));
    if (job && fingerprint(job.scope) !== fingerprint(scope)) return "refused";
    if (event.kind === "reserve") {
      if (job) return job.amount === event.amount ? "duplicate" : "refused";
      if (this.downgraded.has(scope.account)) return "refused";
      if (!Number.isSafeInteger(event.amount) || event.amount <= 0) return "refused";
      if (this.balance(scope.account) < event.amount) return "pending";
      this.reservations.set(keyOf(scope), { scope: structuredClone(scope), amount: event.amount, started: event.at,
        version: 1, state: "held", cancelled: false, readable: false, reason: "awaiting provider",
        stored: null, attached: null });
      this.entries.push({ account: scope.account, key: `reserve/${scope.reservation}`, units: -event.amount });
      return "applied";
    }
    if (!job) return "pending";
    if (event.kind === "revoke") {
      job.cancelled = true;
      job.readable = false;
      job.reason = "permission revoked";
      job.version++;
      return "applied";
    }
    if (job.state !== "held") return "refused";
    switch (event.kind) {
      case "stored":
        if (job.cancelled || !/^[0-9a-f]{64}$/.test(event.scope.digest)) return "refused";
        if (job.stored) return job.stored === event.scope.digest ? "duplicate" : "refused";
        job.stored = event.scope.digest;
        job.reason = "awaiting verified attachment";
        break;
      case "attach":
        if (job.cancelled) return "refused";
        if (this.checks.attachment && job.stored === null) return "pending";
        if (this.checks.attachment && job.stored !== event.scope.digest) return "refused";
        job.attached = event.scope.digest;
        job.readable = true;
        job.state = "settled";
        this.entries.push({ account: scope.account, key: `commit/${scope.reservation}`, units: 0 });
        break;
      case "cancel":
        job.cancelled = true;
        job.reason = "cancelled with provider outcome unresolved";
        break;
      case "dead-letter":
        job.reason = "provider outcome unresolved";
        break;
      case "release":
        if (event.observedVersion !== job.version || event.evidence === "unknown"
          || (job.stored !== null && event.evidence === "never-sent")) return "refused";
        job.state = "returned";
        this.entries.push({ account: scope.account, key: `return/${scope.reservation}`, units: job.amount });
        break;
    }
    job.version++;
    return "applied";
  }
}

const proof = "a".repeat(64);
const alternate = "b".repeat(64);
const day7 = 7 * 24 * 60 * 60 * 1000;
const scope = (operation: string, changes: Partial<Lineage> = {}): Lineage => ({
  account: "account-a", project: "frozen-gallery", sceneRevision: 7, operation, attempt: "try-one",
  reservation: `held-${operation}`, tariff: "rules-v1", ...changes,
});
function seeded(seed: number) {
  // A fixed generator makes shuffle, costs and revocation deterministic.
  let value = seed;
  return (n: number) => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value % n;
  };
}

function history(seed: number) {
  const rand = seeded(seed);
  const a = scope("delivered"), b = scope("cancelled"), c = scope("unresolved"), d = scope("refundable");
  const delivered = 8 + rand(4), cancelled = 8 + rand(4), unresolved = 5 + rand(4), refundable = 8 + rand(4);
  const revoke = rand(2) === 0;
  let id = 0;
  const event = (s: JobInput & { at?: number }): Signal =>
    ({ id: `event-${++id}`, at: 1, ...s });
  const book = (s: Lineage, amount: number) => event({ kind: "reserve", scope: s, amount });
  const file = (kind: "stored" | "attach", s: Lineage, digest = proof) => event({ kind, scope: { ...s, digest } });
  const grant: Signal = { id: "provider-first", kind: "grant", confirmed: true, economicId: "payment-1", account: a.account,
    amount: 80, at: 0 };
  const duplicateGrant: Signal = { ...grant, id: "provider-other-notification" };
  const refund: Signal = { id: "refund-first", kind: "refund", confirmed: true, economicId: "same-refund", operation: d.operation,
    account: d.account, amount: 3, at: 1 };
  const dispute: Signal = { id: "dispute-first", kind: "dispute", confirmed: true, economicId: "same-dispute", account: a.account,
    amount: 5, at: 1 };
  const deliveredAttach = file("attach", a);
  const chains: Signal[][] = [
    [book(a, delivered), deliveredAttach, file("stored", a), deliveredAttach,
      ...(revoke ? [event({ kind: "revoke", scope: a })] : [])],
    [book(b, cancelled), event({ kind: "cancel", scope: b }),
      event({ kind: "release", scope: b, observedVersion: 2, evidence: "never-sent" }),
      file("stored", b), file("attach", b), file("attach", { ...b, attempt: "late-retry" })],
    [book(c, unresolved), event({ kind: "dead-letter", scope: c }),
      file("attach", c), file("attach", { ...c, account: "foreign" }), file("attach", { ...c, sceneRevision: 8 })],
    [book(d, refundable), refund, file("stored", d), file("attach", d, alternate), file("attach", d),
      refund, { ...refund, id: "refund-duplicate-new-id" }, { ...refund, id: "refund-failed", confirmed: false }],
    [dispute, { ...dispute, id: "dispute-repeat" }],
  ];
  const events: Signal[] = [grant, duplicateGrant, grant];
  while (chains.some(chain => chain.length)) {
    const candidates = chains.filter(chain => chain.length);
    events.push(candidates[rand(candidates.length)]!.shift()!);
  }
  // The balance oracle derives the signed economic totals by the authored outcomes,
  // independent of arrival order or how the fixture stores state.
  return { events, expected: { balance: 80 - delivered - unresolved - refundable + 3 - 5, visible: revoke ? null : proof } };
}

test("128 deterministic mixed queue histories reconcile after a restart", (t) => {
  let deliveries = 0;
  let longestHeldMs = 0;
  const started = performance.now();
  for (let seed = 0; seed < 128; seed++) {
    const { events, expected } = history(seed);
    deliveries += events.length;
    let system = new LocalSettlement();
    for (const [index, e] of events.entries()) {
      if (index === Math.floor(events.length / 2)) system = new LocalSettlement(system.snapshot());
      system.accept(e);
      assert.ok(system.balance("account-a") >= 0);
    }
    assert.equal(system.balance("account-a"), expected.balance, `seed ${seed}`);
    assert.equal(system.balance("foreign"), 0);
    assert.deepEqual([system.entryCount("grant/"), system.entryCount("reserve/"), system.entryCount("commit/"),
      system.entryCount("return/"), system.entryCount("refund/"), system.entryCount("dispute/")], [1, 4, 2, 1, 1, 1]);
    assert.deepEqual([system.readable("account-a", "delivered"), system.readable("account-a", "refundable"),
      system.readable("account-a", "cancelled"), system.readable("account-a", "unresolved"), system.readable("foreign", "delivered")],
      [expected.visible, proof, null, null, null]);
    for (const when of [day7, day7 + 2]) {
      const held = system.held(when);
      longestHeldMs = Math.max(longestHeldMs, ...held.map(x => x.ageMs));
      assert.deepEqual(held, [{ reference: "support-held-unresolved", ageMs: when - 1,
        reason: "provider outcome unresolved", owner: "billing-review", next: "compare provider outcome, booking and attachment" }]);
    }
  }
  t.diagnostic(JSON.stringify({ histories: 128, deliveries, falseAlarms: 0, discrepancies: 0,
    longestHeldMs, reconciliationMs: performance.now() - started }));
});

test("independent oracle catches loss of economic deduplication and of verified attachment", () => {
  const { events, expected } = history(4);
  for (const [checks, wrong] of [
    [{ deduplicate: false, attachment: true }, (m: LocalSettlement) => assert.notEqual(m.balance("account-a"), expected.balance)],
    [{ deduplicate: true, attachment: false }, (m: LocalSettlement) => assert.equal(m.readable("account-a", "unresolved"), proof)],
  ] as const) {
    const bad = new LocalSettlement(undefined, checks);
    for (const e of events) bad.accept(e);
    wrong(bad);
  }
});

test("two operators cannot settle the same held reservation with conflicting observations", () => {
  const s = scope("race");
  const system = new LocalSettlement();
  assert.equal(system.accept({ id: "grant", kind: "grant", account: s.account, economicId: "new", amount: 15, at: 0, confirmed: true }), "applied");
  assert.equal(system.accept({ id: "reserve", kind: "reserve", scope: s, amount: 11, at: 1 }), "applied");
  assert.equal(system.accept({ id: "unknown", kind: "release", scope: s, observedVersion: 1, evidence: "unknown", at: day7 }), "refused");
  const decision = { id: "operator-a", at: day7 + 1, kind: "release", scope: s, observedVersion: 1, evidence: "terminal-unpaid" } as const;
  assert.equal(system.accept(decision), "applied");
  assert.equal(system.accept(decision), "duplicate");
  assert.equal(system.accept({ ...decision, id: "operator-b" }), "refused");
  assert.equal(system.accept({ ...decision, id: "late-file", kind: "attach", scope: { ...s, digest: proof } }), "refused");
  assert.equal(system.balance(s.account), 15);
  assert.equal(system.entryCount("return/"), 1);
  assert.equal(system.readable(s.account, s.operation), null);
});

test("a downgrade stops new reservations and preserves access to confirmed delivery after restart", () => {
  const { events, expected } = history(5);
  const original = new LocalSettlement();
  for (const event of events) original.accept(event);
  const paid = original.readable("account-a", "refundable");
  assert.equal(paid, proof);
  const downgrade = { id: "downgrade-a", kind: "downgrade", account: "account-a", at: day7 } as const;
  assert.equal(original.accept(downgrade), "applied");
  const restored = new LocalSettlement(original.snapshot());
  assert.equal(restored.accept(downgrade), "duplicate");
  const s = scope("after-downgrade");
  assert.equal(restored.accept({ id: "new-job", kind: "reserve", scope: s, amount: 1, at: day7 }), "refused");
  assert.equal(restored.readable(s.account, "refundable"), paid);
  assert.equal(restored.balance(s.account), expected.balance);
});
