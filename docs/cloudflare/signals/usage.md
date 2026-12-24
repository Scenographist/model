# Usage and cost (#93)

`usage.inspect` tells one project what it used, what it was billed, what an
estimate says and whether its usage is unusual. It runs on an invented account.
It reads no provider, changes no bill and buys nothing.

## The four kinds

| Kind | Answers | Basis | Longest window |
| --- | --- | --- | --- |
| `usage` | Units of the project's own resources | `measured` | 31 days |
| `history` | What was billed in one billing period | `billed` | 31 days |
| `estimate` | Units times public prices | `estimated` | 31 days |
| `anomaly` | Whether the last window is far above earlier ones | `measured` | 24 hours |

Amounts of a different basis are never added up. The risk class is `S`.

## Example

`history` and `estimate` for the period 10 January to 9 February 2027 are in
`contracts/cloudflare/signals/usage/examples.json`. The start of the estimate:

```json
{"kind":"estimate","basis":"estimated","coverage":"complete","attribution":"rule","hasUnallocated":false,"currency":"USD","amount":"1.8000","bound":"exact"}
```

By hand: the account had 15 million requests. Five million are above the
included ten, at $0.30 per million: $1.50. The project had 9 of the 15 million,
so $0.90. The CPU time gives another $0.90.

The same request when billing cannot be read:

```json
{"v":1,"requestId":"00000000-0000-4000-8000-000000000007","status":"unavailable","evidenceRefs":[],"observedAt":"2027-02-10T00:00:00.000Z","warnings":["billing-not-readable"],"auditId":"ref_example-audit0000000","error":{"code":"UNAVAILABLE","retryable":false}}
```

## Rules

**Unknown is not zero.** Without a number there is no `amount` field, and
`unknownLines` or a warning says so. `bound` is `at-least` when part of the
usage, a price or an invoice is missing. A resource that should report and is
silent is a gap. `reports` lists which resources should report which metric.

**Numbers are exact.** Quantities have 6 places, prices 9 and amounts 15, in
whole-number arithmetic. Only the shown amount is rounded, to 4 places.

**Prices have dates.** `rates.json` holds public prices as read on 24 December
2026. A period that starts before that day, ends after 1 April 2027 or contains
a price change has no estimate. The R2 storage price depends on the day of the
subscription. Metrics without a price here are `price-not-listed`. An estimate
leaves out the plan fee, tax, credits and contracts.

**Included quantities belong to the account.** So an estimate first covers the
whole account, and then divides the cost.

**A shared cost needs a rule.** A cost goes to a project if the charge names a
resource that only this project owns, or if exactly one approved rule covers the
metric and the period. A measured share also needs complete usage from every
resource. Everything else stays unallocated. The parts always add up.

**A project sees its own part**, and only that unallocated costs exist. It does
not see their size or the usage of others. One limit: with a measured share and
the public price, a project can work out the usage of the whole account. The
person who approves such a rule should know that.

**Repeats count once.** A higher revision replaces a lower one. The same id and
revision with different content is a conflict, and neither is used.

**Cost per verified task** is all known spending, failed tasks included, divided
by the verified tasks. With no verified task it is `not-applicable`. If one cost
is missing it is `incomplete`. It is a function for other modules. The tool does
not show it, because #93 names no input for it.

**A budget** can be `reached` on incomplete data and never `within`. Currencies
are not converted. **An anomaly** needs enough finished earlier windows of the
same length, a ratio and a smallest rise, all set by the owner. Each alert is
given once. The memory of alerts is lost at a restart.

## Provider sources

None is switched on.

| Source | State |
| --- | --- |
| GraphQL analytics | Waits for the reviewed queries of #91 |
| `billing/history` | Restricted: needs Billing Read, not verified |
| `billable-usage` | Alpha, according to #93. The public documentation read does not mention it |
| `billable/usage` | Restricted, needs its own check |

The dashboard's billable usage shows charges above the included quantities and
no fixed fees, so it will not match an invoice total by itself.

## Status

| What | Status |
| --- | --- |
| Arithmetic against the examples on the public price pages | Tested |
| Tool through the MCP server of #94 | Tested with fixtures |
| Real meters, bills, invoices or project rules | Not tested, none was available |

## Check and roll back

```bash
npm test -- tests/cloudflare/signals/usage/*.test.ts
```

```bash
node src/cloudflare/signals/usage/publish.ts
```

Nothing is registered or deployed. To roll back, revert the pull request.
