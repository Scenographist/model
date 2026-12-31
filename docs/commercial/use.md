# Signed usage to statement

The Product client verifies the service response and hands each consumer its proposal.
The command and breakdown witness inspects the exact transport exchange separately.
Use the existing model-service contract and verifier to check request and response bytes,
request ID and digest, authorized key, model revision, context digests, profile and
measured counters. No shared protocol field changed. The accepted measurement stays
separate from a pricing decision. The immutable operation, attempt, reservation,
tariff and authorization epoch are customer-side evidence.

The counterfactual ledger runs exclusively in the test. It gives one integer debit to
a matched authorized scenario and restores the same statement after replay or a
simulated restart. The other cases withhold a debit on a changed price, foreign
scope, conflicting reply, missing or altered signature, revoked permission or ceiling
exhaustion. Fixture output, unpaid shadow and partially cancelled work record no
customer charge. A statement projects only public billing identifiers, counters
and tariff. It carries no input, headers, prompt, context or signed envelopes.

Product integration needs a typed internal result that preserves the verified usage
after the client has checked the response. Persist it alongside the logical
operation and reservation before acknowledging settlement. Keep text-only proposal
consumers unchanged. Missing measurement holds the case for reconciliation. Roll back
by disabling settlement for the affected path and retaining pending records for audit.
The supported pin lacks the client. Executable candidate evidence is separate.

The field comparison uses the supported pin `0c3769060f444938eb1e9a7a3e7d8a85b444665f`, the candidate `9a2099bd0a29c51ba1af022ccee7f33de4d22256` and Product main `a40697ba2f4b3dbf68554070a7067f1f6173d56f`. The latter two contain the verifier and the same text-only return. Signed request and response bytes provide account and project scope, request ID and digest, model ID and revision, profile and context digests, token counts, elapsed wall time and tool calls, outcome and evidence class. Operation, attempt and reservation identity, tariff version and authorization epoch are part of the customer-side booking. These inputs are sufficient for the local handoff and require a Product owner to bind and retain them through the customer statement. [Product candidate client](https://github.com/Scenographist/scenographist/blob/9a2099bd0a29c51ba1af022ccee7f33de4d22256/worker/services/modelService.ts)

Run `node bin/run-tests.mjs tests/commercial/use.test.ts tests/service/product-client.test.ts tests/service/product-contract.test.ts` with the exact source and module lock for the Product arm. The offline diagnostic reports verification and settlement overhead, queued recovery, duplicates and discrepancies. A signed measured zero becomes a zero line in the isolated counterfactual. A missing receipt holds the reservation and produces no line. [Product tariff ownership](https://github.com/Scenographist/scenographist/pull/1507)
