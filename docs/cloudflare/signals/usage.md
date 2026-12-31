# Usage and cost (#93)

`usage.inspect` tells one project what it used, what it was billed, what an
estimate says and whether its usage is unusual. It runs on an invented account.
It reads no provider, changes no bill and buys nothing.

## The four kinds

| Kind | Answers | Basis | Longest window |
| --- | --- | --- | --- |
| `usage` | Units of the project's own resources | `measured` | 31 days |
| `history` | What was billed | `billed` | Exactly one billing period |
| `estimate` | Units times public prices | `estimated` | Exactly one billing period |
| `anomaly` | Whether the last window is far above earlier ones | `measured` | 24 hours |

`usage` also shows the billing period around its window, as `billingPeriod`. A
window over the end of a period shows none and warns
`crosses-billing-periods`. A cost for any other window is `not-a-billing-period`: the included quantities are
for a whole period, and a short window would look nearly free.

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
usage, a price or an invoice is missing. A bill is complete only when the source
says that the period is closed. A resource that should report and is
silent is a gap. `reports` lists which resources should report which metric. A
metric that it leaves out makes the answer partial (`metrics-not-listed`). `at-least` does not allow
for credits that arrive later. A credit makes the bound `unknown` when it is
unallocated, or when its amount for this period is disputed, open or unreadable
(`uncertain-credits`).

**Nothing disappears.** A charge or a meter without a whole revision, a period or
a readable number cannot be used. It is reported as `unreadable-charges` or
`unreadable-meters`, the answer is partial and the bound `unknown`: it may have
been a correction downwards. So no budget is `within` then. A cost without any
bound is always a partial answer.

**Numbers are exact.** Quantities have 6 places, prices 9 and amounts 15, in
whole-number arithmetic. Only the shown amount is cut, down to 4
places. It is then `at-least`, with the warning `rounded-down`. Budgets use the
whole number.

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
resource. A charge that names a resource without an owner needs a rule for that
resource. Everything else stays unallocated. The parts always add up.

**A project sees its own part**, and only that unallocated costs exist. It does
not see their size or the usage of others. `coverage` and `lagMs` of an estimate
are for the whole account, so they can show that somebody's data is late. A
second limit: with a measured share and
the public price, a project can work out the usage of the whole account. The
person who approves such a rule should know that.

**Repeats count once.** A higher revision replaces a lower one. The same id and
revision with different content is a conflict, and neither is used until a later
revision settles it.

**Cost per verified task** is all known spending, failed tasks included, divided
by the verified tasks. With no verified task it is `not-applicable`. If one cost
is missing it is `incomplete`. The tool does not show it, because #93 names no
input for it. `operations.ts` works it out from records of the operations, see
[below](#what-one-operation-costs).

**A budget** can be `reached` on incomplete data and never `within`. Currencies
are not converted. **An anomaly** needs a finished current window, enough
finished earlier windows of the same length, and the ratio and minimum rise set
by the owner. Both endpoints identify an alert window. The first answer that
delivers the alert says `new` and later reads of that window say `repeat`.
The configured cooldown still applies to other windows for the metric. A budget step
includes the lower ones, so a correction downwards is no new alert. The state itself is in
every answer, so nothing is lost if one answer does not arrive. The memory of
alerts is lost at a restart.

## What one operation costs

`perOperation` in `operations.ts` takes records of finished operations, such as
one export or one plan, and reports for each kind:

| Part | Meaning |
| --- | --- |
| `units` | Total, mean, median, 95th percentile and largest quantity of each metric, and how many operations have no number |
| `perVerified` | All spending on this kind at list prices, failures included, for each result that something else has checked |
| `billed` | The same from amounts that a provider really charged, and how many operations have none |
| `unpriced` | Which metrics keep the cost unknown, and why |
| `explained` | How much of a meter the operations account for |

- **The price is a list price** for one more unit after the included quantity.
  The included quantity and rounding belong to the whole account, so the sum over
  operations is not the bill. It is not added to billed or estimated amounts.
- **Every kind lists its metrics.** One that is not recorded is
  `usage-not-recorded`, and the cost is `incomplete`.
- **Work on a machine of one's own** has no price: `no-price-for-own-machine`. No
  GPU price is assumed. It is counted as time (`local.wall-ms`, `local.load-ms`,
  `local.cpu-ms`, `local.gpu-ms`), tokens, tool calls and peak memory. A peak has a
  mean and a largest value, and no total.
- **What was billed stands apart.** An operation can carry the amount that a
  provider charged for it. It is never worked out from usage, nor added to a list
  price. One operation without an amount keeps the billed cost unknown.
- **A record that cannot be used** makes the report partial and the cost per
  result `incomplete`, since it may have cost anything.
- **More than was measured** means that an operation was counted twice or ran on
  something else.

`fromAttempts` turns a local run of `src/bench/usage` into operations. Nothing in
the product writes such records yet, so every example is synthetic.

## Provider sources

None is switched on.

| Source | State |
| --- | --- |
| GraphQL analytics | Not connected, see below |
| `billing/history` | Restricted: needs Billing Read, not verified |
| `billable-usage` | Alpha, according to #93. The public documentation read does not mention it |
| `billable/usage` | Restricted, needs its own check |

`metrics.query` (#91) is not used as a source of meters, because it does not fit:

- **Scope.** It answers for the assigned Workers of one project. An estimate needs
  every resource of the account, since the included quantity is shared.
- **Window.** It covers at most 24 hours, and a cost needs a whole billing period.
  Adding up 30 answers would hide the steps that none of them measured.
- **Gaps.** A step without a row is not zero. A quiet hour would have to be made up.
- **Sampling.** The Worker dataset is adaptive and does not say whether it was
  sampled. A meter has no way to say "estimated", and would count as `measured`.
- **Units.** Only requests fit. The unit of CPU time is not confirmed, and D1, R2,
  KV and queue operations have no series.

What is missing: a reading of the whole account for a billing period, with a
statement about sampling, and meters that can carry it. Billing itself stays
unavailable, and nothing is extrapolated from requests.

The dashboard's billable usage shows charges above the included quantities and
no fixed fees, so it will not match an invoice total by itself.

## Status

| What | Status |
| --- | --- |
| Arithmetic against the examples on the public price pages | Tested |
| Cost of one operation | Tested with invented records |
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
