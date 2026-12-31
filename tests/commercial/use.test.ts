// Local counterfactual billing fixture, deliberately separate from actual scripted Model answers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readRequest, readResponse, sign, type ServiceResponse } from "../../src/service/contract.ts";
import { KEY, cases } from "../service/support.ts";
import { StatementFixture, verifiedUsage, type Exchange, type Reservation, type Tariff } from "./usage-fixture.ts";

const authority = { keyId: "k1", key: KEY };
const tariff: Tariff = { version: "fixture-january", approved: true, inputCredit: 2, outputCredit: 5 };
const asked = cases.request.text;
const q = readRequest(asked);
const source = readResponse(cases.response.text, q, asked);
const envelope = { keyId: authority.keyId, timestampMs: String(q.issuedAtMs), nonce: cases.signature.nonce };
const path = "/v1/requests";

function scenario(patch: Partial<ServiceResponse> = {}): Exchange {
  // A hypothetical measured answer for the accounting test. Never label the real transport fixture as measured.
  const body: ServiceResponse = { ...source, evidence: { ...source.evidence, kind: "model" },
    usage: { ...source.usage, inputTokens: 7, outputTokens: 3 }, ...patch };
  const answered = JSON.stringify(body);
  return { asked, answered, requestEnvelope: { ...envelope, signature: sign(KEY, "request", path, envelope, asked) },
    responseSignature: sign(KEY, "response", path, envelope, answered) };
}
const reserved: Reservation = {
  operation: "fixture-operation", attempt: "fixture-attempt", reservationId: "fixture-reservation",
  account: q.caller.accountId, project: q.caller.projectId,
  requestId: q.requestId, requestSha256: source.requestSha256, model: q.model, profile: source.evidence.profileSha256,
  context: source.evidence.contextSha256, price: tariff, ceiling: 100, permissionEpoch: 5, purpose: "customer-simulation",
};

test("a synthetic tariff settles one exact receipt, once, through restart and duplicate delivery", () => {
  const receipt = verifiedUsage(scenario(), authority);
  assert.ok(receipt);
  const a = new StatementFixture();
  const outcome = a.settle(reserved, receipt, tariff, 5);
  assert.deepEqual(outcome, { kind: "settled", line: { evidence: "synthetic-only", operation: "fixture-operation",
    inputTokens: 7, outputTokens: 3, tariff: "fixture-january", credits: 29 } });
  assert.equal(JSON.stringify(outcome).includes("prompt"), false);
  assert.equal(JSON.stringify(outcome).includes(receipt.requestSha256), false);
  const resumed = new StatementFixture(a.snapshot());
  assert.equal(resumed.settle(reserved, receipt, tariff, 5).kind, "replayed");
  assert.deepEqual(resumed.settle({ ...reserved, operation: "duplicate-id" }, receipt, tariff, 5),
    { kind: "held", reason: "conflict" });
  const changed = verifiedUsage(scenario({ usage: { ...source.usage, inputTokens: 8, outputTokens: 3 } }), authority);
  assert.ok(changed);
  assert.deepEqual(resumed.settle(reserved, changed, tariff, 5), { kind: "held", reason: "conflict" });
  assert.deepEqual(resumed.settle({ ...reserved, reservationId: "different-reservation" }, receipt, tariff, 5),
    { kind: "held", reason: "conflict" });
  assert.equal(resumed.snapshot().length, 1);
});

test("altered usage, missing evidence, changed tariff, revoked permission and foreign scope withhold a statement", () => {
  const fixture = new StatementFixture();
  const exchange = scenario();
  const edited = { ...exchange, answered: exchange.answered.replace('"inputTokens":7', '"inputTokens":9') };
  assert.notEqual(edited.answered, exchange.answered);
  assert.equal(verifiedUsage(edited, authority), null);
  const missing = { ...exchange, responseSignature: "" };
  assert.equal(verifiedUsage(missing, authority), null);
  const receipt = verifiedUsage(exchange, authority);
  assert.ok(receipt);
  assert.deepEqual(fixture.settle(reserved, null, tariff, 5), { kind: "held", reason: "missing" });
  assert.deepEqual(fixture.settle(reserved, receipt, { ...tariff, outputCredit: 4 }, 5), { kind: "held", reason: "price" });
  assert.deepEqual(fixture.settle(reserved, receipt, { ...tariff, approved: false }, 5), { kind: "held", reason: "price" });
  assert.deepEqual(fixture.settle(reserved, receipt, tariff, 6), { kind: "held", reason: "permission" });
  assert.deepEqual(fixture.settle({ ...reserved, account: "other-account" }, receipt, tariff, 5),
    { kind: "held", reason: "mismatch" });
  assert.deepEqual(fixture.settle({ ...reserved, ceiling: 28 }, receipt, tariff, 5), { kind: "held", reason: "ceiling" });
  assert.deepEqual(fixture.snapshot(), []);
});

test("fixture, unpaid shadow and partial cancellation consume no customer credits", () => {
  const statement = new StatementFixture();
  const realKindScenario = verifiedUsage(scenario(), authority);
  const fixtureKind = verifiedUsage(scenario({ evidence: { ...source.evidence, kind: "fixture" } }), authority);
  const partial = verifiedUsage(scenario({ status: "cancelled", output: null, error: { code: "CANCELLED", message: "declared test cancellation" } }), authority);
  assert.ok(fixtureKind && realKindScenario && partial);
  assert.equal(partial.measured.inputTokens, 7);
  assert.deepEqual(statement.settle({ ...reserved, purpose: "shadow" }, realKindScenario, tariff, 5), { kind: "unbilled", reason: "shadow" });
  assert.deepEqual(statement.settle(reserved, fixtureKind, tariff, 5), { kind: "unbilled", reason: "fixture" });
  assert.deepEqual(statement.settle(reserved, partial, tariff, 5), { kind: "unbilled", reason: "unfinished" });
  assert.deepEqual(statement.snapshot(), []);
});

test("queued missing evidence recovers once and preserves measured zero", (t) => {
  const operation = { ...reserved, operation: "queued-operation", reservationId: "queued-reservation" };
  const signed = scenario({ usage: { ...source.usage, inputTokens: 0, outputTokens: 0 } });
  const a = new StatementFixture();
  assert.deepEqual(a.settle(operation, null, tariff, 5), { kind: "held", reason: "missing" });
  const resumed = new StatementFixture(a.snapshot());
  const samples: number[] = [];
  for (let i = 0; i < 101; i++) {
    const started = performance.now();
    const receipt = verifiedUsage(signed, authority);
    assert.ok(receipt);
    const result = resumed.settle(operation, receipt, tariff, 5);
    samples.push(performance.now() - started);
    assert.equal(result.kind, i === 0 ? "settled" : "replayed");
    assert.ok("line" in result);
    assert.equal(result.line.credits, 0);
  }
  assert.equal(resumed.snapshot().length, 1);
  samples.sort((a, b) => a - b);
  t.diagnostic(JSON.stringify({ queued: 1, recovered: 1, duplicates: 100, discrepancies: 0, p95Ms: samples[95] }));
});
