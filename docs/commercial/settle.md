# Queued settlement reconciliation

The Model journal is an offline reference, with an independent balance and
visibility oracle derived from 128 seeded histories. Event identity and economic
identity serve different purposes. A delivery retry may repeat the same event, while
two provider notifications may identify one payment or refund. An operation is
partitioned by account and bound to the project, scene revision, attempt,
reservation and tariff. A conflicting identity cannot transfer credit or attach
an artifact.

A booking reserves first. Provider storage and verified Product attachment are
separate. Out-of-order attachment remains pending and retryable. Once delivery
settles, its authorized asset stays accessible through a separately confirmed
refund under the fixture policy. Revocation and foreign project evidence keep
their independent access checks. Cancellation and a dead letter establish no
provider outcome. The reservation stays held with a support reference until a
positive terminal decision. A returned reservation never reopens on late work.
The seven-day observations compare the boundaries without using elapsed time as
settlement authority.

This fixture exercises source-level mutations for the economic duplicate check
and the attachment check. Product owns actual atomic writes, state and access.
Reconcile an unresolved case against provider, quote and result evidence before
operator approval. A rollback stops automated settlement and keeps the original
hold, statements and evidence for independent review.

The fixture also replays a downgrade through restart. New reservations are refused under the synthetic plan policy. Confirmed delivery retains its access and ledger lineage. The policy requires Product owner review before adoption.

The supported Product pin is `0c3769060f444938eb1e9a7a3e7d8a85b444665f`. The named candidate is `9a2099bd0a29c51ba1af022ccee7f33de4d22256` and the observed Product main is `a40697ba2f4b3dbf68554070a7067f1f6173d56f`. Product PRs [#1612](https://github.com/Scenographist/scenographist/pull/1612), [#1616](https://github.com/Scenographist/scenographist/pull/1616) and [#1622](https://github.com/Scenographist/scenographist/pull/1622) were merged on inspection. [#1529](https://github.com/Scenographist/scenographist/pull/1529) remained open. The Model oracle runs against its own fixture, so the linked Product implementation and policy still require integrated review.

Run `node bin/run-tests.mjs tests/commercial/settle.test.ts` and `npm run check`. The settlement diagnostic records real local elapsed time and synthetic reservation age and event counts. The external Stripe and Cloudflare reference URLs were unavailable from this workspace. The queue histories assume duplicate and out-of-order delivery as described in the issue. [Stripe webhooks](https://docs.stripe.com/webhooks) · [Cloudflare queue delivery](https://developers.cloudflare.com/queues/reference/delivery-guarantees/)
