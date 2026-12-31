// #430: synthetic profile and ledger evidence. Amounts are integer micro-USD.
import assert from "node:assert/strict";
import { test } from "node:test";

const version = "outcome-fixture/v1";
const rates = {
  workMs: 2n, modelLoadMs: 2n, inputTokens: 1n, queueMs: 1n, d1Writes: 3n,
  r2ByteHours: 1n, support: 5n, paymentFee: 1n, idleMs: 2n,
};
type Meter = keyof typeof rates;
type Meters = Partial<Record<Meter, number>>;
type RateTable = Partial<typeof rates>;
type End = "verified-artifact" | "accepted-scene" | "failed" | "partial" | "abandoned" | "rejected" | "denied";
interface Attempt {
  id: string;
  outcome: End;
  meters: Meters;
  ms: number;
}
interface Operation {
  id: string;
  account: string;
  bound: bigint;
  authorized: bigint;
  receipt: { gross: bigint; refund: bigint; discount: bigint; tax: bigint; version: string } | null;
  attempts: Attempt[];
  unresolved?: boolean;
}
interface Window {
  capacityMs: number;
  warmIdleMs: number;
  platformCap: bigint;
  accountCap: bigint;
  approved: boolean;
  rates: RateTable;
  operations: Operation[];
}

const usable = (a: Attempt) => a.outcome === "verified-artifact" || a.outcome === "accepted-scene";
const sum = (values: bigint[]) => values.reduce((total, n) => total + n, 0n);
const nearest = <T extends number | bigint>(samples: T[], percentile: number) => {
  const ordered = [...samples].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  return ordered[Math.ceil(ordered.length * percentile) - 1] ?? null;
};
const ceil = (numerator: bigint, denominator: bigint) => (numerator + denominator - 1n) / denominator;

function meterCost(meters: Meters, table: RateTable) {
  let known = 0n;
  const missing: Meter[] = [];
  for (const [key, count] of Object.entries(meters) as [Meter, number][]) {
    assert(Number.isSafeInteger(count) && count >= 0);
    if (!count) continue;
    const rate = table[key];
    if (rate === undefined) missing.push(key);
    else known += BigInt(count) * rate;
  }
  return { known, missing };
}

function evaluate(window: Window) {
  const { operations, approved, rates: rateTable } = window;
  const attempts = new Set<string>();
  const bookings = new Set<string>();
  const accountBookings = new Map<string, bigint>();
  const ledger: { operation: string; authorized: bigint; held: bigint; settled: bigint }[] = [];
  const blocked: { operation: string; reason: string }[] = [];
  const successes: { cost: bigint; latency: number }[] = [];
  const missing = new Set<Meter>();
  let incremental = 0n;
  let booked = 0n;
  let busyMs = 0;
  let dispatched = 0;

  for (const operation of operations) {
    assert(!bookings.has(operation.id), "duplicate operation");
    bookings.add(operation.id);
    const accountBooked = accountBookings.get(operation.account) ?? 0n;
    let reason: string | null = null;
    if (!approved) reason = "unapproved-ceilings";
    else if (operation.bound > operation.authorized) reason = "authorization";
    else if (accountBooked + operation.bound > window.accountCap) reason = "account";
    else if (booked + operation.bound > window.platformCap) reason = "platform";
    if (reason) {
      blocked.push({ operation: operation.id, reason });
      continue;
    }
    dispatched++;
    const received = operation.attempts.filter(usable);
    assert(received.length <= 1, "duplicate independently accepted outcome");
    const accepted = received.length === 1;
    const receipt = operation.receipt;
    if (receipt) assert(accepted && !operation.unresolved && receipt.version === version);
    let known = 0n;
    let latency = 0;
    for (const attempt of operation.attempts) {
      assert(!attempts.has(attempt.id), "duplicate work attribution");
      attempts.add(attempt.id);
      const cost = meterCost(attempt.meters, rateTable);
      known += cost.known;
      for (const item of cost.missing) missing.add(item);
      busyMs += (attempt.meters.workMs ?? 0) + (attempt.meters.modelLoadMs ?? 0);
      latency += attempt.ms + (attempt.meters.queueMs ?? 0);
    }
    assert(known <= operation.bound, "attempt plan exceeded its authorized bound");
    incremental += known;
    if (accepted) successes.push({ cost: known, latency });

    // Keep an unresolved bound encumbered while later submissions are admitted.
    const committed = operation.unresolved ? operation.bound : known;
    accountBookings.set(operation.account, accountBooked + committed);
    booked += committed;
    const settled = receipt ? receipt.gross - receipt.refund - receipt.discount - receipt.tax : 0n;
    assert(settled >= 0n && settled <= operation.authorized);
    ledger.push({
      operation: operation.id,
      authorized: operation.authorized,
      held: operation.unresolved ? operation.bound : 0n,
      settled,
    });
  }

  const idle = meterCost({ idleMs: window.warmIdleMs }, rateTable);
  for (const item of idle.missing) missing.add(item);
  assert(busyMs + window.warmIdleMs <= window.capacityMs);
  const knownTotal = incremental + idle.known;
  const accepted = successes.length;
  const denominator = BigInt(accepted);
  const unallocated = knownTotal - sum(successes.map(s => s.cost));
  // Distribute every unit exactly once, including work attached to unsuccessful operations.
  const costs = successes.map((s, i) =>
    s.cost + unallocated / denominator + (BigInt(i) < unallocated % denominator ? 1n : 0n));
  const settled = sum(ledger.map(line => line.settled));
  const complete = accepted > 0 && !missing.size;
  const breakEven = complete ? ceil(knownTotal, denominator) : null;
  return {
    version, dispatched, accepted, attempts: attempts.size, blocked,
    completion: { accepted, demanded: operations.length },
    utilization: { busyMs, capacityMs: window.capacityMs },
    missing: [...missing].sort(), incremental, idle: idle.known, knownTotal,
    strandedHolds: ledger.filter(line => line.held > 0n).length,
    held: sum(ledger.map(line => line.held)),
    authorized: sum(ledger.map(line => line.authorized)), settled, ledger, costs,
    p50: { cost: complete ? nearest(costs, 0.5) : null, latencyMs: nearest(successes.map(s => s.latency), 0.5) },
    p95: { cost: complete ? nearest(costs, 0.95) : null, latencyMs: nearest(successes.map(s => s.latency), 0.95) },
    perOutcome: complete ? { numerator: knownTotal, denominator } : null,
    breakEven,
    breakEvenWithIdleDoubled: complete ? ceil(knownTotal + idle.known, denominator) : null,
    recommendation: !approved || !complete || settled < knownTotal ? "blocked" : "fixture-review-only",
  };
}

function scenario(operations: Operation[], overrides: Partial<Window> = {}): Window {
  return {
    operations, approved: true, capacityMs: 25_000, warmIdleMs: 4, rates,
    platformCap: 30_000n, accountCap: 10_000n, ...overrides,
  };
}

const sample: [Operation, Operation] = [
  { id: "artifact", account: "studio", bound: 100n, authorized: 100n,
    receipt: { gross: 28n, refund: 2n, discount: 1n, tax: 3n, version },
    attempts: [
      { id: "retry", outcome: "failed", meters: { workMs: 3, queueMs: 2 }, ms: 3 },
      { id: "release", outcome: "verified-artifact", meters: { workMs: 4, d1Writes: 1, paymentFee: 1 }, ms: 5 },
    ] },
  { id: "late", account: "studio", bound: 30n, authorized: 50n, unresolved: true, receipt: null,
    attempts: [{ id: "late-attempt", outcome: "partial", meters: { workMs: 2 }, ms: 2 }] },
];

test("small independent arithmetic preserves the exact ledger, idle allocation and retry sensitivity", () => {
  const withRetry = evaluate(scenario(sample));
  const withoutRetry = evaluate(scenario([{ ...sample[0], attempts: sample[0].attempts.slice(1) }, sample[1]]));
  assert.deepEqual(withRetry.ledger, [
    { operation: "artifact", authorized: 100n, held: 0n, settled: 22n },
    { operation: "late", authorized: 50n, held: 30n, settled: 0n },
  ]);
  assert.equal(withRetry.incremental, 24n); // (6 + 2) + (8 + 3 + 1) + 4
  assert.equal(withRetry.idle, 8n);
  assert.equal(withRetry.breakEven, 32n);
  assert.equal(withRetry.breakEvenWithIdleDoubled, 40n);
  assert.equal(withRetry.settled, withoutRetry.settled);
  assert.equal(withRetry.knownTotal - withoutRetry.knownTotal, 8n);
  assert.deepEqual(withRetry.p50, { cost: 32n, latencyMs: 10 });
  assert.equal(withRetry.recommendation, "blocked");
});

test("unknown rates, missing approval and zero usable outcomes block economics", () => {
  const { paymentFee: _missingFee, ...incompleteRates } = rates;
  const missing = evaluate(scenario(sample, { rates: incompleteRates }));
  assert.deepEqual(missing.missing, ["paymentFee"]);
  assert.equal(missing.perOutcome, null);
  assert.equal(missing.p95.cost, null);
  assert.equal(missing.recommendation, "blocked");
  const noApproval = evaluate(scenario(sample, { approved: false }));
  assert.equal(noApproval.dispatched, 0);
  assert.equal(noApproval.blocked.length, 2);
  assert.equal(noApproval.recommendation, "blocked");
  const noOutput = evaluate(scenario(sample.slice(1)));
  assert.equal(noOutput.perOutcome, null);
  assert.equal(noOutput.knownTotal, 12n);
  assert.equal(noOutput.breakEven, null);
});

test("budget brakes use unresolved holds and roll back the added workload deterministically", () => {
  const additional = { ...sample[0], id: "next", bound: 80n, attempts: [], receipt: null };
  const ops = [...sample, additional, { ...additional, id: "other", account: "guest" },
    { ...additional, id: "customer", account: "guest-two", authorized: 79n }];
  const policy = { accountCap: 100n, platformCap: 110n };
  const result = evaluate(scenario(ops, policy));
  assert.deepEqual(result.blocked, [
    { operation: "next", reason: "account" },
    { operation: "other", reason: "platform" },
    { operation: "customer", reason: "authorization" },
  ]);
  assert.equal(result.held, 30n);
  assert.deepEqual(result.ledger, evaluate(scenario(sample, policy)).ledger);
  assert.throws(() => evaluate(scenario([...sample, { ...sample[0], id: "copied" }])), /duplicate work attribution/);
  assert.deepEqual(evaluate(scenario(sample, policy)), evaluate(scenario(sample, policy)));
});

test("27 synthetic cohorts reconcile attributable outcomes across project sizes, profiles and loads", (t) => {
  const profiles = ["manual", "assisted", "rendering"] as const;
  const sizes = [["small", 1], ["medium", 3], ["large", 7]] as const;
  const loads = [["low", 1], ["normal", 2], ["burst", 4]] as const;
  const ends = ["failed", "partial", "abandoned", "rejected", "denied"] as const;
  const evidence = [];
  for (const [size, scale] of sizes) for (const profile of profiles) for (const [load, multiplier] of loads) {
    const operations: Operation[] = Array.from({ length: 5 * multiplier }, (_, i) => {
      const id = `${size}/${profile}/${load}/${i}`;
      const accepted = i % 3 === 0;
      const meters: Meters = { d1Writes: scale, queueMs: multiplier, r2ByteHours: scale * multiplier };
      if (profile !== "manual") meters.inputTokens = scale * 5;
      if (profile === "rendering") Object.assign(meters, { modelLoadMs: 5, workMs: scale * 5, support: 1 });
      const released: Attempt = {
        id: `${id}/usable`, outcome: profile === "rendering" ? "verified-artifact" : "accepted-scene",
        meters: { ...meters, paymentFee: 4 }, ms: 10 * scale,
      };
      return {
        id, account: i % 2 ? "gallery" : "studio", bound: 360n, authorized: 400n,
        unresolved: i % 6 === 1,
        receipt: accepted ? { gross: 135n, refund: 5n, discount: 0n, tax: 10n, version } : null,
        attempts: [
          { id: `${id}/first`, outcome: ends[i % ends.length]!, meters, ms: 10 * scale },
          ...(accepted ? [released] : []),
        ],
      };
    });
    const result = evaluate(scenario(operations, { warmIdleMs: 25, platformCap: 1_500n, accountCap: 1_050n }));
    assert.equal(result.settled, BigInt(result.accepted) * 120n);
    assert.equal(sum(result.costs), result.knownTotal);
    assert.equal(result.accepted, result.ledger.filter(line => line.settled > 0n).length);
    assert.equal(result.dispatched + result.blocked.length, operations.length);
    assert(result.p50.cost !== null && result.p95.cost !== null && result.p50.cost <= result.p95.cost);
    assert(result.breakEvenWithIdleDoubled! > result.breakEven!);
    evidence.push({
      size, profile, load, p50: result.p50, p95: result.p95, completion: result.completion,
      utilization: result.utilization, blocked: result.blocked.length, strandedHolds: result.strandedHolds,
      held: result.held, authorized: result.authorized, incremental: result.incremental, idle: result.idle,
      settled: result.settled, breakEven: result.breakEven, doubleIdleBreakEven: result.breakEvenWithIdleDoubled,
    });
  }
  assert.equal(evidence.length, 27);
  assert(evidence.some(row => row.blocked > 0));
  assert(evidence.some(row => row.strandedHolds > 1));
  assert(evidence.some(row => row.profile === "rendering" && row.utilization.busyMs > 0));
  t.diagnostic(JSON.stringify(evidence, (_, value: unknown) => typeof value === "bigint" ? value.toString() : value));
});
