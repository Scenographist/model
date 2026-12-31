// #422: a local receipt and settlement rehearsal. No Product state or customer ledger is written.
import { sha256 } from "../../src/core/digest.ts";
import { Refusal } from "../../src/core/refusal.ts";
import { MAX_BODY_BYTES, readRequest, readResponse, signatureMatches, type Envelope, type ServiceResponse } from "../../src/service/contract.ts";

export interface Exchange {
  readonly asked: string;
  readonly answered: string;
  readonly requestEnvelope: Envelope;
  readonly responseSignature: string;
}

export interface Usage {
  readonly account: string;
  readonly project: string | null;
  readonly requestId: string;
  readonly requestSha256: string;
  readonly replySha256: string;
  readonly model: ServiceResponse["model"];
  readonly profile: string;
  readonly context: readonly string[];
  readonly status: ServiceResponse["status"];
  readonly evidence: ServiceResponse["evidence"]["kind"];
  readonly measured: ServiceResponse["usage"];
}

const PATH = "/v1/requests";

/** Verify exactly the bytes received on the authorized service transport before reducing their shape. */
export function verifiedUsage(exchange: Exchange, authority: { keyId: string; key: Uint8Array }): Usage | null {
  const { asked, answered, requestEnvelope, responseSignature } = exchange;
  if (requestEnvelope.keyId !== authority.keyId || Buffer.byteLength(asked) > MAX_BODY_BYTES
    || Buffer.byteLength(answered) > MAX_BODY_BYTES) return null;
  try {
    if (!signatureMatches(authority.key, "request", PATH, requestEnvelope, asked)
      || !signatureMatches(authority.key, "response", PATH, { ...requestEnvelope, signature: responseSignature }, answered)) return null;
    const q = readRequest(asked);
    const r = readResponse(answered, q, asked);
    return {
      account: q.caller.accountId, project: q.caller.projectId, requestId: r.requestId,
      requestSha256: r.requestSha256, replySha256: sha256(answered), model: r.model,
      profile: r.evidence.profileSha256, context: r.evidence.contextSha256, evidence: r.evidence.kind,
      status: r.status, measured: r.usage,
    };
  } catch (error) {
    if (error instanceof Refusal) return null;
    throw error;
  }
}

export interface Tariff {
  readonly version: string;
  readonly approved: boolean;
  readonly inputCredit: number;
  readonly outputCredit: number;
}

export interface Reservation {
  readonly operation: string;
  readonly attempt: string;
  readonly reservationId: string;
  readonly account: string;
  readonly project: string | null;
  readonly requestId: string;
  readonly requestSha256: string;
  readonly model: Usage["model"];
  readonly profile: string;
  readonly context: readonly string[];
  readonly price: Tariff;
  readonly ceiling: number;
  readonly permissionEpoch: number;
  readonly purpose: "customer-simulation" | "shadow";
}

export interface Statement {
  readonly evidence: "synthetic-only";
  readonly operation: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly tariff: string;
  readonly credits: number;
}

type Outcome =
  | { kind: "settled" | "replayed"; line: Statement }
  | { kind: "held"; reason: "missing" | "mismatch" | "permission" | "price" | "conflict" | "ceiling" }
  | { kind: "unbilled"; reason: "shadow" | "fixture" | "unfinished" };

interface Committed {
  readonly attempt: string;
  readonly reservationId: string;
  readonly requestId: string;
  readonly reply: string;
  readonly line: Statement;
}

/** One in-memory fixture for atomic statement writes keyed by logical operation and request. */
export class StatementFixture {
  readonly #rows: Map<string, Committed>;
  readonly #requestIds: Map<string, string>;
  readonly #reservationIds: Map<string, string>;

  constructor(snapshot: readonly (readonly [string, Committed])[] = []) {
    const copy = structuredClone(snapshot);
    this.#rows = new Map(copy);
    this.#requestIds = new Map(copy.map(([operation, row]) => [row.requestId, operation]));
    this.#reservationIds = new Map(copy.map(([operation, row]) => [row.reservationId, operation]));
  }

  snapshot(): readonly (readonly [string, Committed])[] {
    return structuredClone([...this.#rows]);
  }

  settle(reserved: Reservation, receipt: Usage | null, tariff: Tariff, permissionEpoch: number): Outcome {
    if (!receipt) return { kind: "held", reason: "missing" };
    if (!reserved.operation || !reserved.attempt || !reserved.reservationId || reserved.account !== receipt.account || reserved.project !== receipt.project
      || reserved.requestId !== receipt.requestId || reserved.requestSha256 !== receipt.requestSha256
      || reserved.model.id !== receipt.model.id || reserved.model.revision !== receipt.model.revision
      || reserved.profile !== receipt.profile || reserved.context.length !== receipt.context.length
      || reserved.context.some((hash, i) => hash !== receipt.context[i])) return { kind: "held", reason: "mismatch" };
    if (reserved.permissionEpoch !== permissionEpoch) return { kind: "held", reason: "permission" };
    if (!tariff.approved || !reserved.price.approved || !tariff.version || reserved.price.version !== tariff.version
      || reserved.price.inputCredit !== tariff.inputCredit || reserved.price.outputCredit !== tariff.outputCredit
      || [tariff.inputCredit, tariff.outputCredit, reserved.ceiling].some(n => !Number.isSafeInteger(n) || n < 0))
      return { kind: "held", reason: "price" };
    if (reserved.purpose === "shadow") return { kind: "unbilled", reason: "shadow" };
    if (receipt.evidence === "fixture") return { kind: "unbilled", reason: "fixture" };
    if (receipt.status !== "completed") return { kind: "unbilled", reason: "unfinished" };
    const prior = this.#rows.get(reserved.operation);
    if (prior) return prior.attempt === reserved.attempt && prior.reservationId === reserved.reservationId
      && prior.requestId === receipt.requestId && prior.reply === receipt.replySha256
      ? { kind: "replayed", line: { ...prior.line } } : { kind: "held", reason: "conflict" };
    if (this.#requestIds.has(receipt.requestId) || this.#reservationIds.has(reserved.reservationId)) return { kind: "held", reason: "conflict" };
    const { inputTokens, outputTokens } = receipt.measured;
    const debit = BigInt(inputTokens) * BigInt(tariff.inputCredit) + BigInt(outputTokens) * BigInt(tariff.outputCredit);
    if (debit > BigInt(reserved.ceiling)) return { kind: "held", reason: "ceiling" };
    const line: Statement = { evidence: "synthetic-only", operation: reserved.operation, inputTokens, outputTokens,
      tariff: tariff.version, credits: Number(debit) };
    this.#rows.set(reserved.operation, { attempt: reserved.attempt, reservationId: reserved.reservationId,
      requestId: receipt.requestId, reply: receipt.replySha256, line });
    this.#requestIds.set(receipt.requestId, reserved.operation);
    this.#reservationIds.set(reserved.reservationId, reserved.operation);
    return { kind: "settled", line: { ...line } };
  }
}
