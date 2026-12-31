// #421: isolated catalogue and frozen-offer acceptance fixture. No provider or checkout request leaves the test.
import assert from "node:assert/strict";
import { test } from "node:test";

interface RawPrice {
  id: string;
  active: boolean;
  expires: number | null;
  lookup_key: string;
  currency: string;
  unit_amount: number;
  product: { active: boolean; metadata: Record<string, string> };
  recurring: { interval: string; interval_count?: number; usage_type?: string };
}
interface Page { rows: readonly RawPrice[]; more: boolean }
interface Catalogue { revision: string; prices: readonly RawPrice[]; expiresAt: number }
interface Plan { tier: string; open: boolean; entitlement: string }
interface Offer {
  catalogue: string;
  expiresAt: number;
  tier: string;
  priceId: string;
  amount: number;
  currency: string;
  interval: "month";
  entitlement: string;
}

const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const studio: Plan = { tier: "studio", open: true, entitlement: "studio-monthly-v1" };

async function inventory(
  read: (cursor: string | null, limit: number) => Promise<Page>,
  revision: string,
  expiresAt: number,
): Promise<Catalogue | null> {
  const prices: RawPrice[] = [];
  const ids = new Set<string>();
  let cursor: string | null = null;
  try {
    for (let turn = 0; turn < MAX_PAGES; turn++) {
      const page = await read(cursor, PAGE_SIZE);
      if (page.rows.length > PAGE_SIZE) return null;
      for (const price of page.rows) {
        if (!price.id || ids.has(price.id)) return null;
        ids.add(price.id);
        prices.push(price);
      }
      if (!page.more) return { revision, prices, expiresAt };
      const last = page.rows.at(-1)?.id;
      if (!last || last === cursor) return null;
      cursor = last;
    }
  } catch {
    return null;
  }
  return null;
}

function monthlyOffer(catalogue: Catalogue | null, plan: Plan, now: number): Offer | null {
  if (!catalogue || !plan.open || now >= catalogue.expiresAt) return null;
  const eligible = catalogue.prices.filter(p =>
    p.active && p.product.active && p.product.metadata["tier"] === plan.tier && p.lookup_key === plan.tier
    && (p.expires === null || p.expires > now) && Number.isSafeInteger(p.unit_amount) && p.unit_amount > 0
    && /^[a-z]{3}$/i.test(p.currency) && p.recurring.interval === "month"
    && (p.recurring.interval_count ?? 1) === 1
    && (p.recurring.usage_type === undefined || p.recurring.usage_type === "licensed"));
  const price = eligible.length === 1 ? eligible[0] : null;
  if (!price) return null;
  return { catalogue: catalogue.revision, expiresAt: Math.min(catalogue.expiresAt, price.expires ?? Infinity),
    tier: plan.tier, priceId: price.id, amount: price.unit_amount, currency: price.currency.toLowerCase(), interval: "month",
    entitlement: plan.entitlement };
}

function accept(shown: Offer | null, fresh: Catalogue | null, plan: Plan, now: number, send: (id: string) => void): boolean {
  const current = monthlyOffer(fresh, plan, now);
  if (!shown || !current || shown.catalogue !== current.catalogue || shown.expiresAt !== current.expiresAt
    || shown.priceId !== current.priceId || shown.amount !== current.amount || shown.currency !== current.currency
    || shown.entitlement !== current.entitlement || shown.tier !== current.tier || shown.interval !== current.interval) return false;
  send(shown.priceId);
  return true;
}

const raw = (changes: Partial<RawPrice> = {}): RawPrice => ({
  id: "approved-monthly", active: true, expires: null, lookup_key: "studio", currency: "eur", unit_amount: 2500,
  product: { active: true, metadata: { tier: "studio", privateNote: "provider fixture, not public" } },
  recurring: { interval: "month", interval_count: 1, usage_type: "licensed" }, ...changes,
});
const snapshot = (prices: readonly RawPrice[], revision = "version-1"): Catalogue => ({ revision, prices, expiresAt: 300 });

function permutations<T>(values: readonly T[]): T[][] {
  if (values.length === 0) return [[]];
  return values.flatMap((item, index) =>
    permutations(values.filter((_, n) => n !== index)).map(rest => [item, ...rest]));
}

test("all orderings of the entire eligible set give one exact shared offer", () => {
  const eligible = raw();
  const legacy = raw({ id: "legacy", lookup_key: "legacy" });
  const inactive = raw({ id: "inactive", product: { active: false, metadata: { tier: "studio" } } });
  const expired = raw({ id: "expired", expires: 3 });
  const wrongCadence = raw({ id: "annual", recurring: { ...eligible.recurring, interval: "year" } });
  const all = permutations([eligible, legacy, inactive, expired, wrongCadence]);
  assert.equal(all.length, 120);
  for (const prices of all) {
    const catalogue = snapshot(prices);
    const offer = monthlyOffer(catalogue, studio, 10);
    assert.deepEqual(offer, { tier: "studio", priceId: "approved-monthly", interval: "month", amount: 2500,
      currency: "eur", entitlement: studio.entitlement, catalogue: "version-1", expiresAt: 300 });
    const calls: string[] = [];
    assert.equal(accept(offer, snapshot([...prices].reverse()), studio, 11, id => calls.push(id)), true);
    assert.deepEqual(calls, ["approved-monthly"]);
    assert.ok(!JSON.stringify(offer).includes("privateNote"));
  }
});

test("zero, 20, 21, 100 and 101 rows require complete paginated results", async () => {
  for (const total of [0, 20, 21, 100, 101]) {
    const rows = Array.from({ length: total }, (_, i) =>
      i === total - 1 ? raw({ id: String(i) }) : raw({ id: String(i), lookup_key: "legacy" }));
    for (const pageSize of [20, 100]) {
      const requests: (string | null)[] = [];
      const catalogue = await inventory(async (cursor, limit) => {
        assert.equal(limit, 100);
        requests.push(cursor);
        const first = cursor === null ? 0 : Number(cursor) + 1;
        const end = Math.min(first + pageSize, total);
        return { rows: rows.slice(first, end), more: end < total };
      }, "complete", 100);
      assert.equal(catalogue?.prices.length, total);
      assert.equal(requests.length, Math.max(1, Math.ceil(total / pageSize)));
      assert.equal(monthlyOffer(catalogue, studio, 10)?.priceId, total ? String(total - 1) : undefined);
    }
  }
});

test("missing cursor, repeated row, page failure and the page budget discard partial inventory", async () => {
  assert.equal(await inventory(async () => ({ rows: [], more: true }), "broken", 100), null);
  assert.equal(await inventory(async () => ({ rows: [raw()], more: true }), "repeat", 100), null);
  assert.equal(await inventory(async cursor => {
    if (cursor) throw new Error("refresh failed");
    return { rows: [raw()], more: true };
  }, "failure", 100), null);
  let page = 0;
  assert.equal(await inventory(async () => ({ rows: [raw({ id: String(++page) })], more: true }), "budget", 100), null);
  assert.equal(page, MAX_PAGES);
});

test("ambiguity, withdrawal, slow refresh and commercial edits issue zero checkout requests", () => {
  const active = raw();
  const shown = monthlyOffer(snapshot([active]), studio, 10);
  assert.ok(shown);
  const checkRefusal = (catalogue: Catalogue | null, policy = studio, now = 11) =>
    assert.equal(accept(shown, catalogue, policy, now, () => assert.fail("unconfirmed checkout")), false);
  checkRefusal(snapshot([]));
  for (const prices of permutations([active, raw({ id: "eligible-also" })])) checkRefusal(snapshot(prices));
  checkRefusal(snapshot([active]), { ...studio, open: false });
  checkRefusal(snapshot([active]), { ...studio, entitlement: "changed-v2" });
  checkRefusal(snapshot([active]), studio, 300);
  checkRefusal(snapshot([raw({ expires: 11 })]));
  checkRefusal(null);
  checkRefusal(snapshot([raw({ unit_amount: 2600 })], "version-2"));
  checkRefusal(snapshot([raw({ currency: "usd" })]));
  // The tabs keep their own frozen copies and need a new review after the refresh.
  const refreshed = snapshot([raw({ unit_amount: 2600 })], "version-2");
  const refreshedOffer = monthlyOffer(refreshed, studio, 11);
  const calls: string[] = [];
  assert.equal(accept(refreshedOffer, refreshed, studio, 12, id => calls.push(id)), true);
  assert.deepEqual(calls, ["approved-monthly"]);
});

test("amounts are conserved in minor units for currencies with different precision", () => {
  const prices = [[raw({ currency: "eur", unit_amount: 2500 }), 25], [raw({ currency: "jpy", unit_amount: 2500 }), 2500]] as const;
  for (const [price, expected] of prices) {
    const offer = monthlyOffer(snapshot([price]), studio, 0);
    assert.ok(offer);
    const format = new Intl.NumberFormat("en", { style: "currency", currency: offer.currency });
    const precision = format.resolvedOptions().maximumFractionDigits ?? 0;
    assert.equal(offer.amount / 10 ** precision, expected);
    assert.equal(offer.amount, price.unit_amount);
  }
  const defaults = raw({ currency: "EUR", recurring: { interval: "month" } });
  assert.deepEqual(monthlyOffer(snapshot([defaults]), studio, 0), monthlyOffer(snapshot([raw()]), studio, 0));
  assert.equal(monthlyOffer(snapshot([raw({ unit_amount: 2500.5 })]), studio, 0), null);
});
