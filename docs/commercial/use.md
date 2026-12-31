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
